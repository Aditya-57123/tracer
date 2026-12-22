"""Background jobs (scan / text / ocr / ai / all), run one after another on a single worker thread."""
from __future__ import annotations

import json
import queue
import threading
import time
import traceback
from typing import Callable

from .config import Config, load_settings
from .logs import log, short

TYPES = ("scan", "text", "ocr", "ai", "all")
KEEP_FINISHED = 50
FINISHED = ("done", "failed", "cancelled", "interrupted")  # "interrupted": the engine stopped (crash, reboot) mid-job


class JobCancelled(Exception):
    pass


def _counts(result) -> dict:
    """Only the numbers of a job result (for the log)."""
    if not isinstance(result, dict):
        return {}
    out = {}
    for k, v in result.items():
        if isinstance(v, dict):
            out[k] = _counts(v)
        elif isinstance(v, (int, float, bool)):
            out[k] = v
    return out


class JobRunner:
    def __init__(self, cfg: Config, on_finish: Callable[[dict], None] | None = None):
        self.cfg = cfg
        self.on_finish = on_finish
        self._jobs: dict[int, dict] = {}
        self._cancel: set[int] = set()
        self._lock = threading.Lock()
        self._save_lock = threading.Lock()  # jobs.json is written from the API thread and the worker
        self._q: queue.Queue = queue.Queue()
        self._next = 1
        self._load_history()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="tracer-jobs", daemon=True)
        self._thread.start()

    # -- public ------------------------------------------------------------
    def submit(self, type: str, roots: list[int] | None = None) -> int:
        if type not in TYPES:
            raise ValueError(f"unknown job type {type!r}")
        if self._stop.is_set():
            raise RuntimeError("job runner is shut down")
        with self._lock:
            jid = self._next
            self._next += 1
            self._jobs[jid] = {"id": jid, "type": type, "state": "queued", "step": "", "done": 0, "total": None,
                               "started": None, "finished": None, "result": None,
                               "roots": list(roots) if roots else None}
            self._prune()
        self._q.put(jid)
        self._save_history()  # a queued job survives a crash as "interrupted"
        return jid

    def list(self) -> list[dict]:
        with self._lock:
            return [dict(j) for j in sorted(self._jobs.values(), key=lambda j: j["id"])]

    def get(self, jid: int) -> dict | None:
        with self._lock:
            j = self._jobs.get(jid)
            return dict(j) if j else None

    def cancel(self, jid: int) -> bool:
        with self._lock:
            j = self._jobs.get(jid)
            if not j or j["state"] not in ("queued", "running"):
                return False
            if j["state"] == "queued":
                j["state"] = "cancelled"
                j["finished"] = time.time()
            self._cancel.add(jid)
            return True

    def busy(self) -> bool:
        with self._lock:
            return any(j["state"] in ("queued", "running") for j in self._jobs.values())

    def shutdown(self, timeout: float = 10.0) -> None:
        self._stop.set()
        with self._lock:
            for j in self._jobs.values():
                if j["state"] in ("queued", "running"):
                    self._cancel.add(j["id"])
                    if j["state"] == "queued":
                        j["state"], j["finished"] = "cancelled", time.time()
        self._q.put(None)
        self._thread.join(timeout)

    def wait(self, jid: int, timeout: float = 60.0) -> dict | None:
        """Block until a job has finished (for tests and the CLI)."""
        end = time.time() + timeout
        while time.time() < end:
            j = self.get(jid)
            if j and j["state"] in FINISHED:
                return j
            time.sleep(0.02)
        return self.get(jid)

    # -- history (finished jobs survive a restart) ---------------------------
    @property
    def _history_path(self):
        return self.cfg.data_dir / "jobs.json"

    def _load_history(self) -> None:
        try:
            old = json.loads(self._history_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for j in old if isinstance(old, list) else []:
            if not (isinstance(j, dict) and isinstance(j.get("id"), int)):
                continue
            if j.get("state") in ("queued", "running"):  # the engine stopped before it finished
                j = {**j, "state": "interrupted", "finished": j.get("finished")}
                j["step"] = (j.get("step") or "") and f"stopped during: {j['step']}"
                log.info("job %s (%s) was interrupted by an engine stop", j["id"], j.get("type"))
            if j.get("state") in FINISHED:
                self._jobs[j["id"]] = j
        if self._jobs:
            self._next = max(self._jobs) + 1

    def _save_history(self) -> None:
        with self._lock:
            done = [dict(j) for j in sorted(self._jobs.values(), key=lambda j: j["id"])
                    if j["state"] in FINISHED][-KEEP_FINISHED:]
            done += [dict(j) for j in sorted(self._jobs.values(), key=lambda j: j["id"])
                     if j["state"] in ("queued", "running")]
        with self._save_lock:
            try:
                tmp = self._history_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(done, default=str), encoding="utf-8")
                tmp.replace(self._history_path)
            except OSError:
                pass

    # -- worker ------------------------------------------------------------
    def _prune(self) -> None:
        done = [j for j in self._jobs.values() if j["state"] in FINISHED]
        for j in sorted(done, key=lambda j: j["id"])[:-KEEP_FINISHED] if len(done) > KEEP_FINISHED else []:
            self._jobs.pop(j["id"], None)

    def _update(self, jid: int, **kw) -> None:
        with self._lock:
            if jid in self._jobs:
                self._jobs[jid].update(kw)

    def _loop(self) -> None:
        while True:
            jid = self._q.get()
            if jid is None:
                return
            with self._lock:
                j = self._jobs.get(jid)
                if not j or j["state"] != "queued":
                    continue
                j["state"], j["started"] = "running", time.time()
                jtype = j["type"]
            self._save_history()
            log.info("job %s (%s) started", jid, jtype)
            try:
                result = self._run(jid, j["type"], j["roots"])
                cancelled = jid in self._cancel
                self._update(jid, state="cancelled" if cancelled else "done", result=result, finished=time.time())
                log.info("job %s (%s) %s: %s", jid, jtype, "cancelled" if cancelled else "done",
                         json.dumps(_counts(result), default=str)[:600])
            except JobCancelled:
                self._update(jid, state="cancelled", finished=time.time())
                log.info("job %s (%s) cancelled", jid, jtype)
            except Exception as e:
                self._update(jid, state="failed", finished=time.time(),
                             result={"error": f"{type(e).__name__}: {e}"[:500],
                                     "trace": traceback.format_exc()[-2000:]})
                log.error("job %s (%s) failed: %s", jid, jtype, short(e), exc_info=True)
            finally:
                with self._lock:
                    self._cancel.discard(jid)
            self._save_history()
            if self.on_finish:
                try:
                    self.on_finish(self.get(jid) or {})
                except Exception:
                    pass
            if self._stop.is_set():
                return

    def _run(self, jid: int, type: str, roots: list[int] | None) -> dict:
        from . import db
        from .rules import load_rules

        settings = load_settings(self.cfg)
        rules = load_rules(self.cfg)

        def progress(done, total, step):
            self._update(jid, done=int(done or 0), total=None if total is None else int(total), step=step or "")

        def cancel() -> bool:
            return jid in self._cancel

        steps = ["scan", "text", "ai", "ocr"] if type == "all" else [type]
        out: dict = {}
        con = db.connect(self.cfg.db_path)
        try:
            for s in steps:
                if cancel():
                    break
                self._update(jid, step=s, done=0, total=None)
                if s == "scan":
                    from .scanner import scan

                    out[s] = scan(con, self.cfg, rules, roots=roots, progress=progress, cancel=cancel)
                elif s == "text":
                    from .text import run_text

                    out[s] = run_text(con, self.cfg, progress, cancel)
                elif s == "ai":
                    if not settings.get("ai_enabled", True):
                        out[s] = {"skipped": "AI is turned off in Settings"}
                        continue
                    from .ai import run_ai

                    out[s] = run_ai(con, self.cfg, progress, cancel)
                elif s == "ocr":
                    if not settings.get("ocr_enabled", True):
                        out[s] = {"skipped": "OCR is turned off in Settings"}
                        continue
                    from .text import run_ocr

                    out[s] = run_ocr(con, self.cfg, progress, cancel)
        finally:
            con.close()
        return out[type] if type != "all" and type in out else out
