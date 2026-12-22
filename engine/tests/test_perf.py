"""Speed on a synthetic 200k-file index (rows inserted directly) and scanner throughput on 20k small files.

The target is ~500 ms per API call (measured through the app, warm). The assertion ceiling is looser
(CEILING_MS) so a busy machine does not fail the suite; it still catches regressions (before the covering
indexes, /api/facets took 14 s and /api/map/tree 13 s here). Timings are printed with -s.

Opt-in (they take minutes and depend on how busy the machine is):
    set TRACER_PERF=1 && .venv/Scripts/python -m pytest -q -s tests/test_perf.py"""
from __future__ import annotations

import os
import statistics
import time

import pytest
from fastapi.testclient import TestClient

from tracer_engine import db, scanner
from tracer_engine.api import create_app
from tracer_engine.config import Config, save_settings
from tracer_engine.rules import load_rules
from test_search import NOW, WORDS, add_root

pytestmark = pytest.mark.skipif(os.environ.get("TRACER_PERF") != "1",
                                reason="performance checks: set TRACER_PERF=1 to run them")

TOKEN = "perf"
H = {"X-Tracer-Token": TOKEN}
BUDGET_MS = 500
CEILING_MS = 2000
TIMINGS: dict[str, float] = {}


def build_realistic(tmp, n: int = 200_000):
    """n files in ~12k folders over 3 roots (files cluster in folders, as on real disks)."""
    import random

    cfg = Config(data_dir=tmp / "data", models_dir=tmp / "no-models")
    cfg.data_dir.mkdir(parents=True)
    con = db.connect(cfg.db_path)
    rnd = random.Random(11)
    roots = [add_root(con, f"X:\\r{i}", f"Root {i}") for i in range(3)]
    areas = ["Personal", "Office", "Projects", "Unsorted", "Photo library", "Old backups", "Telegram"]
    kinds = ["Photos"] * 5 + ["Documents"] * 3 + ["Videos", "Archives", "Other", "Code & data"]
    exts = {"Photos": ".jpg", "Documents": ".pdf", "Videos": ".mp4", "Archives": ".zip", "Other": ".bin",
            "Code & data": ".py"}
    folders = []
    for _ in range(12_000):
        folders.append((rnd.choice(roots), "/".join(rnd.choice(WORDS).title() for _ in range(rnd.randint(1, 5))),
                        rnd.choice(areas), rnd.choice(["", "", "", "RadioKit", "Zephyr", "Tracer", "Zeta"])))
    rows, fts1, fts2 = [], [], []
    for i in range(1, n + 1):
        root, folder, area, project = folders[min(int(rnd.expovariate(1 / 1500)), len(folders) - 1)]
        kind = rnd.choice(kinds)
        name = f"{rnd.choice(WORDS)} {rnd.choice(WORDS)} {i}{exts[kind]}"
        y = rnd.randint(2005, 2025)
        rows.append((i, root, f"{folder}/{name}", name, exts[kind], kind, rnd.randint(1000, 10_000_000),
                     NOW - rnd.randint(0, 10**8), f"{y}-{rnd.randint(1, 12):02d}-10", y, rnd.randint(1, 12),
                     "modified", area, project, folder, (i - i % 40) if i > 40 and i % 40 < 2 else 0))
        fts1.append((i, name, db.path_words(folder), ""))
        fts2.append((i, name, db.path_words(folder)))
    con.execute("BEGIN")
    con.executemany("INSERT INTO files(id, root_id, rel, name, ext, kind, size, mtime, date, year, month, date_src, "
                    "area, project, folder, dup) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    con.executemany("INSERT INTO fts_words(rowid, name, path, body) VALUES (?,?,?,?)", fts1)
    con.executemany("INSERT INTO fts_tri(rowid, name, path) VALUES (?,?,?)", fts2)
    con.executemany("INSERT OR IGNORE INTO tags(file_id, tag, src) VALUES (?,?, 'ai')",
                    [(i, rnd.choice(["beach", "sunset", "dog", "food", "mountain"])) for i in range(1, n, 4)])
    con.execute("COMMIT")
    con.close()
    return cfg


@pytest.fixture(scope="module")
def big_client(tmp_path_factory):
    cfg = build_realistic(tmp_path_factory.mktemp("perf200k"))
    app = create_app(cfg, TOKEN, jobs=None)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        yield c
    app.state.pool.close_all()


CALLS = [
    ("files", "/api/files", {}),
    ("files q", "/api/files", {"q": "report"}),
    ("files q2", "/api/files", {"q": "budget plan"}),
    ("files filters", "/api/files", {"area": "Office", "kind": "Documents", "year": "2020", "sort": "size"}),
    ("files folder", "/api/files", {"source": "Root 1", "folder": "Alpha"}),
    ("files photos page 50", "/api/files", {"kind": "Photos", "offset": 6000, "sort": "name"}),
    ("files typo", "/api/files", {"q": "reprot"}),
    ("facets", "/api/facets", {}),
    ("facets q", "/api/facets", {"q": "invoice", "area": "Personal"}),
    ("suggest", "/api/suggest", {"q": "radi"}),
    ("suggest 2", "/api/suggest", {"q": "family tr"}),
    ("map tree", "/api/map/tree", {}),
    ("map tree filtered", "/api/map/tree", {"kind": "Photos"}),
    ("timeline", "/api/timeline", {}),
    ("timeline q", "/api/timeline", {"q": "trip"}),
    ("map graph", "/api/map/graph", {}),
    ("stats", "/api/stats", {}),
    ("dups", "/api/dups", {}),
]


@pytest.mark.parametrize("label,path,params", CALLS, ids=[c[0] for c in CALLS])
def test_api_speed_200k(big_client, label, path, params):
    r = big_client.get(path, params=params, headers=H)  # warm caches
    assert r.status_code == 200, r.text[:200]
    times = []
    for _ in range(3):
        t0 = time.perf_counter()
        r = big_client.get(path, params=params, headers=H)
        times.append((time.perf_counter() - t0) * 1000)
        assert r.status_code == 200
    ms = statistics.median(times)
    TIMINGS[label] = ms
    print(f"{label}: {ms:.0f} ms")
    assert ms < CEILING_MS, f"{label} took {ms:.0f} ms (target {BUDGET_MS} ms)"


def test_scanner_throughput_20k(tmp_path):
    root = tmp_path / "many"
    n = 20_000
    for d in range(100):
        sub = root / f"folder {d:03d}" / ("deep" if d % 2 else "")
        sub.mkdir(parents=True, exist_ok=True)
        for i in range(n // 100):
            with open(sub / f"note {d}-{i}.txt", "wb") as f:
                f.write(b"x" * (50 + i))
    cfg = Config(data_dir=tmp_path / "data", models_dir=None)
    cfg.data_dir.mkdir()
    save_settings(cfg, {"timezone": "UTC"})
    con = db.connect(cfg.db_path)
    scanner.add_root(con, str(root), "Many")
    rules = load_rules(cfg)
    t0 = time.perf_counter()
    s = scanner.scan(con, cfg, rules)
    first = time.perf_counter() - t0
    t0 = time.perf_counter()
    s2 = scanner.scan(con, cfg, rules)
    again = time.perf_counter() - t0
    con.close()
    assert s["new"] == n and s2["unchanged"] == n
    print(f"scan 20k: {n / first:.0f} files/s first, {n / again:.0f} files/s unchanged")
    assert n / first > 500 and n / again > 3000
