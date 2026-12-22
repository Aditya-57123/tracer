"""API robustness: bad ids, bad bodies, hostile search text, settings/rules validation, concurrency.

Synthetic data only (pytest tmp dirs). Nothing here may ever answer 500.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tracer_engine import db, scanner
from tracer_engine.api import create_app
from tracer_engine.config import Config, save_settings
from tracer_engine.rules import load_rules
from conftest import make_docx, make_pdf, make_photo, write

TOKEN = "edge-token"
H = {"X-Tracer-Token": TOKEN}
HUGE = "99999999999999999999999"


def build_mini(tmp_path: Path) -> dict:
    home = tmp_path / "home"
    p = {
        "photo": make_photo(home / "Pictures" / "IMG_20230512_101010.jpg", 1),
        "pdf": make_pdf(home / "Docs" / "report.pdf", "Quarterly zebracorn"),
        "docx": make_docx(home / "Docs" / "cv.docx", ["Jane pelican"]),
        "txt": write(home / "Docs" / "notes.txt", "flamingo notes"),
        "weird": write(home / "100% [draft] _x_ 'q'.txt", "weird name body"),
        "emoji": write(home / "Fotos 🎉" / "نص عربي.txt", "rtl body"),
    }
    for i in range(6):
        make_photo(home / "Many" / f"photo_{i:02d}.jpg", 100 + i)
    cfg = Config(data_dir=tmp_path / "data", models_dir=tmp_path / "no-models")
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    save_settings(cfg, {"timezone": "UTC"})
    con = db.connect(cfg.db_path)
    rid = scanner.add_root(con, str(home), "Home", "folder")
    scanner.scan(con, cfg, load_rules(cfg))
    from tracer_engine.text import run_text

    run_text(con, cfg)
    con.close()
    return {"cfg": cfg, "home": home, "paths": p, "root_id": rid, "db_path": cfg.db_path}


@pytest.fixture
def mini(tmp_path):
    return build_mini(tmp_path)


@pytest.fixture
def client(mini):
    app = create_app(mini["cfg"], TOKEN, jobs=None)
    with TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False) as c:
        yield c
    app.state.pool.close_all()


def fid(mini, name: str) -> int:
    con = sqlite3.connect(mini["db_path"])
    try:
        return con.execute("SELECT id FROM files WHERE name = ?", (name,)).fetchone()[0]
    finally:
        con.close()


def ok(r, *codes):
    assert r.status_code < 500, (r.status_code, r.text[:300])
    if codes:
        assert r.status_code in codes, (r.status_code, r.text[:300])
    return r


# ------------------------------------------------------------------ ids --
@pytest.mark.parametrize("path", ["/api/file/{}", "/api/file/{}/text", "/thumb/{}", "/file/{}"])
@pytest.mark.parametrize("val", ["999999", HUGE, "-1", "0"])
def test_missing_ids_are_404(client, path, val):
    ok(client.get(path.format(val), headers=H), 404, 422)


@pytest.mark.parametrize("path", ["/api/file/abc", "/thumb/1.5", "/file/%00"])
def test_non_numeric_ids_are_client_errors(client, path):
    ok(client.get(path, headers=H), 404, 422)


def test_roots_delete_bad_ids(client):
    ok(client.delete(f"/api/roots?id={HUGE}", headers=H), 404, 422)
    ok(client.delete("/api/roots?id=abc", headers=H), 422)
    ok(client.delete("/api/roots", headers=H), 422)


def test_open_missing_and_bad(client, mini, monkeypatch):
    from tracer_engine import api as api_mod

    monkeypatch.setattr(api_mod, "_startfile", lambda p: None)
    monkeypatch.setattr(api_mod, "_reveal", lambda p: None)
    i = fid(mini, "notes.txt")
    os.remove(mini["paths"]["txt"])
    ok(client.post("/api/open", json={"id": i}, headers=H), 404)
    ok(client.post("/api/open", json={"id": HUGE}, headers=H), 400, 404)
    ok(client.post("/api/open", json={"id": "x"}, headers=H), 400)
    ok(client.post("/api/open", json={}, headers=H), 400)
    ok(client.post("/api/open", json=[1], headers=H), 400, 422)
    ok(client.post("/api/open", content=b"{not json", headers={**H, "Content-Type": "application/json"}), 400, 422)


# --------------------------------------------------------------- bodies --
def test_tags_body_validation(client, mini):
    i = fid(mini, "report.pdf")
    ok(client.post("/api/tags", json={"ids": "123", "add": ["x"]}, headers=H), 400)
    ok(client.post("/api/tags", json={"ids": {"a": 1}, "add": ["x"]}, headers=H), 400)
    ok(client.post("/api/tags", json={"ids": [HUGE], "add": ["x"]}, headers=H), 400)
    raw = ('{"ids": [%d], "add": ["\\ud800bad"]}' % i).encode()  # a lone surrogate, as JSON allows
    ok(client.post("/api/tags", content=raw, headers={**H, "Content-Type": "application/json"}), 400)
    ok(client.post("/api/tags", json={"ids": [i], "add": [{"x": 1}]}, headers=H), 200, 400)
    # a single string is one tag, not one tag per character
    ok(client.post("/api/tags", json={"ids": [i], "add": "beach"}, headers=H), 200)
    info = client.get(f"/api/file/{i}", headers=H).json()
    assert [t["t"] for t in info["tags"]] == ["beach"]
    ok(client.post("/api/tags", json=None, headers=H), 400, 422)


def test_area_body_validation(client, mini):
    i = fid(mini, "report.pdf")
    ok(client.post("/api/area", json={"ids": [i], "area": "x" * 10_000}, headers=H), 200, 400)
    info = client.get(f"/api/file/{i}", headers=H).json()
    assert len(info["area"]) <= 200
    ok(client.post("/api/area", json={"ids": "1", "area": "Office"}, headers=H), 400)
    ok(client.post("/api/area", json={"ids": [i], "area": ["Office"]}, headers=H), 400)


def test_roots_body_validation(client, tmp_path):
    ok(client.post("/api/roots", json={"path": "C:\\bad\x00path"}, headers=H), 400)
    ok(client.post("/api/roots", json={"path": 5}, headers=H), 400)
    d = tmp_path / "ok-dir"
    d.mkdir()
    ok(client.post("/api/roots", json={"path": str(d), "kind": ["x"]}, headers=H), 400)
    ok(client.post("/api/roots", json={"path": str(d), "kind": "bogus"}, headers=H), 400)
    r = ok(client.post("/api/roots", json={"path": str(d), "label": 5}, headers=H), 200).json()
    assert r["label"] == "5"


def test_settings_validation(client):
    for bad in ({"skip_dirs": "node_modules"}, {"theme": 5}, {"ai_enabled": "yes"}, {"skip_dirs": [1, 2]},
                {"first_run_done": "no"}, {"density": None, "accent": ["x"]}):
        ok(client.put("/api/settings", json=bad, headers=H), 400)
    ok(client.put("/api/settings", json=[1, 2], headers=H), 400, 422)
    s = ok(client.get("/api/settings", headers=H), 200).json()
    assert isinstance(s["skip_dirs"], list) and isinstance(s["theme"], str)
    r = ok(client.put("/api/settings", json={"timezone": "Not/AZone", "theme": "paper"}, headers=H), 200, 400)
    assert ok(client.get("/api/settings", headers=H)).json()["timezone"] != "Not/AZone"


@pytest.mark.parametrize("bad", [
    {"projects": "abc"}, {"projects": [{"name": "X", "match": "("}]}, {"areas": "Office"},
    {"code_min_image_bytes": "big"}, {"kinds": [{"kind": "Photos", "ext": ".jpg"}]},
    {"personal": "(a+)+$"}, {"secret_extra": "(x*)*y"}, {"projects": [{"name": "Y", "match": "(\\w+\\s?)+$"}]},
    {"office_groups": [{"name": "Z", "keywords": "abc"}]}, {"personal": 5},
])
def test_rules_validation_never_breaks_rules(client, mini, bad):
    ok(client.put("/api/rules", json=bad, headers=H), 400)
    assert not mini["cfg"].rules_path.exists() or json.loads(mini["cfg"].rules_path.read_text("utf-8")) != bad
    assert ok(client.get("/api/rules", headers=H), 200).json()["areas"]


def test_hand_edited_bad_rules_file_does_not_crash(client, mini):
    mini["cfg"].rules_path.write_text(json.dumps({"projects": "abc", "areas": 5, "personal": "(a+)+$",
                                                  "code_min_image_bytes": "x", "kinds": [{"kind": 1}]}),
                                      encoding="utf-8")
    assert ok(client.get("/api/rules", headers=H), 200).json()["areas"]
    rules = load_rules(mini["cfg"])
    t0 = time.perf_counter()
    rules.classify(["a" * 40 + "!"], "a" * 40 + "!.txt", "Documents")
    assert time.perf_counter() - t0 < 1


# --------------------------------------------------------------- search --
NASTY = ['"', '""', '"""', "'", "*", "**", "-", "--x", "NEAR", "NEAR(a b)", "a NEAR/2 b", ":", "a:b", "name:x",
         "body:", "^x", "x^", "(", ")", "((a)", "a OR", "AND", "NOT x", "{name}:x", "[x]", "%", "_", "%_\\",
         "\\", "'; DROP TABLE files; --", "\x00", "a\x00b", "🎉", "🎉🎉🎉", "نص", "über", "日本語", "x" * 5000,
         " ".join(["word"] * 400), "year:abc", "year:99999", "year:0000-9999", "size>xx", "size>", "size<-1",
         "size>99999999999999999999999tb", "before:2024-13", "after:2024-99-99", "before:x", "type:",
         "type:\"", "in:\"", 'drive:"D: drive', "tag:%", "project:_", "ext:.", "a\"b\"c", "\u202eevil"]


@pytest.mark.parametrize("q", NASTY)
def test_hostile_search_text_never_500(client, q):
    for mode in ("all", "names", "text", "photos"):
        ok(client.get("/api/files", params={"q": q, "mode": mode}, headers=H), 200)
    ok(client.get("/api/suggest", params={"q": q}, headers=H), 200)
    ok(client.get("/api/facets", params={"q": q}, headers=H), 200)


def test_long_query_is_fast(client):
    q = " ".join(f"nomatch{i}xyz" for i in range(300))
    t0 = time.perf_counter()
    ok(client.get("/api/files", params={"q": q}, headers=H), 200)
    ok(client.get("/api/suggest", params={"q": q}, headers=H), 200)
    assert time.perf_counter() - t0 < 3


@pytest.mark.parametrize("params", [
    {"offset": HUGE}, {"offset": "-5"}, {"limit": HUGE}, {"limit": "0"}, {"limit": "-1"}, {"sort": "bogus"},
    {"sort": "relevance"}, {"min_mb": "inf"}, {"min_mb": "nan"}, {"max_mb": "1e300"}, {"min_mb": "-inf"},
    {"min_mb": "abc"}, {"year": HUGE}, {"year": "abc"}, {"year": "-5"}, {"month": "2024-13"},
    {"month": "abcd"}, {"from": "2024-13-45"}, {"to": "x"}, {"folder": "%_[]'\"\\"}, {"folder": "/"},
    {"path": "%"}, {"ext": ""}, {"ext": "."}, {"dup": "x"}, {"mode": "bogus"}, {"mode": "photos"},
    {"code": "1", "kind": "Code & data"}, {"source": "nope"}, {"tag": "%"}, {"offset": "100000"},
])
def test_bad_filter_values_never_500(client, params):
    for path in ("/api/files", "/api/facets", "/api/timeline", "/api/map/tree", "/api/map/graph", "/api/dups",
                 "/api/folders"):
        ok(client.get(path, params=params, headers=H), 200, 422)


def test_paging_beyond_total(client):
    r = ok(client.get("/api/files", params={"offset": 100000}, headers=H), 200).json()
    assert r["items"] == [] and r["total"] > 0
    r = ok(client.get("/api/dups", params={"offset": 100000}, headers=H), 200).json()
    assert r["groups"] == []


def test_map_tree_depth_values(client):
    for d in ("-5", "0", "1", "100", HUGE):
        ok(client.get("/api/map/tree", params={"depth": d}, headers=H), 200, 422)


def test_special_char_names_findable(client, mini):
    r = ok(client.get("/api/files", params={"q": "100%"}, headers=H)).json()
    assert any(f["name"].startswith("100% [draft]") for f in r["items"])
    r = ok(client.get("/api/files", params={"q": "[draft]"}, headers=H)).json()
    assert any(f["name"].startswith("100% [draft]") for f in r["items"])
    r = ok(client.get("/api/files", params={"q": "عربي"}, headers=H)).json()
    assert [f["name"] for f in r["items"]] == ["نص عربي.txt"]
    r = ok(client.get("/api/files", params={"folder": "Fotos 🎉", "source": "Home"}, headers=H)).json()
    assert r["total"] == 1
    i = fid(mini, "نص عربي.txt")
    assert "rtl body" in ok(client.get(f"/file/{i}?t={TOKEN}"), 200).text
    i = fid(mini, "100% [draft] _x_ 'q'.txt")
    r = ok(client.get(f"/file/{i}?t={TOKEN}"), 200)
    assert "weird name body" in r.text


# ----------------------------------------------------------- headers etc --
def test_auth_and_host_on_every_route(client):
    for path in ("/api/stats", "/api/files", "/thumb/1", "/file/1", "/api/roots"):
        assert client.get(path).status_code == 401
        assert client.get(path, headers={**H, "Host": "evil.example"}).status_code == 403
        assert client.get(path, headers={**H, "Host": "[::1]:80"}).status_code == 403
    assert client.post("/api/tags", json={"ids": []}).status_code == 401
    assert client.put("/api/settings", json={}, headers={"X-Tracer-Token": TOKEN + "x"}).status_code == 401


def test_preflight_and_unknown_route(client):
    r = client.options("/api/tags", headers={"Origin": "http://tauri.localhost",
                                             "Access-Control-Request-Method": "POST",
                                             "Access-Control-Request-Headers": "content-type, x-tracer-token"})
    assert r.status_code == 200
    ok(client.get("/api/nope", headers=H), 404)
    ok(client.post("/api/files", headers=H), 405)


def test_symlinked_file_never_served(client, mini, tmp_path):
    outside = write(tmp_path / "outside" / "secret-ish.txt", "outside the roots")
    i = fid(mini, "notes.txt")
    target = mini["paths"]["txt"]
    os.remove(target)
    try:
        os.symlink(outside, target)
    except OSError:
        pytest.skip("symlinks need developer mode here")
    r = client.get(f"/file/{i}?t={TOKEN}")
    assert r.status_code == 404 and "outside the roots" not in r.text


# ---------------------------------------------------------- concurrency --
def test_parallel_thumbnails(client, mini):
    con = sqlite3.connect(mini["db_path"])
    ids = [r[0] for r in con.execute("SELECT id FROM files WHERE kind='Photos'")]
    ids += [r[0] for r in con.execute("SELECT id FROM files WHERE ext IN ('.pdf', '.docx', '.txt')")]
    con.close()
    assert len(ids) >= 8

    def get(i):
        return client.get(f"/thumb/{i}?t={TOKEN}").status_code

    with ThreadPoolExecutor(32) as ex:
        codes = list(ex.map(get, [ids[n % len(ids)] for n in range(100)]))
    assert all(c in (200, 404) for c in codes), codes
    assert codes.count(200) >= 90
    left = list((mini["cfg"].thumbs_dir).rglob("*.tmp")) + list((mini["cfg"].thumbs_dir).rglob("*.part"))
    assert not left


# ------------------------------------------------- stats extras, messages --
def test_stats_undated_and_pending(client, mini):
    s = ok(client.get("/api/stats", headers=H), 200).json()
    assert s["undated"] == 0
    assert set(s["pending"]) == {"text", "ocr", "ai"} and s["pending"]["text"] == 0
    assert s["pending"]["ai"] >= 7  # the camera photos have not been looked at
    con = sqlite3.connect(mini["db_path"])
    con.execute("UPDATE files SET year = NULL, month = NULL WHERE name = 'notes.txt'")
    con.execute("UPDATE files SET text_state = 0 WHERE name = 'report.pdf'")
    con.commit()
    con.close()
    time.sleep(0.1)
    s = ok(client.get("/api/stats", headers=H), 200).json()
    assert s["undated"] == 1


def test_error_messages_are_friendly_sentences(client, tmp_path):
    for r in (client.get("/api/file/999999", headers=H),
              client.post("/api/roots", json={"path": str(tmp_path / "missing")}, headers=H),
              client.post("/api/area", json={"ids": [1], "area": ""}, headers=H),
              client.get("/api/stats"),
              client.get("/api/stats", headers={**H, "Host": "evil.example"}),
              client.delete("/api/roots?id=424242", headers=H)):
        d = r.json()["detail"]
        assert isinstance(d, str) and d[0].isupper() and d.endswith("."), d
    assert client.post("/api/roots", json={"path": str(tmp_path / "missing")},
                       headers=H).json()["detail"] == "Folder not found or not reachable."
