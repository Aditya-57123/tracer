"""Scanner: classification, incremental rescan, duplicates, cloud files, secrets, roots."""
from __future__ import annotations

import os
import time
from pathlib import Path

from conftest import make_pdf, write

from tracer_engine import db, scanner
from tracer_engine.config import Config
from tracer_engine.rules import load_rules


def row(con, name):
    return con.execute("SELECT * FROM files WHERE name=?", (name,)).fetchone()


def test_scan_counts_and_skips(synthetic_world, con_of):
    con = con_of(synthetic_world)
    names = {r["name"] for r in con.execute("SELECT name FROM files")}
    assert "resume_jane_doe.docx" in names
    assert "quarterly_report.pdf" in names
    # skipped folders / files
    assert "index.js" not in names          # node_modules
    assert "config" not in names            # .git
    assert "desktop.ini" not in names
    # code root: only non-code kinds, and no small images
    assert "main.py" not in names
    assert "design.pdf" in names
    assert "icon.png" not in names
    assert "hero.png" in names
    assert "readme.pdf" not in names        # node_modules inside code root
    s = synthetic_world["scan"]
    assert s["new"] == con.execute("SELECT count(*) FROM files").fetchone()[0]
    assert s.get("changed", 0) == 0
    roots = con.execute("SELECT * FROM roots ORDER BY id").fetchall()
    assert all(r["last_scan"] for r in roots)
    assert [r["kind"] for r in roots] == ["folder", "code"]


def test_classification(synthetic_world, con_of):
    con = con_of(synthetic_world)
    assert (row(con, "resume_jane_doe.docx")["area"], row(con, "resume_jane_doe.docx")["project"]) == \
        ("Office", "Hiring & resumes")
    assert row(con, "server.pem")["area"] == "Keys & secrets"
    assert row(con, "server.pem")["kind"] == "Keys & certificates"
    assert row(con, ".env")["area"] == "Keys & secrets"
    assert row(con, "passwords.txt")["area"] == "Keys & secrets"
    assert (row(con, "plan.docx")["area"], row(con, "plan.docx")["project"]) == ("Office", "Teams files")
    assert row(con, "clip.mp4")["area"] == "Telegram"
    assert (row(con, "spec.txt")["area"], row(con, "spec.txt")["project"]) == ("Projects", "Alpha")
    assert row(con, "setup_tool.exe")["area"] == "Software & installers"
    assert (row(con, "design.pdf")["area"], row(con, "design.pdf")["project"]) == ("Code repos", "repo1")
    assert row(con, "hero.png")["kind"] == "Photos"
    assert row(con, "notes.txt")["area"] == "Unsorted"
    assert row(con, "notes.txt")["area_by"] == "rule"
    assert row(con, "notes.txt")["folder"] == "Documents"


def test_dates(synthetic_world, con_of):
    con = con_of(synthetic_world)
    p = row(con, "DSC0001.jpg")
    assert (p["date"], p["date_src"], p["year"], p["month"]) == ("2021-08-01", "exif", 2021, 8)
    assert p["camera"] == "Canon EOS Test"
    assert (p["width"], p["height"]) == (480, 360)
    s = row(con, "Screenshot_2024-01-02-10-00-00.png")
    assert (s["date"], s["date_src"]) == ("2024-01-02", "filename")
    n = row(con, "notes.txt")
    assert n["date_src"] == "modified"
    assert n["date"] == time.strftime("%Y-%m-%d", time.gmtime(n["mtime"]))


def test_fts_tables_filled(synthetic_world, con_of):
    con = con_of(synthetic_world)
    nfiles = con.execute("SELECT count(*) FROM files").fetchone()[0]
    assert con.execute("SELECT count(*) FROM fts_words").fetchone()[0] == nfiles
    assert con.execute("SELECT count(*) FROM fts_tri").fetchone()[0] == nfiles
    fid = row(con, "quarterly_report.pdf")["id"]
    hit = con.execute("SELECT rowid FROM fts_tri WHERE fts_tri MATCH ?", ('"terly_rep"',)).fetchall()
    assert [h[0] for h in hit] == [fid]
    hit = con.execute("SELECT rowid FROM fts_words WHERE fts_words MATCH ?", ("name:quarterly",)).fetchall()
    assert fid in [h[0] for h in hit]
    hit = con.execute("SELECT rowid FROM fts_words WHERE fts_words MATCH ?", ("path:Hiring",)).fetchall()
    assert row(con, "resume_jane_doe.docx")["id"] in [h[0] for h in hit]


def test_duplicates(synthetic_world, con_of):
    con = con_of(synthetic_world)
    a, b = row(con, "big.bin"), row(con, "big (1).bin")
    assert a["dup"] and a["dup"] == b["dup"] == min(a["id"], b["id"])
    photos = con.execute("SELECT dup FROM files WHERE name='IMG_20230512_101010.jpg'").fetchall()
    assert len(photos) == 2 and photos[0]["dup"] and photos[0]["dup"] == photos[1]["dup"]
    assert row(con, "notes.txt")["dup"] == 0
    assert synthetic_world["scan"]["duplicate_files"] == 4


def test_cloud_placeholder_listed_but_not_opened(synthetic_world, con_of):
    con = con_of(synthetic_world)
    r = row(con, "cloud_only.pdf")
    assert r is not None
    if synthetic_world["cloud_marked"]:
        assert r["cloud"] == 1
        assert r["text_state"] == 0  # never read
        assert r["qhash"] is None
        body = con.execute("SELECT body FROM fts_words WHERE rowid=?", (r["id"],)).fetchone()[0]
        assert "narwhal" not in body


def test_incremental_rescan(synthetic_world, con_of):
    w = synthetic_world
    con = con_of(w)
    cfg, rules = w["cfg"], load_rules(w["cfg"])
    notes_id = row(con, "notes.txt")["id"]
    report_id = row(con, "quarterly_report.pdf")["id"]
    # user choices must survive a rescan of a changed file
    con.execute("UPDATE files SET area='Personal', project='Diary', area_by='user' WHERE id=?", (notes_id,))
    con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 'mine', 'user')", (notes_id,))
    s = scanner.scan(con, cfg, rules)
    assert s.get("new", 0) == 0 and s.get("changed", 0) == 0 and s.get("removed", 0) == 0
    assert s["unchanged"] == con.execute("SELECT count(*) FROM files").fetchone()[0]
    # change one, add one, delete one
    p = w["paths"]["notes"]
    p.write_text("Remember the flamingo meeting on Wednesday, longer now", encoding="utf-8")
    os.utime(p, (time.time() + 5, time.time() + 5))
    write(w["home"] / "Documents" / "new_file.txt", "brand new")
    os.remove(w["paths"]["report"])
    s = scanner.scan(con, cfg, rules)
    assert (s["new"], s["changed"], s["removed"]) == (1, 1, 1)
    n = con.execute("SELECT * FROM files WHERE id=?", (notes_id,)).fetchone()
    assert (n["area"], n["project"], n["area_by"]) == ("Personal", "Diary", "user")
    assert n["text_state"] == 0  # will be read again
    assert con.execute("SELECT tag FROM tags WHERE file_id=?", (notes_id,)).fetchone()[0] == "mine"
    # the removed file is gone from every table
    for sql in ("SELECT count(*) FROM files WHERE id=?", "SELECT count(*) FROM fts_words WHERE rowid=?",
                "SELECT count(*) FROM fts_tri WHERE rowid=?", "SELECT count(*) FROM tags WHERE file_id=?"):
        assert con.execute(sql, (report_id,)).fetchone()[0] == 0
    nfiles = con.execute("SELECT count(*) FROM files").fetchone()[0]
    assert con.execute("SELECT count(*) FROM fts_tri").fetchone()[0] == nfiles
    assert con.execute("SELECT count(*) FROM fts_words").fetchone()[0] == nfiles


def test_rescan_only_some_roots_and_offline(synthetic_world, con_of, tmp_path):
    w = synthetic_world
    con = con_of(w)
    cfg, rules = w["cfg"], load_rules(w["cfg"])
    before = con.execute("SELECT count(*) FROM files").fetchone()[0]
    gone_dir = tmp_path / "usb"
    write(gone_dir / "a.txt", "usb file")
    rid = scanner.add_root(con, str(gone_dir), "USB", "folder")
    scanner.scan(con, cfg, rules, roots=[rid])
    assert con.execute("SELECT count(*) FROM files WHERE root_id=?", (rid,)).fetchone()[0] == 1
    # the disk goes away: its files are kept (offline), not deleted
    os.rename(gone_dir, tmp_path / "usb-unplugged")
    s = scanner.scan(con, cfg, rules)
    assert s["offline_roots"] == 1
    assert con.execute("SELECT online FROM roots WHERE id=?", (rid,)).fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM files WHERE root_id=?", (rid,)).fetchone()[0] == 1
    assert con.execute("SELECT count(*) FROM files").fetchone()[0] == before + 1
    os.rename(tmp_path / "usb-unplugged", gone_dir)
    scanner.relocate_roots(con)
    assert con.execute("SELECT online FROM roots WHERE id=?", (rid,)).fetchone()[0] == 1


def test_remove_root(synthetic_world, con_of):
    w = synthetic_world
    con = con_of(w)
    rid = w["root_ids"]["code"]
    ids = [r[0] for r in con.execute("SELECT id FROM files WHERE root_id=?", (rid,))]
    assert ids
    n = scanner.remove_root(con, rid)
    assert n == len(ids)
    assert con.execute("SELECT count(*) FROM roots WHERE id=?", (rid,)).fetchone()[0] == 0
    q = ",".join("?" * len(ids))
    assert con.execute(f"SELECT count(*) FROM fts_words WHERE rowid IN ({q})", ids).fetchone()[0] == 0
    assert con.execute(f"SELECT count(*) FROM fts_tri WHERE rowid IN ({q})", ids).fetchone()[0] == 0
    assert w["paths"]["code_pdf"].exists()  # files on disk are never touched


def test_nested_root_not_indexed_twice(tmp_path):
    outer = tmp_path / "outer"
    write(outer / "a.txt", "a")
    write(outer / "inner" / "b.txt", "b")
    cfg = Config(tmp_path / "data", None)
    con = db.connect(cfg.db_path)
    scanner.add_root(con, str(outer), "Outer")
    scanner.add_root(con, str(outer / "inner"), "Inner")
    scanner.scan(con, cfg, load_rules(cfg))
    assert con.execute("SELECT count(*) FROM files WHERE name='b.txt'").fetchone()[0] == 1
    con.close()


def test_scan_cancel(synthetic_world, con_of, monkeypatch):
    w = synthetic_world
    con = con_of(w)
    monkeypatch.setattr(scanner, "PROGRESS_EVERY", 10)
    for i in range(45):
        write(w["home"] / "many" / f"f{i:04d}.txt", f"file {i}")
    calls = []
    s = scanner.scan(con, w["cfg"], load_rules(w["cfg"]), progress=lambda d, t, st: calls.append((d, t, st)),
                     cancel=lambda: len(calls) > 2)
    assert s["cancelled"] is True
    assert calls and calls[0][1] is None and calls[0][2].startswith("Scanning")
    # nothing was deleted because of the unfinished walk
    assert con.execute("SELECT count(*) FROM files WHERE name='quarterly_report.pdf'").fetchone()[0] == 1


def test_reclassify_keeps_user_choice(synthetic_world, con_of):
    w = synthetic_world
    con = con_of(w)
    fid = row(con, "notes.txt")["id"]
    con.execute("UPDATE files SET area='Office', area_by='user' WHERE id=?", (fid,))
    con.execute("UPDATE files SET area='Unsorted' WHERE name='spec.txt'")
    n = scanner.reclassify(con, load_rules(w["cfg"]))
    assert n >= 1
    assert row(con, "spec.txt")["area"] == "Projects"
    assert row(con, "notes.txt")["area"] == "Office"


def test_add_root_twice_and_kinds(tmp_path):
    cfg = Config(tmp_path / "data", None)
    con = db.connect(cfg.db_path)
    (tmp_path / "x").mkdir()
    a = scanner.add_root(con, str(tmp_path / "x"))
    b = scanner.add_root(con, str(tmp_path / "x"), "Renamed")
    assert a == b
    assert con.execute("SELECT label FROM roots WHERE id=?", (a,)).fetchone()[0] == "Renamed"
    try:
        scanner.add_root(con, str(tmp_path / "x"), kind="bogus")
        raise AssertionError("bad kind accepted")
    except ValueError:
        pass
    con.close()


def test_drives_and_default_roots():
    drives = scanner.list_drives()
    assert isinstance(drives, list)
    for d in drives:  # shape only: values are not printed or inspected
        assert set(d) == {"path", "label", "kind", "free", "total"}
        assert d["kind"] in ("fixed", "removable")
    roots = scanner.default_roots()
    assert roots and roots[0][2] == "folder"
    assert all(k in ("folder", "drive", "external") for _, _, k in roots)


def test_cloud_file_made_local_is_rescanned(synthetic_world, con_of):
    from conftest import clear_offline

    w = synthetic_world
    if not w["cloud_marked"]:
        return
    con = con_of(w)
    clear_offline(w["paths"]["cloud"])
    s = scanner.scan(con, w["cfg"], load_rules(w["cfg"]))
    assert s["changed"] == 1
    r = row(con, "cloud_only.pdf")
    assert r["cloud"] == 0 and r["text_state"] == 0
