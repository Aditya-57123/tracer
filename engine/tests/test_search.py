"""Search: parser, filters, hybrid ranking, typo fallback, suggest (synthetic rows only)."""
from __future__ import annotations

import random
import time
from pathlib import Path

import pytest

from tracer_engine import db
from tracer_engine.config import Config
from tracer_engine.search import Filters, parse_query, search_files, similarity, suggest

NOW = time.time()


def add_file(con, root_id, rel, kind="Documents", area="Unsorted", project="", size=1000, date="2024-03-05",
             body="", mtime=None, dup=0, cloud=0, text_state=0):
    name = rel.split("/")[-1]
    folder = "/".join(rel.split("/")[:-1])
    ext = ("." + name.rsplit(".", 1)[1].lower()) if "." in name else ""
    cur = con.execute(
        "INSERT INTO files(root_id, rel, name, ext, kind, size, mtime, date, year, month, date_src, area, project, "
        "folder, cloud, dup, text_state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (root_id, rel, name, ext, kind, size, mtime if mtime is not None else NOW - 86400, date, int(date[:4]),
         int(date[5:7]), "modified", area, project, folder, cloud, dup, text_state))
    db.fts_put(con, cur.lastrowid, name, folder, body)
    return cur.lastrowid


def add_root(con, path, label, kind="folder", online=1):
    return con.execute("INSERT INTO roots(path, label, kind, online, added) VALUES (?,?,?,?,?)",
                       (path, label, kind, online, NOW)).lastrowid


@pytest.fixture
def small(tmp_path):
    cfg = Config(data_dir=tmp_path / "data", models_dir=tmp_path / "no-models")
    cfg.data_dir.mkdir(parents=True)
    con = db.connect(cfg.db_path)
    home = add_root(con, str(tmp_path / "home"), "Laptop")
    d = add_root(con, "D:\\", "D: drive", "drive")
    ids = {
        "radio": add_file(con, home, "Projects/RadioKit/RadioKit notes.pdf", area="Projects", project="RadioKit",
                          size=12_000_000, body="antenna calibration results", text_state=1),
        "radio_old": add_file(con, d, "Backup/radio stuff/old radio plan.docx", area="Old backups",
                              date="2019-01-02", mtime=NOW - 86400 * 2000),
        "invoice": add_file(con, home, "Office/Finance/invoice march.pdf", area="Office", project="Finance",
                            date="2023-03-01", body="total due radiology services"),
        "beach": add_file(con, home, "Pictures/Goa/beach sunset.jpg", kind="Photos", area="Personal",
                          date="2022-12-24", size=3_000_000),
        "code": add_file(con, home, "repos/radiant/main.py", kind="Code & data", area="Code repos"),
        "meeting": add_file(con, home, "Office/notes/meeting.txt", area="Office",
                            body="we discussed the exact phrase here and more"),
        "loose": add_file(con, home, "Office/notes/other.txt", area="Office", body="phrase the exact order differs"),
    }
    con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 'beach', 'ai')", (ids["beach"],))
    con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 'Sunset', 'user')", (ids["beach"],))
    yield cfg, con, ids
    con.close()


def names(con, cfg, params, sort="relevance"):
    total, items = search_files(con, cfg, Filters(params, con), sort, 0, 100)
    assert total == len(items)
    return [i["name"] for i in items]


# ------------------------------------------------------------------ parser --
def test_parse_operators_and_words():
    pq = parse_query('Type:PDF in:Projects project:RadioKit tag:beach year:2024 before:2024-6 after:2023 '
                     'size>10mb size<1gb drive:"D: drive" "exact phrase" hello foo:bar')
    assert pq.exts == [".pdf"] and pq.kinds == []
    assert pq.areas == ["Projects"] and pq.projects == ["RadioKit"] and pq.tags == ["beach"]
    assert pq.years == [2024] and pq.before == "2024-06" and pq.after == "2023"
    assert pq.size_min == 10_000_000 and pq.size_max == 1_000_000_000
    assert pq.drives == ["D: drive"]
    assert pq.phrases == ["exact phrase"]
    assert pq.words == ["hello", "foo", "bar"]


def test_parse_type_kinds_and_aliases():
    assert parse_query("type:photo").kinds == ["Photos"]
    assert parse_query("TYPE:Videos").kinds == ["Videos"]
    assert parse_query("type:jpg").exts == [".jpg", ".jpeg"]
    assert parse_query("type:").words == [] and not parse_query("type:").has_operators
    assert parse_query("year:2020..2022").years == [2020, 2021, 2022]
    assert parse_query("size:>5mb").size_min == 5_000_000
    assert parse_query("before:soon").words == ["before:soon"]
    assert parse_query("").terms == []


def test_similarity():
    assert similarity("radoikit", "radiokit") >= 0.3
    assert similarity("radoikit", "invoice") < 0.3


# ----------------------------------------------------------------- search --
def test_substring_finds_name(small):
    cfg, con, ids = small
    got = names(con, cfg, {"q": "radi"})
    assert got[0] == "RadioKit notes.pdf"
    assert "old radio plan.docx" in got
    assert "invoice march.pdf" in got  # body word 'radiology' (prefix)
    assert "main.py" not in got  # Code & data hidden by default


def test_code_shown_with_code_or_kind(small):
    cfg, con, ids = small
    assert "main.py" in names(con, cfg, {"q": "radi", "code": "1"})
    assert names(con, cfg, {"kind": "Code & data"}, "name") == ["main.py"]


def test_typo_fallback(small):
    cfg, con, ids = small
    got = names(con, cfg, {"q": "radoikit"})
    assert got and got[0] == "RadioKit notes.pdf"


def test_typo_fallback_matches_folders(small):
    cfg, con, ids = small
    got = names(con, cfg, {"q": "finanse"})  # a typo of the "Finance" folder name
    assert got == ["invoice march.pdf"]


def test_ext_filter_with_or_without_dot(small):
    cfg, con, ids = small
    assert names(con, cfg, {"ext": "pdf"}) == names(con, cfg, {"ext": ".pdf"}) != []


def test_operators_filter(small):
    cfg, con, ids = small
    assert names(con, cfg, {"q": "type:pdf in:Projects"}) == ["RadioKit notes.pdf"]
    assert names(con, cfg, {"q": "type:pdf in:projects radio"}) == ["RadioKit notes.pdf"]
    assert names(con, cfg, {"q": "tag:BEACH"}) == ["beach sunset.jpg"]
    assert names(con, cfg, {"q": "type:photo"}) == ["beach sunset.jpg"]
    assert set(names(con, cfg, {"q": "size>10mb"})) == {"RadioKit notes.pdf"}
    assert set(names(con, cfg, {"q": 'drive:"D: drive"'})) == {"old radio plan.docx"}
    assert set(names(con, cfg, {"q": "drive:d"})) == {"old radio plan.docx"}
    assert set(names(con, cfg, {"q": "before:2020"})) == {"old radio plan.docx"}
    assert set(names(con, cfg, {"q": "after:2023"})) >= {"RadioKit notes.pdf"}
    assert "invoice march.pdf" not in names(con, cfg, {"q": "after:2023"})
    assert set(names(con, cfg, {"q": "year:2022"})) == {"beach sunset.jpg"}
    assert names(con, cfg, {"q": "project:radiokit"}) == ["RadioKit notes.pdf"]


def test_phrase(small):
    cfg, con, ids = small
    assert names(con, cfg, {"q": '"exact phrase"'}) == ["meeting.txt"]
    assert set(names(con, cfg, {"q": "exact phrase"})) == {"meeting.txt", "other.txt"}


def test_modes(small):
    cfg, con, ids = small
    assert names(con, cfg, {"q": "antenna", "mode": "text"}) == ["RadioKit notes.pdf"]
    assert names(con, cfg, {"q": "antenna", "mode": "names"}) == []
    assert "invoice march.pdf" not in names(con, cfg, {"q": "radi", "mode": "names"})
    # photos without models: empty with a note, no crash
    f = Filters({"q": "dog", "mode": "photos"}, con)
    total, items = search_files(con, cfg, f, "relevance", 0, 10)
    assert total == 0 and f.note


def test_list_filters(small):
    cfg, con, ids = small
    assert set(names(con, cfg, {"area": ["Office", "Personal"]}, "date")) == {
        "invoice march.pdf", "beach sunset.jpg", "meeting.txt", "other.txt"}
    assert names(con, cfg, {"source": "D: drive"}, "date") == ["old radio plan.docx"]
    assert names(con, cfg, {"year": "2019"}, "date") == ["old radio plan.docx"]
    assert names(con, cfg, {"tag": ["Sunset", "nope"]}, "date") == ["beach sunset.jpg"]
    assert names(con, cfg, {"month": "2022-12"}, "date") == ["beach sunset.jpg"]
    assert names(con, cfg, {"from": "2023-01-01", "to": "2023-12-31"}, "date") == ["invoice march.pdf"]
    assert names(con, cfg, {"to": "2019"}, "date") == ["old radio plan.docx"]
    assert names(con, cfg, {"min_mb": "5"}, "date") == ["RadioKit notes.pdf"]
    assert set(names(con, cfg, {"max_mb": "0.01"}, "date")) == {"invoice march.pdf", "old radio plan.docx",
                                                               "meeting.txt", "other.txt"}
    assert set(names(con, cfg, {"folder": "Office", "source": "Laptop"}, "date")) == {
        "invoice march.pdf", "meeting.txt", "other.txt"}
    assert names(con, cfg, {"folder": "Office/notes"}, "name") == ["meeting.txt", "other.txt"]
    assert names(con, cfg, {"folder": "Office/n%"}, "name") == []  # LIKE is escaped
    assert names(con, cfg, {"ext": ".jpg"}, "name") == ["beach sunset.jpg"]


def test_skip_facet(small):
    cfg, con, ids = small
    f = Filters({"area": "Office", "kind": "Photos"})
    w, ps = f.build(skip="area")
    n = con.execute(f"SELECT count(*) FROM files f JOIN roots r ON r.id=f.root_id {w}", ps).fetchone()[0]
    assert n == 1


def test_sorts(small):
    cfg, con, ids = small
    assert names(con, cfg, {}, "size")[0] == "RadioKit notes.pdf"
    assert names(con, cfg, {}, "date_asc")[0] == "old radio plan.docx"
    assert names(con, cfg, {}, "name")[0] == "beach sunset.jpg"


def test_weird_input_never_crashes(small):
    cfg, con, ids = small
    for q in ['"', '""', "a", "*", "AND OR NOT", 'x"y', "((", "size>", "in:", "-", "über", "near(a b)", "%_\\"]:
        names(con, cfg, {"q": q})
        suggest(con, cfg, q)


def test_suggest_groups(small):
    cfg, con, ids = small
    s = suggest(con, cfg, "radi")
    assert set(s) == {"files", "folders", "facets", "photos"}
    assert s["files"][0]["name"] == "RadioKit notes.pdf"
    assert len(s["files"]) <= 8 and all("hsize" in f and "tags" in f for f in s["files"])
    assert {"source": "Laptop", "folder": "Projects/RadioKit", "n": 1} in s["folders"]
    assert {"key": "project", "v": "RadioKit", "n": 1} in s["facets"]
    assert s["photos"] == []
    assert suggest(con, cfg, "radoikit")["files"][0]["name"] == "RadioKit notes.pdf"
    assert {"key": "tag", "v": "beach", "n": 1} in suggest(con, cfg, "bea")["facets"]
    assert suggest(con, cfg, "") == {"files": [], "folders": [], "facets": [], "photos": []}
    assert [f["name"] for f in suggest(con, cfg, "type:photo")["files"]] == ["beach sunset.jpg"]


# ------------------------------------------------------------------- speed --
WORDS = ("alpha beta gamma delta report invoice photo trip family budget plan notes draft final scan "
         "summary meeting design logo contract letter radio market sales holiday wedding").split()


def build_big(tmp: Path, n: int = 50_000):
    """A synthetic index of n files (rows inserted directly; no files on disk)."""
    cfg = Config(data_dir=tmp / "data", models_dir=tmp / "no-models")
    cfg.data_dir.mkdir(parents=True)
    con = db.connect(cfg.db_path)
    rnd = random.Random(7)
    roots = [add_root(con, f"X:\\r{i}", f"Root {i}") for i in range(3)]
    areas = ["Personal", "Office", "Projects", "Unsorted", "Photo library", "Old backups"]
    kinds = ["Photos", "Documents", "Videos", "Archives", "Other"]
    con.execute("BEGIN")
    rows, fts1, fts2 = [], [], []
    for i in range(1, n + 1):
        folder = "/".join(rnd.choice(WORDS).title() for _ in range(rnd.randint(1, 4)))
        name = f"{rnd.choice(WORDS)}_{rnd.choice(WORDS)} {i}.{rnd.choice(['pdf', 'jpg', 'docx', 'mp4', 'txt'])}"
        y = rnd.randint(2005, 2025)
        rows.append((i, rnd.choice(roots), f"{folder}/{name}", name, "." + name.rsplit(".", 1)[1],
                     rnd.choice(kinds), rnd.randint(1000, 10_000_000), NOW - rnd.randint(0, 10**8),
                     f"{y}-{rnd.randint(1, 12):02d}-10", y, 1, "modified", rnd.choice(areas),
                     rnd.choice(["", "", "RadioKit", "Zephyr", "Tracer"]), folder))
        fts1.append((i, name, db.path_words(folder), ""))
        fts2.append((i, name, db.path_words(folder)))
    con.executemany("INSERT INTO files(id, root_id, rel, name, ext, kind, size, mtime, date, year, month, date_src, "
                    "area, project, folder) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    con.executemany("INSERT INTO fts_words(rowid, name, path, body) VALUES (?,?,?,?)", fts1)
    con.executemany("INSERT INTO fts_tri(rowid, name, path) VALUES (?,?,?)", fts2)
    con.executemany("INSERT INTO tags(file_id, tag, src) VALUES (?,?, 'ai')",
                    [(i, rnd.choice(["beach", "sunset", "dog", "food", "mountain"])) for i in range(1, 20_000, 3)])
    con.execute("COMMIT")
    return cfg, con


@pytest.fixture(scope="module")
def big(tmp_path_factory):
    cfg, con = build_big(tmp_path_factory.mktemp("big"))
    yield cfg, con
    con.close()


@pytest.mark.parametrize("q", ["ra", "radi", "report", "budget pla", "type:pdf meet", "Kav", "radoikit", "zzzz"])
def test_suggest_speed(big, q):
    cfg, con = big
    suggest(con, cfg, q)  # warm the facet value cache / page cache
    t0 = time.perf_counter()
    s = suggest(con, cfg, q)
    ms = (time.perf_counter() - t0) * 1000
    assert ms < 300, f"suggest {q!r} took {ms:.0f} ms"
    if q in ("radi", "report"):
        assert s["files"]


def test_files_search_speed(big):
    cfg, con = big
    t0 = time.perf_counter()
    total, items = search_files(con, cfg, Filters({"q": "report plan"}, con), "relevance", 0, 120)
    ms = (time.perf_counter() - t0) * 1000
    assert total > 0 and items
    assert ms < 1500, f"files search took {ms:.0f} ms"
