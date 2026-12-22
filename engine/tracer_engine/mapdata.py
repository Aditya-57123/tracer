"""Map data: the Drive > Area > Project > Folder hierarchy (sunburst / treemap) and the graph."""
from __future__ import annotations

from collections import defaultdict

from .search import FROM

MAX_CHILDREN = 40
OTHER = "Other"


def _node(name, typ, key, n=0, s=0, flt=None) -> dict:
    return {"name": name, "type": typ, "key": key, "n": n, "s": s, "children": [], "filter": flt or {}}


def _cap(children: list[dict], parent_filter: dict) -> list[dict]:
    children.sort(key=lambda c: (-c["n"], -c["s"], str(c["name"])))
    if len(children) <= MAX_CHILDREN:
        return children
    keep, rest = children[:MAX_CHILDREN - 1], children[MAX_CHILDREN - 1:]
    other = _node(f"{OTHER} ({len(rest)})", "other", None, sum(c["n"] for c in rest), sum(c["s"] for c in rest),
                  dict(parent_filter))
    return keep + [other]


def _common(folders: list[list[str]]) -> list[str]:
    if not folders:
        return []
    first = folders[0]
    i = 0
    while i < len(first) and all(len(f) > i and f[i] == first[i] for f in folders):
        i += 1
    return first[:i]


def _folder_children(rows: list[tuple[list[str], int, int]], base: list[str], depth: int, flt: dict) -> list[dict]:
    """Group rows (folder segments, n, s) by their next segment(s) below `base`."""
    if depth <= 0:
        return []
    groups: dict[str, list] = defaultdict(list)
    here_n = here_s = 0
    for segs, n, s in rows:
        if len(segs) <= len(base):
            here_n += n
            here_s += s
        else:
            groups[segs[len(base)]].append((segs, n, s))
    if not groups:
        return []
    out = []
    for seg, grp in groups.items():
        path = _common([g[0] for g in grp])  # compress single-child chains: a/b/c
        path = path if len(path) > len(base) else base + [seg]
        key = "/".join(path)
        name = "/".join(path[len(base):])
        node = _node(name, "folder", key, sum(g[1] for g in grp), sum(g[2] for g in grp), {**flt, "folder": key})
        node["children"] = _folder_children(grp, path, depth - 1, node["filter"])
        out.append(node)
    if here_n:
        key = "/".join(base)
        out.append(_node("(files here)", "folder", key, here_n, here_s, {**flt, "folder": key} if key else dict(flt)))
    return _cap(out, flt)


def _has_index(con, name: str) -> bool:
    return con.execute("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?", (name,)).fetchone() is not None


def tree(con, filters, depth: int = 4) -> dict:
    """{name:"All", n, s, children:[{name, type, key, n, s, children, filter}]} (s in bytes).

    Levels: source (drive / root label) > area > project > folders. Folders are the next path segments
    below the project's common folder (or below the common folder of files without a project).
    """
    depth = max(1, min(int(depth), 8))
    where, ps = filters.build() if hasattr(filters, "build") else (filters.where, filters.ps)
    # Without search text, reading the whole covering index beats looking rows up one by one through a
    # narrower index (e.g. kind=Photos): about 90 ms instead of 500 ms on 200k files.
    frm = FROM.replace("files f", "files f INDEXED BY fx_tree", 1) \
        if "f.id IN" not in where and _has_index(con, "fx_tree") else FROM
    rows = con.execute(f"SELECT r.label AS src, coalesce(f.area, '') AS a, coalesce(f.project, '') AS p, "
                       f"coalesce(f.folder, '') AS fo, count(*) AS n, coalesce(sum(f.size), 0) AS s {frm} {where} "
                       f"GROUP BY f.root_id, f.area, f.project, f.folder", ps).fetchall()
    data: dict = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    for r in rows:
        data[r["src"]][r["a"]][r["p"]].append(([x for x in r["fo"].split("/") if x], r["n"], r["s"]))
    root = _node("All", "root", None)
    for src, areas in data.items():
        sflt = {"source": src}
        sn = _node(src, "source", src, flt=sflt)
        for area, projects in areas.items():
            aflt = {**sflt, "area": area}
            an = _node(area or "(none)", "area", area, flt=aflt)
            for proj, frows in projects.items():
                n, s = sum(x[1] for x in frows), sum(x[2] for x in frows)
                an["n"] += n
                an["s"] += s
                if depth < 3:
                    continue
                if proj:
                    pflt = {**aflt, "project": proj}
                    pn = _node(proj, "project", proj, n, s, pflt)
                    pn["children"] = _folder_children(frows, _common([x[0] for x in frows]), depth - 3, pflt)
                    an["children"].append(pn)
                else:
                    base = _common([x[0] for x in frows])
                    kids = _folder_children(frows, base, depth - 2, aflt)
                    if kids:
                        an["children"].extend(kids)
            an["children"] = _cap(an["children"], aflt)
            sn["n"] += an["n"]
            sn["s"] += an["s"]
            if depth >= 2:
                sn["children"].append(an)
        sn["children"] = _cap(sn["children"], sflt)
        root["n"] += sn["n"]
        root["s"] += sn["s"]
        root["children"].append(sn)
    root["children"] = _cap(root["children"], {})
    return root


def graph(con, filters, max_projects: int = 60, max_tags: int = 25, max_nodes: int = 150,
          max_kinds: int = 12, max_years: int = 25) -> dict:
    """{nodes:[{id,type,label,n,s,area}], edges:[{a,b,w}]}: areas, projects, sources (drives), top tags
    (at most `max_nodes` together), plus file types (`kind`) and years linked to their areas."""
    where, ps = filters.build() if hasattr(filters, "build") else (filters.where, filters.ps)
    glue = " AND " if where else " WHERE "
    nodes: dict[str, dict] = {}
    edges: list[dict] = []

    def node(nid, typ, label, n=0, s=0, area=None):
        if nid not in nodes:
            nodes[nid] = {"id": nid, "type": typ, "label": label, "n": 0, "s": 0, "area": area}
        nodes[nid]["n"] += n
        nodes[nid]["s"] += s
        return nodes[nid]

    for r in con.execute(f"SELECT f.area AS a, count(*) AS n, coalesce(sum(f.size), 0) AS s {FROM} {where}"
                         f"{glue}f.area IS NOT NULL AND f.area != '' GROUP BY f.area ORDER BY n DESC LIMIT 40", ps):
        node(f"area:{r['a']}", "area", r["a"], r["n"], r["s"], r["a"])

    # projects (merged by name across areas; coloured by their biggest area)
    proj: dict[str, dict] = {}
    for r in con.execute(f"SELECT f.area AS a, f.project AS p, count(*) AS n, coalesce(sum(f.size), 0) AS s "
                         f"{FROM} {where}{glue}f.project IS NOT NULL AND f.project != '' "
                         f"GROUP BY f.area, f.project", ps):
        d = proj.setdefault(r["p"], {"n": 0, "s": 0, "areas": defaultdict(int)})
        d["n"] += r["n"]
        d["s"] += r["s"]
        d["areas"][r["a"]] += r["n"]
    for p, d in sorted(proj.items(), key=lambda kv: -kv[1]["n"])[:max_projects]:
        main = max(d["areas"], key=d["areas"].get)
        node(f"project:{p}", "project", p, d["n"], d["s"], main)
        for a, w in d["areas"].items():
            if f"area:{a}" in nodes:
                edges.append({"a": f"area:{a}", "b": f"project:{p}", "w": w})

    # sources (drives / root folders)
    src: dict[str, dict] = {}
    labels = {r[0]: r[1] for r in con.execute("SELECT id, label FROM roots")}
    for r in con.execute(f"SELECT f.root_id AS rid, f.area AS a, count(*) AS n, coalesce(sum(f.size), 0) AS s "
                         f"{FROM} {where} GROUP BY f.root_id, f.area", ps):
        if r["rid"] not in labels:
            continue
        d = src.setdefault(labels[r["rid"]], {"n": 0, "s": 0, "areas": defaultdict(int)})
        d["n"] += r["n"]
        d["s"] += r["s"]
        d["areas"][r["a"]] += r["n"]
    room = max(0, max_nodes - len(nodes) - max_tags)
    for l, d in sorted(src.items(), key=lambda kv: -kv[1]["n"])[:max(room, 1)]:
        main = max(d["areas"], key=d["areas"].get)
        node(f"source:{l}", "source", l, d["n"], d["s"], main)
        for a, w in d["areas"].items():
            if f"area:{a}" in nodes:
                edges.append({"a": f"source:{l}", "b": f"area:{a}", "w": w})

    # top tags, linked to areas and to the shown projects
    room = max(0, min(max_tags, max_nodes - len(nodes)))
    tags: list[dict] = []
    if room:  # one pass over the tags: per tag, area and project (tag totals are summed here)
        per: dict[str, dict] = {}
        for r in con.execute(f"SELECT t.tag AS g, f.area AS a, f.project AS p, count(*) AS n, "
                             f"coalesce(sum(f.size), 0) AS s FROM tags t JOIN files f ON f.id = t.file_id "
                             f"JOIN roots r ON r.id = f.root_id {where} GROUP BY t.tag, f.area, f.project", ps):
            d = per.setdefault(r["g"], {"g": r["g"], "n": 0, "s": 0, "rows": []})
            d["n"] += r["n"]
            d["s"] += r["s"]
            d["rows"].append((r["a"], r["p"], r["n"]))
        tags = sorted(per.values(), key=lambda d: (-d["n"], d["g"]))[:room]
    if tags:
        by_area: dict[str, dict[str, int]] = defaultdict(dict)
        for t in tags:
            for a, p, n in t["rows"]:
                by_area[t["g"]][a] = by_area[t["g"]].get(a, 0) + n
                if p and f"project:{p}" in nodes and n >= 2:
                    edges.append({"a": f"project:{p}", "b": f"tag:{t['g']}", "w": n})
        for t in tags:
            areas = by_area.get(t["g"], {})
            node(f"tag:{t['g']}", "tag", t["g"], t["n"], t["s"], max(areas, key=areas.get) if areas else None)
            for a, w in areas.items():
                if f"area:{a}" in nodes:
                    edges.append({"a": f"area:{a}", "b": f"tag:{t['g']}", "w": w})
    # file types and years, each linked to the areas they appear in (the app shows them on request)
    capped = list(nodes.values())[:max_nodes]
    nodes = {n["id"]: n for n in capped}
    for typ, col, limit in (("kind", "f.kind", max_kinds), ("year", "f.year", max_years)):
        per: dict[str, dict] = {}
        for r in con.execute(f"SELECT {col} AS v, f.area AS a, count(*) AS n, coalesce(sum(f.size), 0) AS s "
                             f"{FROM} {where}{glue}{col} IS NOT NULL AND {col} != '' GROUP BY {col}, f.area", ps):
            d = per.setdefault(str(r["v"]), {"n": 0, "s": 0, "areas": defaultdict(int)})
            d["n"] += r["n"]
            d["s"] += r["s"]
            d["areas"][r["a"]] += r["n"]
        if typ == "year":  # the most recent years, oldest first
            chosen = sorted(per.items(), key=lambda kv: kv[0], reverse=True)[:limit]
        else:
            chosen = sorted(per.items(), key=lambda kv: -kv[1]["n"])[:limit]
        for v, d in chosen:
            main = max(d["areas"], key=d["areas"].get) if d["areas"] else None
            node(f"{typ}:{v}", typ, v, d["n"], d["s"], main)
            for a, w in d["areas"].items():
                if f"area:{a}" in nodes:
                    edges.append({"a": f"area:{a}", "b": f"{typ}:{v}", "w": w})
    # merge duplicate edges
    merged: dict[tuple[str, str], int] = defaultdict(int)
    for e in edges:
        if e["a"] in nodes and e["b"] in nodes:
            merged[(e["a"], e["b"])] += e["w"]
    return {"nodes": list(nodes.values()),
            "edges": [{"a": a, "b": b, "w": w} for (a, b), w in merged.items()]}
