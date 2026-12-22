"""Tracer HTTP API (FastAPI). Listens on 127.0.0.1 only; every request needs the token.

The API reads the index and, for viewing, the files themselves. The only things it writes are your
own tags and area changes (index only), roots, settings, rules and cached thumbnails. It never moves,
changes or deletes your files.
"""
from __future__ import annotations

import json
import os
import secrets
import sqlite3
import subprocess
import threading
import time
from collections import OrderedDict, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from urllib.parse import parse_qs

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware

from . import config as config_mod
from . import db as dbm
from . import logs, mapdata, previews, rules as rules_mod, scanner
from .logs import log
from .search import FILE_COLS, FROM, LIST_COLS, FACET_VALUES, Filters, file_json, get_semantic, human, \
    search_files, suggest as suggest_fn

ORIGINS = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:1420"]
HOSTS = {"127.0.0.1", "localhost"}
PLAIN_EXT = {".html", ".htm", ".xhtml", ".shtml", ".mhtml", ".mht", ".svg", ".svgz", ".xml", ".xsl", ".xslt",
             ".js", ".mjs"}
SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
FILE_CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
API_CSP = "default-src 'none'; frame-ancestors 'none'"
AI_SKIP_AREAS = ("Project data", "Code repos")
AI_MIN_SIZE = 15_000
MAX_ID = 2**62
DUP_MEMBERS = 50  # copies listed per duplicate group (n says how many there are)
PREVIEW_SLOTS = max(2, min(6, (os.cpu_count() or 4) // 2))  # thumbnails decoded at the same time

try:
    from .fsutil import is_cloud as _is_cloud_path, lp
except Exception:  # pragma: no cover
    def lp(p):
        return str(p)

    def _is_cloud_path(p):
        return False


# --------------------------------------------------------------- helpers --
def _startfile(path: str) -> None:  # separate so tests can replace it
    os.startfile(path)  # type: ignore[attr-defined]


def _reveal(path: str) -> None:
    subprocess.Popen(["explorer", "/select,", path])


def is_secret(name: str) -> bool:
    name = os.path.basename(name or "")
    try:
        if rules_mod.is_secret(name):
            return True
    except Exception:
        pass
    try:
        return bool(previews.is_secret(name))
    except Exception:
        return False


async def _send_plain(send, status: int, body: bytes, extra: list | None = None) -> None:
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
               (b"x-content-type-options", b"nosniff"), (b"cache-control", b"no-store")] + (extra or [])
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


def _host_ok(raw: str) -> bool:
    raw = (raw or "").strip().lower()
    if raw.startswith("["):
        return False  # IPv6 literal: not ours (we bind 127.0.0.1)
    return raw.split(":")[0] in HOSTS


class HostGuard:
    """Outermost: Host header must be 127.0.0.1 or localhost; adds safe default headers to every response."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        host = ""
        for k, v in scope.get("headers") or []:
            if k == b"host":
                host = v.decode("latin-1")
                break
        if not _host_ok(host):
            return await _send_plain(send, 403, b'{"detail":"This address is not allowed."}')
        is_api = scope.get("path", "").startswith("/api/")

        async def wrapped(msg):
            if msg["type"] == "http.response.start":
                hs = list(msg.get("headers") or [])
                names = {k.lower() for k, _ in hs}
                if b"x-content-type-options" not in names:
                    hs.append((b"x-content-type-options", b"nosniff"))
                if b"referrer-policy" not in names:
                    hs.append((b"referrer-policy", b"no-referrer"))
                if is_api:
                    if b"content-security-policy" not in names:
                        hs.append((b"content-security-policy", API_CSP.encode()))
                    if b"cache-control" not in names:
                        hs.append((b"cache-control", b"no-store"))
                msg = {**msg, "headers": hs}
            await send(msg)

        return await self.app(scope, receive, wrapped)


class TokenGuard:
    """Every request needs X-Tracer-Token (or ?t= on GET/HEAD for <img>/<video>/<iframe> URLs)."""

    def __init__(self, app, token: str):
        self.app = app
        self.token = token.encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        got = b""
        for k, v in scope.get("headers") or []:
            if k == b"x-tracer-token":
                got = v
                break
        if not got and scope.get("method") in ("GET", "HEAD"):
            qs = parse_qs((scope.get("query_string") or b"").decode("latin-1"))
            got = (qs.get("t") or [""])[0].encode("latin-1", "ignore")
        if not got or not secrets.compare_digest(got, self.token):
            return await _send_plain(send, 401, b'{"detail":"Missing or wrong access token."}')
        return await self.app(scope, receive, send)


class Connections:
    """One SQLite connection per worker thread (WAL: reads go on while a job writes)."""

    def __init__(self, path):
        self.path = str(path)
        self._local = threading.local()
        self._all: list[sqlite3.Connection] = []
        self._lock = threading.Lock()

    def new(self) -> sqlite3.Connection:
        con = sqlite3.connect(self.path, timeout=30, check_same_thread=False, isolation_level=None)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA busy_timeout=30000")
        con.execute("PRAGMA temp_store=MEMORY")
        con.execute("PRAGMA cache_size=-32768")
        con.execute(f"PRAGMA mmap_size={dbm.MMAP}")
        return con

    def get(self) -> sqlite3.Connection:
        con = getattr(self._local, "con", None)
        if con is None:
            con = self.new()
            self._local.con = con
            with self._lock:
                self._all.append(con)
        return con

    def close_all(self) -> None:
        with self._lock:
            for c in self._all:
                try:
                    c.close()
                except Exception:
                    pass
            self._all.clear()
        self._local = threading.local()


class PreviewCache:
    """Small in-memory LRU for previews that are not cached on disk (PDF pages, text cards...)."""

    def __init__(self, max_items: int = 400, max_bytes: int = 64 * 1024 * 1024):
        self._d: OrderedDict = OrderedDict()
        self._bytes = 0
        self.max_items, self.max_bytes = max_items, max_bytes
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            v = self._d.get(key)
            if v is not None:
                self._d.move_to_end(key)
            return v

    def put(self, key, val) -> None:
        with self._lock:
            if key in self._d:
                return
            self._d[key] = val
            self._bytes += len(val[0])
            while self._d and (len(self._d) > self.max_items or self._bytes > self.max_bytes):
                _, old = self._d.popitem(last=False)
                self._bytes -= len(old[0])


def sentence(msg: str) -> str:
    """User-facing message in sentence case with a full stop ("folder not found" -> "Folder not found.")."""
    msg = (msg or "").strip()
    if not msg:
        return "Something went wrong."
    msg = msg[0].upper() + msg[1:]
    return msg if msg[-1] in ".!?" else msg + "."


def _work_counts(c) -> dict:
    """{docs, ocr, ai: {done, total}}: how far the text / OCR / AI steps are (whole-index counts)."""
    try:
        from . import text as text_mod

        docs, ocr = text_mod.text_counts(c), text_mod.ocr_counts(c)
    except Exception:
        docs = ocr = {"done": 0, "total": 0}
    q = ",".join("?" * len(AI_SKIP_AREAS))
    ai = c.execute(f"SELECT count(*), coalesce(sum(f.clip_state != 0), 0), "
                   f"coalesce(sum(f.clip_state = 0 AND r.online = 1), 0) FROM files f JOIN roots r ON r.id = f.root_id "
                   f"WHERE f.kind IN ('Photos', 'Videos') AND f.cloud = 0 AND f.size >= ? "
                   f"AND coalesce(f.area, '') NOT IN ({q})", (AI_MIN_SIZE, *AI_SKIP_AREAS)).fetchone()
    try:
        from .text import TEXT_EXT

        exts = ",".join(f"'{e}'" for e in sorted(TEXT_EXT))
        text_left = c.execute(f"SELECT count(*) FROM files f JOIN roots r ON r.id = f.root_id WHERE r.online = 1 "
                              f"AND f.text_state = 0 AND f.cloud = 0 AND f.ext IN ({exts})").fetchone()[0]
    except Exception:
        text_left = 0
    # pending: work not done yet on drives that are connected (e.g. a job cut short by a restart); the UI
    # can offer to continue. Nothing is started automatically.
    return {"docs": docs, "ocr": ocr, "ai": {"done": int(ai[1]), "total": int(ai[0])},
            "pending": {"text": int(text_left), "ocr": max(0, int(ocr["total"]) - int(ocr["done"])),
                        "ai": int(ai[2])}}


class WorkCounts:
    """_work_counts, cached: they scan many rows (about a second on 200k files), and /api/stats is polled
    while jobs run. Served up to TTL seconds old; a stale value is refreshed in the background."""

    TTL = 8.0

    def __init__(self, connect):
        self._connect = connect
        self._val: dict | None = None
        self._at = 0.0
        self._lock = threading.Lock()
        self._busy = False

    def invalidate(self) -> None:
        with self._lock:
            self._at = 0.0

    def _compute(self) -> dict:
        c = self._connect()
        try:
            v = _work_counts(c)
        finally:
            c.close()
        with self._lock:
            self._val, self._at = v, time.monotonic()
        return v

    def _refresh_async(self) -> None:
        with self._lock:
            if self._busy:
                return
            self._busy = True

        def work():
            try:
                self._compute()
            except Exception:
                pass
            finally:
                with self._lock:
                    self._busy = False

        threading.Thread(target=work, name="tracer-counts", daemon=True).start()

    def warm(self) -> None:
        self._refresh_async()

    def get(self, c) -> dict:
        with self._lock:
            val, age = self._val, time.monotonic() - self._at
        if val is None:
            v = _work_counts(c)
            with self._lock:
                self._val, self._at = v, time.monotonic()
            return v
        if age > self.TTL:
            self._refresh_async()
        return val


def _ints(xs, cap: int) -> list[int]:
    if xs is None:
        return []
    if not isinstance(xs, list):
        raise HTTPException(400, "ids must be a list of numbers")
    out = []
    for x in xs[:cap]:
        if isinstance(x, bool) or not isinstance(x, (int, str)):
            raise HTTPException(400, "ids must be numbers")
        try:
            v = int(x)
        except (TypeError, ValueError):
            raise HTTPException(400, "ids must be numbers")
        if not 0 < v < MAX_ID:
            raise HTTPException(400, "That id is out of range.")
        out.append(v)
    return out


def _texts(v, what: str, cap: int = 60) -> list[str]:
    """Tag names from a body value: a list of text (or one text), trimmed, de-duplicated."""
    if v is None:
        return []
    if isinstance(v, (str, int, float)) and not isinstance(v, bool):
        v = [v]
    if not isinstance(v, list):
        raise HTTPException(400, f"{what} must be a list of text")
    out = []
    for t in v:
        if isinstance(t, bool) or not isinstance(t, (str, int, float)):
            raise HTTPException(400, f"{what} must be a list of text")
        t = str(t).strip()[:cap]
        if t:
            out.append(t)
    return list(dict.fromkeys(out))


def _body(body) -> dict:
    if not isinstance(body, dict):
        raise HTTPException(400, "a JSON object is needed")
    return body


SETTING_TYPES = {"theme": str, "accent": str, "density": str, "timezone": str, "ai_enabled": bool,
                 "ocr_enabled": bool, "first_run_done": bool, "skip_dirs": list}


def _check_settings(body: dict) -> dict:
    out = {}
    for k, v in body.items():
        if not isinstance(k, str) or len(k) > 100:
            raise HTTPException(400, "That setting name is not valid.")
        want = SETTING_TYPES.get(k)
        if v is None:
            continue
        if want is not None and not isinstance(v, want):
            raise HTTPException(400, f"{k} must be {'true/false' if want is bool else 'a list' if want is list else 'text'}")
        if want is list:
            if not all(isinstance(x, str) for x in v):
                raise HTTPException(400, f"{k} must be a list of text")
            v = [x.strip() for x in v if x.strip()][:2000]
        if isinstance(v, str):
            v = v[:500]
        out[k] = v
    if "timezone" in out and not config_mod._valid_tz(out["timezone"]):
        raise HTTPException(400, "unknown time zone")
    return out


# ------------------------------------------------------------------- app --
def create_app(cfg, token: str, jobs=None) -> FastAPI:
    if not token:
        raise ValueError("a token is required")
    logs.setup(cfg.data_dir)
    con0 = dbm.connect(cfg.db_path, recover=True)  # creates / upgrades the schema; a damaged index is set aside
    con0.close()
    pool = Connections(cfg.db_path)

    @asynccontextmanager
    async def lifespan(_app):
        yield
        facet_pool.shutdown(wait=False)
        pool.close_all()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, title="Tracer engine", lifespan=lifespan)
    semantic = get_semantic(cfg)
    thumbs_mem = PreviewCache()
    preview_slots = threading.BoundedSemaphore(PREVIEW_SLOTS)
    facet_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="tracer-facets")  # facets run side by side
    progress = WorkCounts(pool.new)
    progress.warm()
    if jobs is not None:
        prev_finish = getattr(jobs, "on_finish", None)

        def _job_finished(job, _prev=prev_finish):
            progress.invalidate()
            FACET_VALUES.invalidate()
            if _prev:
                _prev(job)

        jobs.on_finish = _job_finished
    FACET_VALUES.warm(str(cfg.db_path), pool.new)  # palette facet values, counted in the background
    app.state.cfg, app.state.pool, app.state.jobs, app.state.semantic = cfg, pool, jobs, semantic
    try:  # load the CLIP text model in the background when photos already have vectors, so the first
        # "photos by meaning" query does not wait for it (loading can take long while a job uses the CPU)
        _c = pool.new()
        try:
            if semantic.has_vectors(_c):
                semantic.warm_async()
        finally:
            _c.close()
    except Exception:
        pass

    # Middleware: the last added runs first -> HostGuard, then CORS, then the token check.
    app.add_middleware(TokenGuard, token=token)
    # TRACER_DEV_ORIGINS (comma separated, default empty) adds extra local dev origins, e.g. a second Vite port.
    extra = [o.strip() for o in os.environ.get("TRACER_DEV_ORIGINS", "").split(",")
             if o.strip().startswith(("http://localhost:", "http://127.0.0.1:"))]
    app.add_middleware(CORSMiddleware, allow_origins=ORIGINS + extra, allow_methods=["GET", "POST", "PUT", "DELETE"],
                       allow_headers=["X-Tracer-Token", "Content-Type"], allow_credentials=False, max_age=600)
    app.add_middleware(HostGuard)

    @app.exception_handler(sqlite3.OperationalError)
    async def _sqlite_error(request: Request, exc: sqlite3.OperationalError):
        msg = str(exc)
        status = 503 if "locked" in msg or "busy" in msg else 400
        log.warning("index error on %s %s: %s", request.method, request.url.path, msg[:200])
        return JSONResponse({"detail": "The index is busy. Try again in a moment." if status == 503
                             else f"The index could not answer this ({msg})."}, status_code=status)

    @app.exception_handler(sqlite3.DatabaseError)
    async def _sqlite_db_error(request: Request, exc: sqlite3.DatabaseError):
        log.error("index damaged? %s %s: %s", request.method, request.url.path, str(exc)[:200])
        return JSONResponse({"detail": f"The index could not answer this ({exc}). It may be damaged."}, status_code=500)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException):
        detail = sentence(exc.detail) if isinstance(exc.detail, str) else exc.detail
        return JSONResponse({"detail": detail}, status_code=exc.status_code, headers=getattr(exc, "headers", None))

    @app.exception_handler(OverflowError)
    async def _overflow(request: Request, exc: OverflowError):
        return JSONResponse({"detail": "A number is out of range."}, status_code=400)

    @app.exception_handler(UnicodeError)
    async def _unicode(request: Request, exc: UnicodeError):
        return JSONResponse({"detail": "Some text is not valid Unicode."}, status_code=400)

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception):
        log.error("unexpected error on %s %s: %s", request.method, request.url.path, logs.short(exc),
                  exc_info=(type(exc), exc, exc.__traceback__))
        return JSONResponse({"detail": "Something went wrong. The details are in the engine log."}, status_code=500)

    def con() -> sqlite3.Connection:
        return pool.get()

    def filters(request: Request, c) -> Filters:
        return Filters(request.query_params, c, semantic=semantic)

    def file_row(c, fid: int):
        if not 0 < fid < MAX_ID:
            raise HTTPException(404, "File not found in the index.")
        r = c.execute(f"SELECT {FILE_COLS}, f.rel, f.width, f.height, f.camera, r.path AS root_path "
                      f"{FROM} WHERE f.id = ?", (fid,)).fetchone()
        if not r:
            raise HTTPException(404, "File not found in the index.")
        return r

    def full_path(r) -> str:
        return os.path.join(r["root_path"], (r["rel"] or "").replace("/", os.sep))

    # ------------------------------------------------------------ basics --
    @app.get("/api/health")
    def health():
        return {"ok": True, "version": config_mod.VERSION}

    @app.get("/api/stats")
    def stats():
        c = con()
        n, size = c.execute("SELECT count(*), coalesce(sum(size), 0) FROM files").fetchone()
        roots = [dict(r) for r in c.execute(
            "SELECT r.id, r.label, r.path, r.kind, r.online, r.last_scan, "
            "(SELECT count(*) FROM files f WHERE f.root_id = r.id) AS files FROM roots r ORDER BY r.id")]
        for r in roots:
            r["online"] = bool(r["online"])
        work = progress.get(c)
        docs, ocr, ai = work["docs"], work["ocr"], work["ai"]
        undated = c.execute("SELECT count(*) FROM files WHERE year IS NULL").fetchone()[0]
        dups = c.execute("SELECT coalesce(sum(n), 0), coalesce(sum(s * (n - 1)), 0) FROM (SELECT count(*) AS n, "
                         "max(size) AS s FROM files WHERE dup != 0 GROUP BY dup HAVING n > 1)").fetchone()
        areas = [{"v": r[0], "n": r[1], "s": r[2]} for r in c.execute(
            "SELECT area, count(*) AS n, coalesce(sum(size), 0) FROM files GROUP BY area ORDER BY n DESC")]
        kinds = [{"v": r[0], "n": r[1], "s": r[2]} for r in c.execute(
            "SELECT kind, count(*) AS n, coalesce(sum(size), 0) FROM files GROUP BY kind ORDER BY n DESC")]
        return {"files": n, "size": human(size), "size_bytes": size, "roots": roots,
                "docs": docs, "ocr": ocr, "ai": ai, "pending": work.get("pending", {}), "undated": int(undated),
                "dups": {"files": int(dups[0]), "wasted": int(dups[1])}, "areas": areas, "kinds": kinds,
                "version": config_mod.VERSION}

    # ------------------------------------------------------------ search --
    @app.get("/api/suggest")
    def suggest(q: str = ""):
        return suggest_fn(con(), cfg, q, semantic=semantic, connect=pool.new)

    @app.get("/api/files")
    def files(request: Request, sort: str = "", offset: int = 0, limit: int = 120):
        c = con()
        f = filters(request, c)
        total, items = search_files(c, cfg, f, sort, offset, limit)
        out = {"total": total, "items": items}
        if f.note:
            out["note"] = f.note
        return out

    @app.get("/api/facets")
    def facets(request: Request):
        c = con()
        f = filters(request, c)
        limits = {"project": 200, "ext": 100}
        labels = {r[0]: r[1] for r in c.execute("SELECT id, label FROM roots")}

        def one(key: str):
            """One facet's [{v, n, s}] (run on the facet pool: each worker thread has its own connection)."""
            cc = con()
            if key == "tag":
                where, ps = f.build(skip="tag")
                rows = cc.execute(f"SELECT t.tag AS v, count(*) AS n, coalesce(sum(f.size), 0) AS s FROM tags t "
                                  f"JOIN files f ON f.id = t.file_id JOIN roots r ON r.id = f.root_id {where} "
                                  f"GROUP BY t.tag ORDER BY n DESC LIMIT 100", ps).fetchall()
                return [{"v": r["v"], "n": r["n"], "s": r["s"]} for r in rows]
            if key == "total":
                where, ps = f.build()
                t = cc.execute(f"SELECT count(*), coalesce(sum(f.size), 0) {FROM} {where}", ps).fetchone()
                return {"n": t[0], "s": t[1]}
            where, ps = f.build(skip=key)
            if key == "source":  # grouped by root id (index only), then by label
                agg: dict = {}
                for r in cc.execute(f"SELECT f.root_id AS rid, count(*) AS n, coalesce(sum(f.size), 0) AS s "
                                    f"{FROM} {where} GROUP BY f.root_id", ps):
                    lab = labels.get(r["rid"])
                    if lab not in (None, ""):
                        a = agg.setdefault(lab, [0, 0])
                        a[0] += r["n"]
                        a[1] += r["s"]
                return [{"v": k, "n": v[0], "s": v[1]} for k, v in sorted(agg.items(), key=lambda kv: -kv[1][0])]
            col = LIST_COLS[key]
            order = f"{col} DESC" if key == "year" else "n DESC"
            lim = f"LIMIT {limits[key]}" if key in limits else ""
            rows = cc.execute(f"SELECT {col} AS v, count(*) AS n, coalesce(sum(f.size), 0) AS s {FROM} {where} "
                              f"GROUP BY {col} ORDER BY {order} {lim}", ps).fetchall()
            return [{"v": r["v"], "n": r["n"], "s": r["s"]} for r in rows if r["v"] not in (None, "")]

        keys = list(LIST_COLS) + ["tag", "total"]
        out: dict = dict(zip(keys, facet_pool.map(one, keys)))
        if f.note:
            out["note"] = f.note
        return out

    @app.get("/api/map/tree")
    def map_tree(request: Request, depth: int = 4):
        c = con()
        return mapdata.tree(c, filters(request, c), depth)

    @app.get("/api/map/graph")
    def map_graph(request: Request):
        c = con()
        return mapdata.graph(c, filters(request, c))

    @app.get("/api/timeline")
    def timeline(request: Request):
        c = con()
        where, ps = filters(request, c).build()
        rows = c.execute(f"SELECT f.year AS y, f.month AS m, f.area AS area, count(*) AS n {FROM} {where}"
                         f"{' AND ' if where else ' WHERE '}f.year IS NOT NULL "
                         f"GROUP BY f.year, f.month, f.area ORDER BY f.year, f.month, f.area", ps).fetchall()
        return [dict(r) for r in rows]

    @app.get("/api/folders")
    def folders(request: Request):
        """Sub-folders (with counts) of `folder` (inside `source`): an extra for the Folders view."""
        c = con()
        where, ps = filters(request, c).build()
        base = request.query_params.get("folder", "").strip("/")
        depth = base.count("/") + 1 if base else 0
        rows = c.execute(f"SELECT r.label AS src, f.folder AS fo, count(*) AS n, coalesce(sum(f.size), 0) AS s "
                         f"{FROM} {where} GROUP BY f.root_id, f.folder", ps).fetchall()
        agg: dict = defaultdict(lambda: [0, 0])
        here = [0, 0]
        for r in rows:
            parts = [p for p in (r["fo"] or "").split("/") if p]
            if len(parts) <= depth:
                here[0] += r["n"]
                here[1] += r["s"]
                continue
            k = (r["src"], "/".join(parts[:depth + 1]))
            agg[k][0] += r["n"]
            agg[k][1] += r["s"]
        items = sorted(agg.items(), key=lambda kv: -kv[1][0])[:500]
        return {"here": {"n": here[0], "s": here[1]},
                "folders": [{"source": s, "folder": fo, "name": fo.split("/")[-1], "n": v[0], "s": v[1]}
                            for (s, fo), v in items]}

    @app.get("/api/dups")
    def dups(request: Request, offset: int = 0, limit: int = 50):
        c = con()
        where, ps = filters(request, c).build()
        offset, limit = max(0, min(offset, 10**9)), max(1, min(limit, 200))
        inner = (f"SELECT DISTINCT f.dup {FROM} {where}{' AND ' if where else ' WHERE '}f.dup != 0")
        agg = (f"SELECT dup AS g, count(*) AS n, max(size) AS s FROM files WHERE dup IN ({inner}) "
               f"GROUP BY dup HAVING n > 1")
        tot = c.execute(f"SELECT count(*), coalesce(sum(s * (n - 1)), 0) FROM ({agg})", ps).fetchone()
        groups = c.execute(f"SELECT g, n, s FROM ({agg}) ORDER BY s * (n - 1) DESC, g LIMIT ? OFFSET ?",
                           ps + [limit, offset]).fetchall()
        out = []
        for g in groups:
            members = c.execute(f"SELECT {FILE_COLS} {FROM} WHERE f.dup = ? ORDER BY f.mtime, f.id LIMIT ?",
                                (g["g"], DUP_MEMBERS)).fetchall()
            n = int(g["n"])
            out.append({"size": g["s"] or 0, "hsize": human(g["s"]), "n": n,
                        "wasted": (g["s"] or 0) * (n - 1), "files": file_json(c, cfg, members)})
        return {"total_groups": tot[0], "wasted": tot[1], "groups": out}

    # ------------------------------------------------------------- files --
    @app.get("/api/file/{fid}")
    def file_info(fid: int):
        c = con()
        r = file_row(c, fid)
        out = file_json(c, cfg, [r])[0]
        copies = []
        if r["dup"]:
            copies = [p for p in (dbm.file_path(c, x[0]) for x in c.execute(
                "SELECT id FROM files WHERE dup = ? AND id != ? ORDER BY id", (r["dup"], fid))) if p]
        out.update({"full_path": full_path(r), "rel": r["rel"], "root_path": r["root_path"], "width": r["width"],
                    "height": r["height"], "camera": r["camera"], "copies": copies, "secret": is_secret(r["name"])})
        return out

    @app.get("/api/file/{fid}/text")
    def file_text(fid: int):
        c = con()
        r = file_row(c, fid)
        if is_secret(r["name"]):
            return {"text": None, "locked": True}
        # Read the file now when we can (keeps its line breaks); the index copy is whitespace-collapsed
        # and is the fallback (offline drives, cloud-only files, OCR text of images).
        live = None
        if r["online"] and not r["cloud"]:
            try:
                live = previews.extract_text_live(full_path(r))
            except Exception:
                live = None
        if live and live.strip():
            return {"text": live}
        body = c.execute("SELECT body FROM fts_words WHERE rowid = ?", (fid,)).fetchone()
        return {"text": body[0] if body and body[0] else None}

    @app.get("/thumb/{fid}")
    def thumb(fid: int):
        c = con()
        r = file_row(c, fid)
        headers = {"Cache-Control": "private, max-age=86400"}
        cached = previews.thumb_path(cfg, fid, r["mtime"])
        if os.path.isfile(cached):
            return FileResponse(cached, media_type="image/jpeg", headers=headers)
        if is_secret(r["name"]):
            try:
                return Response(previews.lock_card(), media_type="image/png", headers=headers)
            except Exception:
                raise HTTPException(404, "No preview for this file.")
        if not r["online"] or r["cloud"]:
            raise HTTPException(404, "No preview: the file is not available right now.")
        key = (fid, r["mtime"])
        res = thumbs_mem.get(key)
        if res is None:
            path = full_path(r)
            if _is_cloud_path(path):
                raise HTTPException(404, "This file is only in the cloud. Open it in Windows to download it.")
            if os.path.islink(lp(path)):
                raise HTTPException(404, "No preview for this file.")
            with preview_slots:  # decoding is heavy (memory, ffmpeg): a few at a time
                res = thumbs_mem.get(key)
                if res is None and os.path.isfile(cached):
                    return FileResponse(cached, media_type="image/jpeg", headers=headers)
                if res is None:
                    res = previews.preview(path)
                    if not res:
                        raise HTTPException(404, "No preview for this file.")
                    if res[1] == "image/jpeg" and r["kind"] in ("Photos", "Videos"):
                        tmp = cached.with_name(f"{cached.stem}.{threading.get_ident()}.tmp")
                        try:
                            cached.parent.mkdir(parents=True, exist_ok=True)
                            tmp.write_bytes(res[0])
                            os.replace(tmp, cached)
                        except OSError:
                            try:
                                tmp.unlink()
                            except OSError:
                                pass
                            thumbs_mem.put(key, res)
                    else:
                        thumbs_mem.put(key, res)
        data, mime = res
        if mime == "image/svg+xml":
            headers["Content-Security-Policy"] = SVG_CSP
        return Response(data, media_type=mime, headers=headers)

    @app.get("/file/{fid}")
    def raw_file(fid: int):
        c = con()
        r = file_row(c, fid)
        name = r["name"]
        if is_secret(name):
            raise HTTPException(403, "Key and password files are not shown here. Open it in Windows instead.")
        if r["cloud"]:
            raise HTTPException(404, "This file is only in the cloud. Open it in Windows to download it.")
        path = full_path(r)
        if not r["online"] or not os.path.isfile(lp(path)):
            raise HTTPException(404, "File not available. Is its drive connected?")
        if os.path.islink(lp(path)):  # the scanner never indexes links; one appearing later may point anywhere
            raise HTTPException(404, "File not available.")
        if _is_cloud_path(path):
            raise HTTPException(404, "This file is only in the cloud. Open it in Windows to download it.")
        ext = os.path.splitext(name)[1].lower()
        if ext in PLAIN_EXT:
            return FileResponse(lp(path), media_type="text/plain; charset=utf-8",
                                headers={"Content-Security-Policy": FILE_CSP})
        headers = {} if ext == ".pdf" else {"Content-Security-Policy": FILE_CSP}
        return FileResponse(lp(path), filename=name, content_disposition_type="inline", headers=headers)

    @app.post("/api/open")
    def open_file(body=Body(None)):
        c = con()
        body = _body(body)
        fid = (_ints([body.get("id")], 1) or [0])[0] if body.get("id") is not None else 0
        if not fid:
            raise HTTPException(400, "A file id is needed.")
        r = file_row(c, fid)
        path = full_path(r)
        if not r["online"] or not os.path.exists(lp(path)):
            raise HTTPException(404, "File not available. Is its drive connected?")
        how = body.get("how", "open")
        if os.path.islink(lp(path)):
            raise HTTPException(404, "File not available.")
        if how == "reveal":
            _reveal(path)
        elif how == "open":
            _startfile(path)
        else:
            raise HTTPException(400, "Choose open or reveal.")
        return {"ok": True}

    @app.post("/api/tags")
    def set_tags(body=Body(None)):
        c = con()
        body = _body(body)
        ids = _ints(body.get("ids"), 20000)
        add = _texts(body.get("add"), "add")[:100]
        rem = _texts(body.get("remove"), "remove", 200)[:100]
        for t in add + rem:
            t.encode("utf-8")  # lone surrogates -> 400 before anything is written
        c.execute("BEGIN IMMEDIATE")
        try:
            for i in range(0, len(ids), 500):
                ch = ids[i:i + 500]
                q = ",".join("?" * len(ch))
                for t in rem:
                    c.execute(f"DELETE FROM tags WHERE tag = ? AND file_id IN ({q})", [t] + ch)
                for t in add:
                    c.execute(f"INSERT OR REPLACE INTO tags(file_id, tag, src) SELECT id, ?, 'user' FROM files "
                              f"WHERE id IN ({q})", [t] + ch)
            c.execute("COMMIT")
        except BaseException:
            c.execute("ROLLBACK")
            raise
        FACET_VALUES.invalidate()
        return {"ok": True, "files": len(ids)}

    @app.post("/api/area")
    def set_area(body=Body(None)):
        """Change area/project in the index only (the files themselves are not moved)."""
        c = con()
        body = _body(body)
        ids = _ints(body.get("ids"), 50000)
        for k in ("area", "project"):
            if body.get(k) is not None and not isinstance(body.get(k), str):
                raise HTTPException(400, f"{k} must be text")
        area = (body.get("area") or "").strip()[:120]
        project = (body.get("project") or "").strip()[:120]
        if not area:
            raise HTTPException(400, "An area is needed.")
        c.execute("BEGIN IMMEDIATE")
        try:
            for i in range(0, len(ids), 500):
                ch = ids[i:i + 500]
                c.execute(f"UPDATE files SET area = ?, project = ?, area_by = 'user' WHERE id IN "
                          f"({','.join('?' * len(ch))})", [area, project] + ch)
            c.execute("COMMIT")
        except BaseException:
            c.execute("ROLLBACK")
            raise
        FACET_VALUES.invalidate()
        return {"ok": True, "files": len(ids)}

    # ------------------------------------------------------------- roots --
    def roots_list(c) -> list[dict]:
        out = []
        for r in c.execute("SELECT r.id, r.path, r.label, r.volume, r.kind, r.online, r.last_scan, r.added, "
                           "(SELECT count(*) FROM files f WHERE f.root_id = r.id) AS files, "
                           "(SELECT coalesce(sum(size), 0) FROM files f WHERE f.root_id = r.id) AS size "
                           "FROM roots r ORDER BY r.id"):
            d = dict(r)
            d["online"] = bool(d["online"])
            out.append(d)
        return out

    @app.get("/api/roots")
    def get_roots():
        return roots_list(con())

    @app.post("/api/roots")
    def add_root(body=Body(None)):
        c = con()
        body = _body(body)
        path = body.get("path")
        if not isinstance(path, str) or not path.strip() or "\x00" in path or not os.path.isabs(path.strip()):
            raise HTTPException(400, "a full folder path is needed")
        path = path.strip()
        kind = body.get("kind") or "folder"
        if not isinstance(kind, str):
            raise HTTPException(400, "Kind must be folder, drive, external or code.")
        try:
            if not os.path.isdir(lp(path)):
                raise HTTPException(400, "Folder not found or not reachable.")
        except (OSError, ValueError):
            raise HTTPException(400, "Folder not found or not reachable.")
        label = body.get("label")
        try:
            rid = scanner.add_root(c, path, None if label in (None, "") else str(label), kind,
                                   rules=rules_mod.load_rules(cfg))
        except ValueError as e:
            raise HTTPException(400, str(e))
        FACET_VALUES.invalidate()
        root = next((r for r in roots_list(c) if r["id"] == rid), {"id": rid})
        return {"ok": True, **root}

    @app.delete("/api/roots")
    def remove_root(id: int):
        c = con()
        if not 0 < id < MAX_ID:
            raise HTTPException(404, "That folder is not in the index.")
        if not c.execute("SELECT 1 FROM roots WHERE id = ?", (id,)).fetchone():
            raise HTTPException(404, "That folder is not in the index.")
        n = scanner.remove_root(c, id, cfg)
        FACET_VALUES.invalidate()
        return {"ok": True, "removed": n}

    # ---------------------------------------------------- settings, rules --
    @app.get("/api/settings")
    def get_settings():
        return config_mod.load_settings(cfg)

    @app.put("/api/settings")
    def put_settings(body=Body(None)):
        if not isinstance(body, dict):
            raise HTTPException(400, "settings must be an object")
        return config_mod.save_settings(cfg, _check_settings(body))

    @app.get("/api/rules")
    def get_rules():
        return rules_mod.load_rules(cfg).to_json()

    @app.put("/api/rules")
    def put_rules(body=Body(None)):
        if not isinstance(body, dict):
            raise HTTPException(400, "rules must be an object")
        try:
            json.dumps(body, ensure_ascii=False).encode("utf-8")
            rules_mod.save_user_rules(cfg, body)
        except (ValueError, TypeError, KeyError, UnicodeError) as e:
            raise HTTPException(400, f"rules not saved: {e}")
        return rules_mod.load_rules(cfg).to_json()

    # -------------------------------------------------------------- jobs --
    def runner():
        if jobs is None:
            raise HTTPException(503, "Background jobs are not available.")
        return jobs

    @app.post("/api/jobs")
    def submit_job(body=Body(None)):
        body = _body(body)
        if not isinstance(body.get("type"), str):
            raise HTTPException(400, "Job type must be scan, text, ocr, ai or all.")
        roots = body.get("roots")
        roots = _ints(roots, 1000) if roots else None
        try:
            jid = runner().submit(str(body.get("type") or ""), roots)
        except ValueError as e:
            raise HTTPException(400, str(e))
        except RuntimeError as e:
            raise HTTPException(503, str(e))
        return {"job_id": jid}

    @app.get("/api/jobs")
    def list_jobs():
        return runner().list()

    @app.post("/api/jobs/{jid}/cancel")
    def cancel_job(jid: int):
        return {"ok": bool(runner().cancel(jid))}

    @app.get("/api/drives")
    def drives():
        try:
            return scanner.list_drives()
        except Exception:
            return []

    return app
