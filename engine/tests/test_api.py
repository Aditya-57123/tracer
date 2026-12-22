"""API: auth / CORS / Host checks, every route's shape, secrets, raw file safety (synthetic data only)."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tracer_engine import api as api_mod
from tracer_engine import db, scanner
from tracer_engine.api import create_app
from tracer_engine.rules import load_rules

TOKEN = "test-token-123"
H = {"X-Tracer-Token": TOKEN}
FILE_KEYS = {"id", "name", "ext", "kind", "size", "hsize", "date", "date_src", "area", "project", "folder", "source",
             "online", "cloud", "dup", "tags", "has_text", "has_thumb"}


@pytest.fixture
def world(synthetic_world):
    w = synthetic_world
    home = w["home"]
    # a few extra files for viewer safety checks
    (home / "Web").mkdir(parents=True, exist_ok=True)
    (home / "Web" / "logo.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script>'
                                           '<rect width="10" height="10"/></svg>', encoding="utf-8")
    (home / "Web" / "feed.xml").write_text("<rss><script>x</script></rss>", encoding="utf-8")
    (home / "scripts").mkdir(parents=True, exist_ok=True)
    (home / "scripts" / "toolbox.py").write_text("print('toolbox')", encoding="utf-8")
    (home / "Projects" / "RadioKit").mkdir(parents=True, exist_ok=True)
    (home / "Projects" / "RadioKit" / "RadioKit notes.txt").write_text("antenna calibration", encoding="utf-8")
    con = db.connect(w["db_path"])
    scanner.scan(con, w["cfg"], load_rules(w["cfg"]))
    con.close()
    return w


@pytest.fixture
def client(world):
    app = create_app(world["cfg"], TOKEN, jobs=None)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        yield c
    app.state.pool.close_all()


def fid(world, name: str) -> int:
    con = sqlite3.connect(world["db_path"])
    try:
        r = con.execute("SELECT id FROM files WHERE name = ?", (name,)).fetchone()
        assert r, f"{name} not indexed"
        return r[0]
    finally:
        con.close()


# -------------------------------------------------------------- security --
def test_token_required(client):
    assert client.get("/api/health").status_code == 401
    assert client.get("/api/health", headers={"X-Tracer-Token": "nope"}).status_code == 401
    r = client.get("/api/health", headers=H)
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["version"]
    assert client.get(f"/api/health?t={TOKEN}").status_code == 200
    assert client.post(f"/api/tags?t={TOKEN}", json={"ids": [], "add": ["x"]}).status_code == 401


def test_host_header_checked(client):
    assert client.get("/api/health", headers={**H, "Host": "evil.example"}).status_code == 403
    assert client.get("/api/health", headers={**H, "Host": "127.0.0.1.evil.example"}).status_code == 403
    assert client.get("/api/health", headers={**H, "Host": "localhost:8770"}).status_code == 200
    assert client.get("/api/health", headers={**H, "Host": "127.0.0.1:8770"}).status_code == 200


@pytest.mark.parametrize("origin", ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost",
                                    "http://localhost:1420"])
def test_cors_allowed_origins(client, origin):
    r = client.options("/api/files", headers={"Origin": origin, "Access-Control-Request-Method": "PUT",
                                              "Access-Control-Request-Headers": "x-tracer-token, content-type"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == origin
    assert "x-tracer-token" in r.headers["access-control-allow-headers"].lower()
    r = client.get("/api/health", headers={**H, "Origin": origin})
    assert r.headers["access-control-allow-origin"] == origin


def test_cors_other_origin_refused(client):
    r = client.options("/api/files", headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in r.headers
    r = client.get("/api/health", headers={**H, "Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in r.headers


def test_security_headers(client):
    r = client.get("/api/stats", headers=H)
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "default-src 'none'" in r.headers["content-security-policy"]
    assert r.headers["referrer-policy"] == "no-referrer"


def test_secrets_never_served(client, world):
    for name, content in (("server.pem", "PRIVATE KEY"), ("passwords.txt", "hunter2"), (".env", "topsecret")):
        i = fid(world, name)
        r = client.get(f"/file/{i}", headers=H)
        assert r.status_code == 403 and content not in r.text
        r = client.get(f"/api/file/{i}/text", headers=H)
        assert r.json() == {"text": None, "locked": True}
        r = client.get(f"/thumb/{i}", headers=H)
        assert content.encode() not in r.content
        if r.status_code == 200:
            assert r.headers["content-type"] == "image/png"  # the lock card
        info = client.get(f"/api/file/{i}", headers=H).json()
        assert info["secret"] is True
    # and never findable by their contents
    assert client.get("/api/files", params={"q": "hunter2"}, headers=H).json()["total"] == 0


def test_html_svg_xml_served_as_plain_text(client, world):
    for name in ("saved.html", "logo.svg", "feed.xml"):
        r = client.get(f"/file/{fid(world, name)}?t={TOKEN}")
        assert r.status_code == 200, name
        assert r.headers["content-type"].startswith("text/plain"), name
        assert "sandbox" in r.headers["content-security-policy"]


def test_svg_thumb_has_sandbox_csp(client, world):
    r = client.get(f"/thumb/{fid(world, 'logo.svg')}?t={TOKEN}")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/svg+xml")
    assert r.headers["content-security-policy"] == "default-src 'none'; style-src 'unsafe-inline'; sandbox"


def test_raw_file_and_range(client, world):
    i = fid(world, "notes.txt")
    r = client.get(f"/file/{i}?t={TOKEN}")
    assert r.status_code == 200 and "flamingo" in r.text
    r = client.get(f"/file/{fid(world, 'quarterly_report.pdf')}?t={TOKEN}", headers={"Range": "bytes=0-3"})
    assert r.status_code in (200, 206) and r.content.startswith(b"%PDF")
    assert client.get("/file/999999", headers=H).status_code == 404


def test_cloud_file_never_opened(client, world):
    if not world.get("cloud_marked"):
        pytest.skip("could not mark a file offline here")
    i = fid(world, "cloud_only.pdf")
    assert client.get(f"/file/{i}", headers=H).status_code == 404
    assert client.get(f"/thumb/{i}", headers=H).status_code == 404
    assert client.get(f"/api/file/{i}/text", headers=H).json()["text"] is None


# ---------------------------------------------------------------- routes --
def test_stats(client):
    s = client.get("/api/stats", headers=H).json()
    for k in ("files", "size", "size_bytes", "roots", "docs", "ocr", "ai", "dups", "areas"):
        assert k in s
    assert s["files"] > 10 and isinstance(s["size"], str) and s["size_bytes"] > 0
    assert {"id", "label", "path", "kind", "online", "last_scan", "files"} <= set(s["roots"][0])
    for k in ("docs", "ocr", "ai"):
        assert set(s[k]) == {"done", "total"}
    assert s["docs"]["done"] > 0
    assert s["ai"]["total"] >= 2  # the two camera photos (code root and tiny files excluded)
    assert s["dups"]["files"] >= 4 and s["dups"]["wasted"] >= 300_000
    assert all(set(a) == {"v", "n", "s"} for a in s["areas"])


def test_files_shape_and_search(client, world):
    r = client.get("/api/files", headers=H).json()
    assert set(r) >= {"total", "items"} and r["total"] == len(r["items"])
    assert all(FILE_KEYS <= set(f) for f in r["items"])
    assert not any(f["kind"] == "Code & data" for f in r["items"])
    r = client.get("/api/files", params={"q": "radi"}, headers=H).json()
    assert r["items"][0]["name"] == "RadioKit notes.txt"
    r = client.get("/api/files", params={"q": "radoikit"}, headers=H).json()
    assert r["items"] and r["items"][0]["name"] == "RadioKit notes.txt"
    r = client.get("/api/files", params={"q": "zebracorn"}, headers=H).json()  # pdf body text
    assert [f["name"] for f in r["items"]] == ["quarterly_report.pdf"] and r["items"][0]["has_text"]
    r = client.get("/api/files", params={"q": "type:pdf", "sort": "name", "limit": 2}, headers=H).json()
    assert len(r["items"]) == 2 and r["total"] >= 3
    r2 = client.get("/api/files", params={"q": "type:pdf", "sort": "name", "limit": 2, "offset": 2}, headers=H).json()
    assert not {f["id"] for f in r["items"]} & {f["id"] for f in r2["items"]}
    assert client.get("/api/files", params={"q": "toolbox"}, headers=H).json()["total"] == 0  # code hidden
    r = client.get("/api/files", params={"code": "1", "q": "toolbox"}, headers=H).json()
    assert [f["name"] for f in r["items"]] == ["toolbox.py"]
    r = client.get("/api/files", params={"kind": "Code & data", "q": "toolbox"}, headers=H).json()
    assert [f["name"] for f in r["items"]] == ["toolbox.py"]
    r = client.get("/api/files", params={"q": "dog", "mode": "photos"}, headers=H).json()
    assert r["total"] == 0 and "note" in r


def test_facets(client):
    r = client.get("/api/facets", headers=H).json()
    for k in ("area", "project", "kind", "source", "ext", "year", "tag"):
        assert isinstance(r[k], list), k
        assert all(set(x) == {"v", "n", "s"} for x in r[k])
    assert set(r["total"]) == {"n", "s"}
    # each facet is counted without its own filter
    one = client.get("/api/facets", params={"kind": "Photos"}, headers=H).json()
    assert len(one["kind"]) > 1 and one["total"]["n"] < r["total"]["n"]
    assert sum(x["n"] for x in one["kind"] if x["v"] == "Photos") == one["total"]["n"]


def test_suggest(client):
    r = client.get("/api/suggest", params={"q": "quarter"}, headers=H).json()
    assert set(r) == {"files", "folders", "facets", "photos"}
    assert r["files"][0]["name"] == "quarterly_report.pdf" and FILE_KEYS <= set(r["files"][0])
    r = client.get("/api/suggest", params={"q": "docu"}, headers=H).json()
    assert any(f["folder"] == "Documents" for f in r["folders"])
    assert all(set(f) == {"source", "folder", "n"} for f in r["folders"])
    r = client.get("/api/suggest", params={"q": "photo"}, headers=H).json()
    assert any(x == {"key": "kind", "v": "Photos", "n": x["n"]} for x in r["facets"])


def check_tree(node):
    assert {"name", "n", "s", "children"} <= set(node)
    if node["children"]:
        assert sum(c["n"] for c in node["children"]) == node["n"]
        assert sum(c["s"] for c in node["children"]) == node["s"]
        assert len(node["children"]) <= 40
        ns = [c["n"] for c in node["children"]]
        assert ns == sorted(ns, reverse=True)
    for c in node["children"]:
        assert c["type"] in ("source", "area", "project", "folder", "other") and "key" in c
        check_tree(c)


def test_map_tree(client):
    t = client.get("/api/map/tree", headers=H).json()
    assert t["name"] == "All" and t["n"] > 0
    check_tree(t)
    assert {c["type"] for c in t["children"]} == {"source"}
    assert {c["type"] for c in t["children"][0]["children"]} == {"area"}
    t1 = client.get("/api/map/tree", params={"depth": 1}, headers=H).json()
    assert all(c["children"] == [] for c in t1["children"])
    t = client.get("/api/map/tree", params={"depth": 4, "code": "1"}, headers=H).json()
    code = next(c for c in t["children"] if c["name"] == "Code")
    assert code["n"] >= 2


def test_map_graph(client):
    g = client.get("/api/map/graph", headers=H).json()
    core = [n for n in g["nodes"] if n["type"] not in ("kind", "year")]
    assert len(core) <= 150
    ids = {n["id"] for n in g["nodes"]}
    assert len(ids) == len(g["nodes"])
    assert all({"id", "type", "label", "n", "s", "area"} <= set(n) for n in g["nodes"])
    assert {n["type"] for n in g["nodes"]} >= {"area", "source", "kind", "year"}
    assert all(e["a"] in ids and e["b"] in ids and e["w"] > 0 for e in g["edges"])
    # file types and years hang off the areas they appear in
    kinds = [n for n in g["nodes"] if n["type"] == "kind"]
    years = [n for n in g["nodes"] if n["type"] == "year"]
    assert len(kinds) <= 12 and len(years) <= 25
    assert any(n["label"] == "2023" for n in years)  # the EXIF photo
    linked = {e["b"] for e in g["edges"] if e["a"].startswith("area:")}
    assert all(n["id"] in linked for n in kinds + years if n["area"])


def test_timeline(client):
    t = client.get("/api/timeline", headers=H).json()
    assert t and all(set(x) == {"y", "m", "area", "n"} for x in t)
    assert any(x["y"] == 2023 and x["m"] == 5 for x in t)  # the EXIF photo


def test_dups(client):
    d = client.get("/api/dups", headers=H).json()
    assert set(d) >= {"total_groups", "wasted", "groups"}
    assert d["total_groups"] >= 2 and d["wasted"] >= 300_000
    g = d["groups"][0]
    assert g["size"] == 300_000 and len(g["files"]) == 2 and FILE_KEYS <= set(g["files"][0])
    d2 = client.get("/api/dups", params={"limit": 1, "offset": 1}, headers=H).json()
    assert len(d2["groups"]) == 1 and d2["groups"][0]["files"][0]["id"] not in {f["id"] for f in g["files"]}


def test_file_info_and_text(client, world):
    i = fid(world, "IMG_20230512_101010.jpg")
    r = client.get(f"/api/file/{i}", headers=H).json()
    assert FILE_KEYS <= set(r) and {"full_path", "width", "height", "camera", "tags", "copies"} <= set(r)
    assert r["camera"] and r["width"] == 480 and len(r["copies"]) == 1
    assert Path(r["full_path"]).name == "IMG_20230512_101010.jpg"
    t = client.get(f"/api/file/{fid(world, 'notes.txt')}/text", headers=H).json()
    assert "flamingo" in t["text"]
    t = client.get(f"/api/file/{fid(world, 'feed.xml')}/text", headers=H).json()  # extracted live
    assert "text" in t
    assert client.get("/api/file/999999", headers=H).status_code == 404


def test_thumbs(client, world):
    i = fid(world, "IMG_20230512_101010.jpg")
    r = client.get(f"/thumb/{i}?t={TOKEN}")
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    cached = list((world["data_dir"] / "thumbs").rglob(f"{i}-*.jpg"))
    assert cached  # photo thumbs are cached on disk
    r = client.get(f"/thumb/{fid(world, 'quarterly_report.pdf')}?t={TOKEN}")
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    r = client.get(f"/thumb/{fid(world, 'setup_tool.exe')}?t={TOKEN}")
    assert r.status_code == 404


def test_open(client, world, monkeypatch):
    calls = []
    monkeypatch.setattr(api_mod, "_startfile", lambda p: calls.append(("open", p)))
    monkeypatch.setattr(api_mod, "_reveal", lambda p: calls.append(("reveal", p)))
    i = fid(world, "notes.txt")
    assert client.post("/api/open", json={"id": i, "how": "open"}, headers=H).json() == {"ok": True}
    assert client.post("/api/open", json={"id": i, "how": "reveal"}, headers=H).json() == {"ok": True}
    assert [c[0] for c in calls] == ["open", "reveal"] and calls[0][1].endswith("notes.txt")
    assert client.post("/api/open", json={"id": i, "how": "delete"}, headers=H).status_code == 400


def test_tags_and_area(client, world):
    i, j = fid(world, "notes.txt"), fid(world, "letter.rtf")
    r = client.post("/api/tags", json={"ids": [i, j], "add": ["Walrus", " "], "remove": []}, headers=H).json()
    assert r["ok"] and r["files"] == 2
    info = client.get(f"/api/file/{i}", headers=H).json()
    assert {"t": "Walrus", "u": True} in info["tags"]
    assert client.get("/api/files", params={"tag": "Walrus"}, headers=H).json()["total"] == 2
    client.post("/api/tags", json={"ids": [i], "remove": ["Walrus"]}, headers=H)
    assert client.get("/api/files", params={"tag": "Walrus"}, headers=H).json()["total"] == 1
    r = client.post("/api/area", json={"ids": [i], "area": "Office", "project": "Zoo"}, headers=H).json()
    assert r == {"ok": True, "files": 1}
    info = client.get(f"/api/file/{i}", headers=H).json()
    assert info["area"] == "Office" and info["project"] == "Zoo"
    assert (world["paths"]["notes"]).exists()  # never moved
    assert client.post("/api/area", json={"ids": [i], "area": ""}, headers=H).status_code == 400


def test_roots(client, world, tmp_path):
    roots = client.get("/api/roots", headers=H).json()
    assert {r["label"] for r in roots} >= {"Home", "Code"}
    new = tmp_path / "extra"
    new.mkdir()
    r = client.post("/api/roots", json={"path": str(new), "label": "Extra"}, headers=H).json()
    assert r["ok"] and r["label"] == "Extra" and r["kind"] == "folder"
    other = tmp_path / "other"
    other.mkdir()  # kinds as /api/drives reports them are accepted
    assert client.post("/api/roots", json={"path": str(other), "kind": "fixed"}, headers=H).json()["kind"] == "drive"
    assert client.post("/api/roots", json={"path": str(other), "kind": "removable"}, headers=H).json()["kind"] == "external"
    assert client.post("/api/roots", json={"path": str(tmp_path / "missing")}, headers=H).status_code == 400
    assert client.post("/api/roots", json={"path": "relative/path"}, headers=H).status_code == 400
    code = next(x for x in roots if x["label"] == "Code")
    before = client.get("/api/stats", headers=H).json()["files"]
    r = client.delete(f"/api/roots?id={code['id']}", headers=H).json()
    assert r["ok"] and r["removed"] >= 2
    assert client.get("/api/stats", headers=H).json()["files"] == before - r["removed"]
    assert world["paths"]["code_py"].exists()  # index rows only
    assert client.delete("/api/roots?id=99999", headers=H).status_code == 404


def test_settings(client):
    s = client.get("/api/settings", headers=H).json()
    for k in ("theme", "accent", "density", "timezone", "ai_enabled", "ocr_enabled", "skip_dirs", "first_run_done"):
        assert k in s
    r = client.put("/api/settings", json={"theme": "midnight", "first_run_done": True}, headers=H).json()
    assert r["theme"] == "midnight" and r["first_run_done"] is True
    assert client.get("/api/settings", headers=H).json()["theme"] == "midnight"


def test_rules(client, world):
    r = client.get("/api/rules", headers=H).json()
    assert "areas" in r and "Personal" in r["areas"]
    r["projects"] = [{"name": "Zebra", "match": "zebra"}] + list(r.get("projects", []))
    out = client.put("/api/rules", json=r, headers=H).json()
    assert any(p["name"] == "Zebra" for p in out["projects"])
    assert world["cfg"].rules_path.exists()
    bad = client.put("/api/rules", json={"personal": "("}, headers=H)
    assert bad.status_code == 400


def test_drives(client, monkeypatch):
    fake = [{"path": "Z:\\", "label": "Test (Z:)", "kind": "fixed", "free": 1, "total": 2}]
    monkeypatch.setattr(scanner, "list_drives", lambda: fake)
    assert client.get("/api/drives", headers=H).json() == fake


def test_jobs_unavailable_without_runner(client):
    assert client.get("/api/jobs", headers=H).status_code == 503


def test_jobs(world):
    from tracer_engine.jobs import JobRunner

    jobs = JobRunner(world["cfg"])
    app = create_app(world["cfg"], TOKEN, jobs=jobs)
    try:
        with TestClient(app, base_url="http://127.0.0.1") as c:
            assert c.post("/api/jobs", json={"type": "nope"}, headers=H).status_code == 400
            jid = c.post("/api/jobs", json={"type": "scan", "roots": [world["root_ids"]["home"]]},
                         headers=H).json()["job_id"]
            job = jobs.wait(jid, 60)
            assert job and job["state"] == "done"
            lst = c.get("/api/jobs", headers=H).json()
            assert any(j["id"] == jid for j in lst)
            assert {"id", "type", "state", "step", "done", "total", "started", "finished", "result"} <= set(lst[0])
            assert c.post(f"/api/jobs/{jid}/cancel", headers=H).json() == {"ok": False}  # already finished
            # reads keep working while a job writes
            jid2 = c.post("/api/jobs", json={"type": "all"}, headers=H).json()["job_id"]
            for _ in range(5):
                assert c.get("/api/files", headers=H).status_code == 200
            c.post(f"/api/jobs/{jid2}/cancel", headers=H)
            jobs.wait(jid2, 60)
        app.state.pool.close_all()
    finally:
        jobs.shutdown()
