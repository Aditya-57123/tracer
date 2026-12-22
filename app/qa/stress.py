"""Concurrent thumbnail/text requests (what a fast-scrolling grid does). Engine must survive."""
import json, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
B = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8790"
H = {"X-Tracer-Token": "dev"}
def get(p):
    try:
        with urllib.request.urlopen(urllib.request.Request(B + p, headers=H), timeout=120) as r:
            return r.status, len(r.read())
    except urllib.error.HTTPError as e:
        return e.code, 0
    except Exception as e:
        return str(e)[:60], 0
ids = [f["id"] for f in json.load(urllib.request.urlopen(urllib.request.Request(B + "/api/files?kind=Documents&limit=400", headers=H)))["items"]]
paths = [f"/thumb/{i}" for i in ids] + [f"/api/file/{i}/text" for i in ids]
with ThreadPoolExecutor(32) as ex:
    res = list(ex.map(get, paths))
from collections import Counter
print(len(paths), Counter(r[0] for r in res))
print("health", get("/api/health"))
