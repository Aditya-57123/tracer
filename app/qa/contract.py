"""API contract smoke check against a running engine (synthetic index only).

    engine\\.venv\\Scripts\\python app\\qa\\contract.py [http://127.0.0.1:8790] [token]

Calls every endpoint the UI uses and checks the response shape against docs/SPEC.md.
"""
from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8790"
TOKEN = sys.argv[2] if len(sys.argv) > 2 else "dev"
FILE_KEYS = {"id", "name", "ext", "kind", "size", "hsize", "date", "date_src", "area", "project", "folder", "source",
             "online", "cloud", "dup", "tags", "has_text", "has_thumb"}
problems: list[str] = []


def call(method: str, path: str, body=None, headers=None, raw=False):
    h = {"X-Tracer-Token": TOKEN}
    h.update(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    t = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            b = r.read()
            ms = (time.perf_counter() - t) * 1000
            return r.status, (b if raw else (json.loads(b) if b else None)), ms, dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read()[:300], (time.perf_counter() - t) * 1000, dict(e.headers)


def need(cond, msg):
    if not cond:
        problems.append(msg)
        print("  !!", msg)


def keys(obj, want, where):
    if not isinstance(obj, dict):
        need(False, f"{where}: not an object: {str(obj)[:120]}")
        return
    missing = set(want) - set(obj)
    need(not missing, f"{where}: missing {sorted(missing)}")


def q(path, **params):
    items = []
    for k, v in params.items():
        for x in (v if isinstance(v, list) else [v]):
            items.append((k, x))
    return path + ("?" + urllib.parse.urlencode(items) if items else "")


def files(label, **params):
    s, d, ms, _ = call("GET", q("/api/files", **params))
    need(s == 200, f"files {label}: status {s} {d}")
    if s != 200:
        return []
    keys(d, {"total", "items"}, f"files {label}")
    for it in d["items"][:3]:
        keys(it, FILE_KEYS, f"files {label} item")
    names = [i["name"] for i in d["items"][:6]]
    print(f"  files[{label}] total={d['total']} {ms:.0f}ms top={names}")
    return d["items"]


print("health", call("GET", "/api/health")[1])
s, st, ms, _ = call("GET", "/api/stats")
keys(st, {"files", "size", "size_bytes", "roots", "docs", "ocr", "ai", "dups", "areas"}, "stats")
print(f"stats files={st['files']} areas={[a['v'] for a in st['areas']]} ({ms:.0f}ms)")

# --- search
files("q=proj", q="proj", limit=10)
files("q=projetc (typo)", q="projetc", limit=10)
files("q=invoce (typo)", q="invoce", limit=10)
files("ops", q="type:pdf in:Projects year:2024", limit=10)
files("type:photo year:2024", q="type:photo year:2024", limit=5)
files("tag", q="tag:beach", limit=5)
files("size>1mb", q="size>1mb", limit=5)
files("drive", q='drive:"D: drive" goa', limit=5)
files("phrase", q='"radar nowcast"', limit=5)
files("text body", q="kubernetes", mode="text", limit=5)
files("names", q="resume", mode="names", limit=5)
files("photos mode", q="beach sunset", mode="photos", limit=5)
files("ocr word", q="PNR", limit=5)
files("before/after", q="after:2025 before:2025-06", limit=5)
for sort in ["relevance", "date", "date_asc", "size", "name", "recent"]:
    files(f"sort={sort}", sort=sort, limit=3)
a = files("page0", sort="name", offset=0, limit=50)
b = files("page1", sort="name", offset=50, limit=50)
need(not ({x["id"] for x in a} & {x["id"] for x in b}), "paging overlaps")
files("filters", area="Projects", kind="Documents", year=["2023", "2024"], limit=5)
files("source+folder", source="D: drive", folder="Sorted/Personal", limit=5)
files("code", code=1, kind="Code & data", limit=5)
files("dup", dup=1, limit=5)
files("month", month="2024-02", limit=5)
files("from/to", **{"from": "2024-01-01", "to": "2024-03-31"}, limit=5)
files("min_mb", min_mb=1, limit=5)
files("ext", ext=".pdf", limit=3)
files("ext no dot", ext="pdf", limit=3)

# suggest speed
for term in ["g", "go", "goa", "inv", "proj", "nimbus", "type:pdf"]:
    s, d, ms, _ = call("GET", q("/api/suggest", q=term))
    need(s == 200, f"suggest {term}: {s}")
    if s == 200:
        keys(d, {"files", "folders", "facets", "photos"}, f"suggest {term}")
        print(f"  suggest[{term}] {ms:.0f}ms files={[f['name'] for f in d['files'][:4]]} "
              f"folders={[x['folder'] for x in d['folders'][:3]]} facets={[(x['key'], x['v']) for x in d['facets'][:4]]} photos={len(d['photos'])}")
        for x in d["folders"][:1]:
            keys(x, {"source", "folder", "n"}, "suggest folder")
        for x in d["facets"][:1]:
            keys(x, {"key", "v", "n"}, "suggest facet")

s, f, ms, _ = call("GET", q("/api/facets", area="Projects"))
keys(f, {"area", "project", "kind", "source", "ext", "year", "tag", "total"}, "facets")
print(f"facets {ms:.0f}ms areas(with own filter ignored)={[x['v'] for x in f['area']][:6]} ext={[x['v'] for x in f['ext']][:5]} total={f['total']}")

s, t, ms, _ = call("GET", "/api/map/tree?depth=4")
keys(t, {"name", "n", "s", "children"}, "tree")
c = (t.get("children") or [{}])[0]
keys(c, {"name", "type", "key", "n", "s"}, "tree child")
print(f"tree {ms:.0f}ms {t.get('name')} n={t.get('n')} children={[(x['name'], x.get('type')) for x in t.get('children', [])]}")
s, g, ms, _ = call("GET", "/api/map/graph")
keys(g, {"nodes", "edges"}, "graph")
if g.get("nodes"):
    keys(g["nodes"][0], {"id", "type", "label", "n", "s", "area"}, "graph node")
if g.get("edges"):
    keys(g["edges"][0], {"a", "b", "w"}, "graph edge")
print(f"graph {ms:.0f}ms nodes={len(g.get('nodes', []))} edges={len(g.get('edges', []))} types={sorted({n['type'] for n in g.get('nodes', [])})}")
ids = {n["id"] for n in g.get("nodes", [])}
need(all(e["a"] in ids and e["b"] in ids for e in g.get("edges", [])), "graph edges reference unknown nodes")

s, tl, ms, _ = call("GET", "/api/timeline")
need(isinstance(tl, list), "timeline not a list")
if tl:
    keys(tl[0], {"y", "m", "area", "n"}, "timeline")
print(f"timeline {ms:.0f}ms points={len(tl)} years={sorted({p['y'] for p in tl})}")

s, dp, ms, _ = call("GET", "/api/dups?offset=0&limit=5")
keys(dp, {"total_groups", "wasted", "groups"}, "dups")
if dp.get("groups"):
    keys(dp["groups"][0], {"size", "files"}, "dup group")
print(f"dups {ms:.0f}ms groups={dp.get('total_groups')} wasted={dp.get('wasted')}")

s, fo, ms, _ = call("GET", q("/api/folders", source="D: drive", folder="Sorted"))
print(f"folders {s} {ms:.0f}ms {str(fo)[:200]}")

# file info/text/thumb/raw
items = files("for detail", q="type:docx resume", limit=1) + files("pdf", q="type:pdf invoice", limit=1) + \
        files("photo", kind="Photos", limit=1)
for it in items:
    s, d, ms, _ = call("GET", f"/api/file/{it['id']}")
    keys(d, FILE_KEYS | {"full_path", "width", "height", "camera", "tags", "copies"}, f"file {it['ext']}")
    s, d, ms, _ = call("GET", f"/api/file/{it['id']}/text")
    print(f"  text {it['ext']} {s} {str(d)[:100]}")
    s, d, ms, h = call("GET", f"/thumb/{it['id']}?t={TOKEN}", headers={"X-Tracer-Token": ""}, raw=True)
    print(f"  thumb {it['ext']} {s} {h.get('content-type')} {len(d) if isinstance(d, bytes) else d}")
    s, d, ms, h = call("GET", f"/file/{it['id']}?t={TOKEN}", raw=True)
    print(f"  raw {it['ext']} {s} {h.get('content-type')}")
sec = files("secret", q="dev.pem", limit=1)
if sec:
    s, d, ms, _ = call("GET", f"/api/file/{sec[0]['id']}/text")
    need(isinstance(d, dict) and d.get("locked"), f"secret text not locked: {d}")
    s, d, ms, _ = call("GET", f"/file/{sec[0]['id']}", raw=True)
    need(s == 403, f"secret raw status {s}")

# tags / area
if items:
    fid = items[-1]["id"]
    s, d, ms, _ = call("POST", "/api/tags", {"ids": [fid], "add": ["qa-tag"], "remove": []})
    print("tags add", s, d)
    s, d, ms, _ = call("GET", f"/api/file/{fid}")
    need(any(t["t"] == "qa-tag" for t in d["tags"]), "tag not added")
    call("POST", "/api/tags", {"ids": [fid], "add": [], "remove": ["qa-tag"]})
s, se, ms, _ = call("GET", "/api/settings")
keys(se, {"theme", "accent", "density", "timezone", "ai_enabled", "ocr_enabled", "skip_dirs", "first_run_done"}, "settings")
s, ru, ms, _ = call("GET", "/api/rules")
print("rules keys", list(ru)[:10] if isinstance(ru, dict) else ru)
s, jb, ms, _ = call("GET", "/api/jobs")
if jb:
    keys(jb[0], {"id", "type", "state", "step", "done", "total", "started", "finished", "result"}, "job")
s, dr, ms, _ = call("GET", "/api/drives")
print("drives", s, type(dr).__name__, len(dr) if isinstance(dr, list) else dr)

# CORS
for origin in ["http://localhost:1420", "http://localhost:1421", "http://evil.example"]:
    s, d, ms, h = call("OPTIONS", "/api/files", headers={"Origin": origin, "Access-Control-Request-Method": "GET",
                                                          "Access-Control-Request-Headers": "x-tracer-token"}, raw=True)
    print(f"CORS {origin}: {s} allow={h.get('access-control-allow-origin')}")

print("\nPROBLEMS:" if problems else "\nno shape problems", *problems, sep="\n  ")
