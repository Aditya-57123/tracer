"""Concurrency: the API keeps answering (no 'database is locked' 5xx) while jobs write; jobs queue; a
shutdown in the middle of a job leaves a consistent index. Synthetic data only."""
from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from tracer_engine import db, scanner
from tracer_engine.api import create_app
from tracer_engine.config import Config, save_settings
from tracer_engine.jobs import JobRunner
from conftest import write

TOKEN = "conc"
H = {"X-Tracer-Token": TOKEN}


def world(tmp_path, n=1500):
    root = tmp_path / "r"
    for i in range(n):
        write(root / f"d{i % 40}" / f"note {i}.txt", f"note number {i} about walrus{i % 7}")
    cfg = Config(data_dir=tmp_path / "data", models_dir=tmp_path / "no-models")
    cfg.data_dir.mkdir()
    save_settings(cfg, {"timezone": "UTC", "ai_enabled": False, "ocr_enabled": False})
    con = db.connect(cfg.db_path)
    rid = scanner.add_root(con, str(root), "R")
    con.close()
    return cfg, root, rid


def consistent(cfg):
    con = db.connect(cfg.db_path)
    try:
        n = con.execute("SELECT count(*) FROM files").fetchone()[0]
        assert con.execute("SELECT count(*) FROM fts_words").fetchone()[0] == n
        assert con.execute("SELECT count(*) FROM fts_tri").fetchone()[0] == n
        assert con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        return n
    finally:
        con.close()


def test_api_reads_and_writes_while_jobs_run(tmp_path):
    cfg, root, rid = world(tmp_path)
    jobs = JobRunner(cfg)
    app = create_app(cfg, TOKEN, jobs=jobs)
    codes: list[int] = []
    stop = threading.Event()
    try:
        with TestClient(app, base_url="http://127.0.0.1") as c:
            j1 = c.post("/api/jobs", json={"type": "scan"}, headers=H).json()["job_id"]
            j2 = c.post("/api/jobs", json={"type": "all"}, headers=H).json()["job_id"]  # two at once: queued

            def hammer(k):
                while not stop.is_set():
                    if k % 4 == 0:
                        r = c.get("/api/files", params={"q": "walrus3"}, headers=H)
                    elif k % 4 == 1:
                        r = c.get("/api/facets", headers=H)
                    elif k % 4 == 2:
                        r = c.get("/api/stats", headers=H)
                    else:
                        ids = [x["id"] for x in c.get("/api/files", params={"limit": 5}, headers=H).json()["items"]]
                        r = c.post("/api/tags", json={"ids": ids, "add": ["busy"]}, headers=H)
                    codes.append(r.status_code)

            with ThreadPoolExecutor(8) as ex:
                futs = [ex.submit(hammer, k) for k in range(8)]
                assert jobs.wait(j1, 180)["state"] == "done"
                assert jobs.wait(j2, 180)["state"] == "done"
                stop.set()
                for f in futs:
                    f.result()
            assert codes and all(code == 200 for code in codes), sorted(set(codes))
            r = c.get("/api/files", params={"q": "walrus3"}, headers=H).json()
            assert r["total"] > 150
        app.state.pool.close_all()
    finally:
        stop.set()
        jobs.shutdown()
    assert consistent(cfg) == 1500


def test_shutdown_during_a_job(tmp_path):
    cfg, root, rid = world(tmp_path, 3000)
    jobs = JobRunner(cfg)
    jid = jobs.submit("scan")
    queued = jobs.submit("text")
    t0 = time.time()
    while jobs.get(jid)["state"] != "running" or not jobs.get(jid)["done"]:
        assert time.time() - t0 < 60
        time.sleep(0.01)
    jobs.shutdown(timeout=30)
    assert jobs.get(jid)["state"] in ("cancelled", "done")
    assert jobs.get(queued)["state"] == "cancelled"
    n = consistent(cfg)
    assert 0 <= n <= 3000
    # the next start finishes the work
    jobs = JobRunner(cfg)
    try:
        j = jobs.submit("scan")
        assert jobs.wait(j, 120)["state"] == "done"
    finally:
        jobs.shutdown()
    assert consistent(cfg) == 3000


def test_jobs_cut_short_by_a_crash_show_as_interrupted(tmp_path):
    import json

    cfg, root, rid = world(tmp_path, 10)
    cfg.data_dir.joinpath("jobs.json").write_text(json.dumps([
        {"id": 3, "type": "scan", "state": "done", "step": "", "done": 1, "total": 1},
        {"id": 4, "type": "all", "state": "running", "step": "text", "done": 5, "total": 9, "started": 1.0},
        {"id": 5, "type": "ocr", "state": "queued", "step": "", "done": 0, "total": None},
    ]), encoding="utf-8")
    jobs = JobRunner(cfg)
    try:
        states = {j["id"]: j["state"] for j in jobs.list()}
        assert states == {3: "done", 4: "interrupted", 5: "interrupted"}
        assert not jobs.busy()  # nothing heavy restarts on its own
        jid = jobs.submit("scan")
        assert jid == 6 and jobs.wait(jid, 60)["state"] == "done"
    finally:
        jobs.shutdown()
    saved = json.loads(cfg.data_dir.joinpath("jobs.json").read_text(encoding="utf-8"))
    assert {j["id"]: j["state"] for j in saved}[4] == "interrupted"
