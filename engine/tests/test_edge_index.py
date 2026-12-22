"""Scanner / text / preview edge cases on generated files: long paths, odd names, junction loops, unreadable
folders, locked / vanishing / empty / corrupt / huge files, zip bombs, drives coming and going, nested roots,
renames, duplicates, schema migration, a damaged index and the log file. Synthetic data only."""
from __future__ import annotations

import ctypes
import io
import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
import tracemalloc
import zipfile
from pathlib import Path

import pytest

from tracer_engine import db, previews, scanner, text
from tracer_engine.config import Config, save_settings
from tracer_engine.fsutil import lp, quick_hash
from tracer_engine.rules import load_rules
from conftest import make_docx, make_pdf, make_photo, write

ENGINE = Path(__file__).resolve().parent.parent


def new_index(tmp_path: Path, *roots: tuple[Path, str]):
    cfg = Config(data_dir=tmp_path / "data", models_dir=tmp_path / "no-models")
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    save_settings(cfg, {"timezone": "UTC"})
    con = db.connect(cfg.db_path)
    ids = [scanner.add_root(con, str(p), label) for p, label in roots]
    return cfg, con, ids


def scan(con, cfg, **kw):
    return scanner.scan(con, cfg, load_rules(cfg), **kw)


def count(con, sql, *a):
    return con.execute(sql, a).fetchone()[0]


def consistent(con) -> None:
    n = count(con, "SELECT count(*) FROM files")
    assert count(con, "SELECT count(*) FROM fts_words") == n
    assert count(con, "SELECT count(*) FROM fts_tri") == n
    assert count(con, "SELECT count(*) FROM files WHERE root_id NOT IN (SELECT id FROM roots)") == 0
    assert count(con, "SELECT count(*) FROM tags WHERE file_id NOT IN (SELECT id FROM files)") == 0
    assert con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def jpeg_bytes(seed: int, size=(320, 240)) -> bytes:
    import random

    from PIL import Image

    rnd = random.Random(seed)
    im = Image.frombytes("RGB", size, rnd.randbytes(size[0] * size[1] * 3))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90)
    return buf.getvalue()


def lwrite(path: str, data: bytes) -> None:
    os.makedirs(lp(os.path.dirname(path)), exist_ok=True)
    with open(lp(path), "wb") as f:
        f.write(data)


# ------------------------------------------------------------ long paths --
def test_long_paths_everywhere(tmp_path):
    root = tmp_path / "long"
    deep = str(root)
    while len(deep) < 320:
        deep = os.path.join(deep, "a very long folder name to pass the limit")
    assert len(deep) > 300
    pdf_src = make_pdf(tmp_path / "src" / "x.pdf", "Longpath pelicanfish")
    docx_src = make_docx(tmp_path / "src" / "x.docx", ["Longpath docxword"])
    lwrite(os.path.join(deep, "photo.jpg"), jpeg_bytes(1))
    lwrite(os.path.join(deep, "notes.txt"), b"longpath walrusnote")
    lwrite(os.path.join(deep, "doc.pdf"), pdf_src.read_bytes())
    lwrite(os.path.join(deep, "cv.docx"), docx_src.read_bytes())
    lwrite(os.path.join(deep, "big.bin"), b"Z" * 200_000)
    lwrite(os.path.join(deep, "big copy.bin"), b"Z" * 200_000)
    cfg, con, _ = new_index(tmp_path, (root, "Long"))
    s = scan(con, cfg)
    assert s["new"] == 6 and s.get("duplicate_files") == 2
    r = text.run_text(con, cfg)
    assert r.get("read") == 3, r
    for word in ("pelicanfish", "docxword", "walrusnote"):
        assert count(con, "SELECT count(*) FROM fts_words WHERE fts_words MATCH ?", word) == 1, word
    photo = con.execute("SELECT * FROM files WHERE name='photo.jpg'").fetchone()
    assert photo["width"] == 320
    for name in ("photo.jpg", "doc.pdf", "cv.docx", "notes.txt"):
        assert previews.preview(os.path.join(deep, name)), name
    assert "walrusnote" in previews.extract_text_live(os.path.join(deep, "notes.txt"))
    from fastapi.testclient import TestClient

    from tracer_engine.api import create_app

    app = create_app(cfg, "t", jobs=None)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        assert c.get(f"/file/{photo['id']}?t=t").status_code == 200
        assert c.get(f"/thumb/{photo['id']}?t=t").status_code == 200
        i = count(con, "SELECT id FROM files WHERE name='doc.pdf'")
        assert "pelicanfish" in c.get(f"/api/file/{i}/text?t=t").json()["text"]
    app.state.pool.close_all()
    consistent(con)
    con.close()


def test_trailing_dot_and_space_names(tmp_path):
    root = tmp_path / "r"
    root.mkdir()
    lwrite(str(root) + "\\odd dir.\\notes. ", b"trailing dot body")
    lwrite(str(root) + "\\plain.txt", b"plain body")
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    assert count(con, "SELECT count(*) FROM files") == 2
    rel = con.execute("SELECT rel FROM files WHERE name LIKE 'notes%'").fetchone()[0]
    assert rel == "odd dir./notes. "
    assert previews.plain_text(str(root) + "\\odd dir.\\notes. ") == "trailing dot body"
    con.close()


def test_odd_names(tmp_path):
    root = tmp_path / "r"
    names = ["🎉 party.txt", "نص عربي.txt", "100% done.txt", "a_b_c.txt", "[x] (y) {z}.txt", "it's.txt",
             ".hidden.txt", "~not temp.txt", "日本語のファイル.txt", "Ünïcödé.txt", "semi;colon,comma.txt",
             "e\u0301.txt", "a" * 200 + ".txt"]
    for n in names:
        write(root / "sub dir" / n, f"body of {n}")
    write(root / ".hidden dir" / "x.txt", "hidden")
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    got = {r[0] for r in con.execute("SELECT name FROM files")}
    assert got == set(names)
    assert text.run_text(con, cfg)["read"] == len(names)
    from tracer_engine.search import Filters, search_files

    for q in ("party", "عربي", "100%", "a_b_c", "[x]", "it's", "日本語", "Unicode", "semi;colon"):
        total, items = search_files(con, cfg, Filters({"q": q}, con), "", 0, 50)
        assert total >= 1, q
    consistent(con)
    con.close()


# ------------------------------------------------------- walk robustness --
def test_junction_loop_is_not_followed(tmp_path):
    root = tmp_path / "r"
    write(root / "a" / "file.txt", "x")
    link = root / "a" / "loop"
    r = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(root)], capture_output=True)
    if r.returncode != 0 or not link.exists():
        pytest.skip("could not create a junction")
    try:
        os.symlink(root, root / "a" / "symloop", target_is_directory=True)
    except OSError:
        pass
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    t0 = time.time()
    s = scan(con, cfg)
    assert time.time() - t0 < 20 and s["new"] == 1
    con.close()
    os.rmdir(link)


def _icacls(*args) -> bool:
    return subprocess.run(["icacls", *args], capture_output=True).returncode == 0


def test_unreadable_folder_keeps_its_files(tmp_path):
    root = tmp_path / "r"
    write(root / "open" / "a.txt", "a")
    write(root / "locked" / "b.txt", "b")
    write(root / "locked" / "deeper" / "c.txt", "c")
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    assert count(con, "SELECT count(*) FROM files") == 3
    locked = root / "locked"
    if not _icacls(str(locked), "/deny", "*S-1-1-0:(OI)(CI)(RD)"):
        pytest.skip("icacls not usable")
    try:
        try:
            os.listdir(locked)
            pytest.skip("deny ACL not effective here")
        except PermissionError:
            pass
        s = scan(con, cfg)
        assert s.get("removed", 0) == 0 and s.get("unreadable_folders") == 1
        assert count(con, "SELECT count(*) FROM files") == 3  # kept, not forgotten
        consistent(con)
    finally:
        _icacls(str(locked), "/remove:d", "*S-1-1-0")
    os.remove(root / "locked" / "b.txt")
    assert scan(con, cfg)["removed"] == 1
    con.close()


def _lock(path: Path):
    """Open a file with no sharing at all (like a program holding it exclusively)."""
    k = ctypes.windll.kernel32
    k.CreateFileW.restype = ctypes.c_void_p
    h = k.CreateFileW(str(path), 0x80000000, 0, None, 3, 0, None)
    if h in (None, ctypes.c_void_p(-1).value):
        pytest.skip("could not lock the file")
    return h


def test_locked_files(tmp_path):
    root = tmp_path / "r"
    photo = make_photo(root / "IMG_20200101_101010.jpg", 3)
    doc = write(root / "notes.txt", "locked text")
    pdf = make_pdf(root / "doc.pdf", "locked pdf")
    a = write(root / "dup1.bin", b"Q" * 10_000)
    write(root / "dup2.bin", b"Q" * 10_000)
    handles = [_lock(p) for p in (photo, doc, pdf, a)]
    try:
        cfg, con, _ = new_index(tmp_path, (root, "R"))
        s = scan(con, cfg)
        assert s["new"] == 5
        assert con.execute("SELECT date FROM files WHERE name LIKE 'IMG%'").fetchone()[0] == "2020-01-01"
        r = text.run_text(con, cfg)
        assert r.get("unreadable") == 2, r
        assert previews.preview(str(photo)) is None and previews.preview(str(pdf)) is None
        assert previews.extract_text_live(str(doc)) is None
    finally:
        for h in handles:
            ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(h))
    con.close()


def test_file_vanishes_between_walk_and_read(tmp_path, monkeypatch):
    root = tmp_path / "r"
    photo = make_photo(root / "gone.jpg", 4)
    write(root / "stays.txt", "x")
    real = scanner.best_date

    def vanish(path, *a, **kw):
        if path.endswith("gone.jpg") and os.path.exists(path):
            os.remove(path)
        return real(path, *a, **kw)

    monkeypatch.setattr(scanner, "best_date", vanish)
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    s = scan(con, cfg)
    assert s["new"] == 2 and not photo.exists()
    s = scan(con, cfg)
    assert s["removed"] == 1
    consistent(con)
    con.close()


# ---------------------------------------------------------- odd contents --
def _bomb_docx(path: Path, mb: int = 300) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        with z.open("word/document.xml", "w", force_zip64=True) as f:
            f.write(b"<w:document><w:body><w:p><w:t>bombword</w:t></w:p>")
            chunk = b"A" * (1 << 20)
            for _ in range(mb):
                f.write(chunk)
        z.writestr("docProps/thumbnail.jpeg", b"\xff\xd8" + b"\x00" * (50 << 20))
    return path


def test_zip_bomb_office_file_is_capped(tmp_path):
    bomb = _bomb_docx(tmp_path / "r" / "bomb.docx")
    assert bomb.stat().st_size < 3_000_000
    tracemalloc.start()
    try:
        body = text.extract(str(bomb), ".docx")
        prev = previews.preview(str(bomb))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert "bombword" in body and len(body) <= text.TEXT_LIMIT
    assert prev is not None and prev[1] == "image/png"  # the oversized "thumbnail" is not used
    assert peak < 120_000_000, f"peak {peak / 1e6:.0f} MB"


def test_empty_corrupt_and_mislabelled_files(tmp_path):
    root = tmp_path / "r"
    names = {}
    for ext in (".jpg", ".png", ".heic", ".cr2", ".mp4", ".pdf", ".docx", ".xlsx", ".pptx", ".odt", ".zip",
                ".txt", ".html", ".rtf", ".svg", ".gif", ".tif", ".webp"):
        names["empty" + ext] = write(root / "empty" / f"empty{ext}", b"")
        names["junk" + ext] = write(root / "junk" / f"junk{ext}", os.urandom(5000))
    write(root / "wrong" / "really_text.jpg", "just some text, not a picture")
    write(root / "wrong" / "really_png.pdf", (root / "junk" / "junk.png").read_bytes())
    jpeg = jpeg_bytes(9)
    write(root / "wrong" / "photo_named.txt", jpeg)
    write(root / "wrong" / "truncated.jpg", jpeg[: len(jpeg) // 3])
    with zipfile.ZipFile(root / "wrong" / "no_body.docx", "w") as z:
        z.writestr("hello.txt", "no word/document.xml here")
    write(root / "wrong" / "encrypted-ish.pdf", b"%PDF-1.7\n1 0 obj<</Encrypt 2 0 R>>endobj\ntrailer<</Root 1 0 R>>")
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    s = scan(con, cfg)
    total = count(con, "SELECT count(*) FROM files")
    assert s["new"] == total and total >= 40
    r = text.run_text(con, cfg)
    assert sum(v for k, v in r.items() if k != "cancelled") > 0
    for p in root.rglob("*"):
        if p.is_file():
            previews.preview(str(p))  # never raises
            previews.extract_text_live(str(p))
    from tracer_engine.imaging import load_image_ex

    im, why = load_image_ex(str(root / "wrong" / "truncated.jpg"), "photo", max_side=100)
    assert im is not None or why
    consistent(con)
    con.close()


class _Counting:
    def __init__(self, f, reads):
        self._f, self._reads = f, reads

    def read(self, n=-1):
        data = self._f.read(n)
        self._reads.append(len(data))
        return data

    def __getattr__(self, k):
        return getattr(self._f, k)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self._f.close()


def test_huge_files_read_only_a_little(tmp_path, monkeypatch):
    import builtins

    root = tmp_path / "r"
    root.mkdir()
    for n in ("huge.txt", "huge copy.txt"):
        with open(root / n, "wb") as f:
            f.write(b"word " * 12_000_000)  # 60 MB
    reads: list[int] = []
    real_open = builtins.open

    def counting_open(file, mode="r", *a, **kw):
        f = real_open(file, mode, *a, **kw)
        if "r" in mode and "b" in mode and str(file).endswith(".txt"):
            return _Counting(f, reads)
        return f

    cfg, con, _ = new_index(tmp_path, (root, "R"))
    monkeypatch.setattr(builtins, "open", counting_open)
    t0 = time.time()
    try:
        s = scan(con, cfg)
        text.run_text(con, cfg)
    finally:
        monkeypatch.setattr(builtins, "open", real_open)
    assert s["duplicate_files"] == 2
    assert 0 < sum(reads) < 2_000_000, f"read {sum(reads)} bytes of 120 MB"
    assert time.time() - t0 < 15
    body = con.execute("SELECT body FROM fts_words WHERE rowid=(SELECT id FROM files WHERE name='huge.txt')").fetchone()
    assert 0 < len(body[0]) <= text.TEXT_LIMIT
    con.close()


def test_video_and_raw_without_tools(tmp_path, monkeypatch):
    from tracer_engine import imaging

    monkeypatch.setattr(imaging, "find_tool", lambda name: None)
    v = write(tmp_path / "clip.mp4", os.urandom(20_000))
    assert imaging.load_image_ex(str(v), "video") == (None, "no ffmpeg")
    assert previews.preview(str(v)) is None
    raw = write(tmp_path / "x.cr2", os.urandom(20_000))
    im, why = imaging.load_image_ex(str(raw), "raw")
    assert im is None and why


# ------------------------------------------------------------- drives --
def test_root_unplugged_mid_scan_keeps_files(tmp_path, monkeypatch):
    root = tmp_path / "usb"
    for i in range(30):
        write(root / f"d{i % 3}" / f"f{i}.txt", f"file {i}")
    cfg, con, (rid,) = new_index(tmp_path, (root, "USB"))
    scan(con, cfg)
    assert count(con, "SELECT count(*) FROM files") == 30
    real = scanner._walk

    def walk_then_unplug(*a, **kw):
        for n, item in enumerate(real(*a, **kw)):
            yield item
            if n == 3:
                os.rename(root, tmp_path / "usb-away")

    monkeypatch.setattr(scanner, "_walk", walk_then_unplug)
    s = scan(con, cfg)
    assert s.get("removed", 0) == 0
    assert count(con, "SELECT count(*) FROM files") == 30
    assert count(con, "SELECT online FROM roots WHERE id=?", rid) == 0
    monkeypatch.setattr(scanner, "_walk", real)
    os.rename(tmp_path / "usb-away", root)
    s = scan(con, cfg)
    assert s.get("removed", 0) == 0 and s["unchanged"] == 30
    assert count(con, "SELECT online FROM roots WHERE id=?", rid) == 1
    con.close()


def test_drive_letter_change_found_by_volume_serial(tmp_path, monkeypatch):
    new_letter = tmp_path / "newletter"
    write(new_letter / "Photos" / "a.txt", "a")
    cfg, con, _ = new_index(tmp_path)
    con.execute("INSERT INTO roots(path, label, volume, kind, online, added) VALUES "
                "('Q:\\Photos', 'USB', 'CAFEBABE', 'external', 1, 0)")
    monkeypatch.setattr(scanner, "_drive_letters", lambda: ["Y:\\", str(new_letter) + "\\"])
    monkeypatch.setattr(scanner, "volume_serial", lambda p: "CAFEBABE" if p.startswith(str(new_letter)) else "1")
    scanner.relocate_roots(con)
    r = con.execute("SELECT path, online FROM roots").fetchone()
    assert r["path"] == str(new_letter / "Photos") and r["online"] == 1
    con.close()


def test_unc_paths():
    assert scanner.is_unc("\\\\nas\\share\\photos") and not scanner.is_unc("\\\\?\\C:\\x")
    assert scanner._default_label("\\\\nas\\share\\") == "share on nas"
    assert scanner._default_label("\\\\nas\\share\\Photos 2020") == "Photos 2020"
    assert scanner.plain_path("\\\\?\\UNC\\nas\\share\\x") == "\\\\nas\\share\\x"
    assert scanner.plain_path("\\\\?\\C:\\Users") == "C:\\Users"
    assert lp("\\\\nas\\share\\x") == "\\\\?\\UNC\\nas\\share\\x"


# ------------------------------------------------------ nested roots --
def test_nested_root_takes_over_files_and_keeps_user_data(tmp_path):
    outer = tmp_path / "outer"
    write(outer / "top.txt", "top")
    write(outer / "inner" / "deep" / "keep.txt", "keep me")
    write(outer / "inner2" / "x.txt", "not inside 'inner'")
    cfg, con, (oid,) = new_index(tmp_path, (outer, "Outer"))
    scan(con, cfg)
    text.run_text(con, cfg)
    fid = count(con, "SELECT id FROM files WHERE name='keep.txt'")
    con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 'mine', 'user')", (fid,))
    iid = scanner.add_root(con, str(outer / "inner"), "Inner", rules=load_rules(cfg))
    r = con.execute("SELECT root_id, rel, folder FROM files WHERE id=?", (fid,)).fetchone()
    assert (r["root_id"], r["rel"], r["folder"]) == (iid, "deep/keep.txt", "deep")
    assert count(con, "SELECT root_id FROM files WHERE name='x.txt'") == oid
    s = scan(con, cfg)
    assert s.get("new", 0) == 0 and s.get("removed", 0) == 0
    assert count(con, "SELECT count(*) FROM files WHERE name='keep.txt'") == 1
    assert count(con, "SELECT count(*) FROM tags WHERE file_id=? AND tag='mine'", fid) == 1
    assert count(con, "SELECT count(*) FROM fts_words WHERE fts_words MATCH 'keep'") == 1
    # a parent of existing roots: the inner roots keep their files, nothing is indexed twice
    scanner.add_root(con, str(tmp_path), "Parent")
    scan(con, cfg)
    assert count(con, "SELECT count(*) FROM files WHERE name='keep.txt'") == 1
    assert count(con, "SELECT count(*) FROM files WHERE name='top.txt'") == 1
    consistent(con)
    con.close()


def test_remove_root_forgets_everything(tmp_path):
    root = tmp_path / "r"
    make_photo(root / "p.jpg", 5)
    write(root / "n.txt", "removable")
    cfg, con, (rid,) = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    text.run_text(con, cfg)
    ids = [r[0] for r in con.execute("SELECT id FROM files")]
    for i in ids:
        con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 't', 'user')", (i,))
        con.execute("INSERT INTO clip(file_id, vec) VALUES (?, ?)", (i, b"\x00" * 1024))
        tp = previews.thumb_path(cfg, i, 123)
        tp.parent.mkdir(parents=True, exist_ok=True)
        tp.write_bytes(b"jpg")
    assert scanner.remove_root(con, rid, cfg) == len(ids)
    for t in ("files", "fts_words", "fts_tri", "tags", "clip", "roots"):
        assert count(con, f"SELECT count(*) FROM {t}") == 0, t
    assert not list(cfg.thumbs_dir.rglob("*.jpg"))
    assert root.joinpath("n.txt").exists()
    # ids are never handed out again (thumbnails / tags of old files can't attach to new ones)
    rid2 = scanner.add_root(con, str(root), "R again")
    scan(con, cfg)
    assert count(con, "SELECT min(id) FROM files") > max(ids)
    con.close()


def test_root_removed_during_scan_leaves_no_orphans(tmp_path, monkeypatch):
    root = tmp_path / "r"
    for i in range(60):
        write(root / f"f{i}.txt", "x")
    monkeypatch.setattr(scanner, "PROGRESS_EVERY", 10)
    monkeypatch.setattr(scanner, "BATCH", 15)
    cfg, con, (rid,) = new_index(tmp_path, (root, "R"))
    other = db.connect(cfg.db_path)
    calls = []

    def progress(done, total, step):
        calls.append(done)
        if done == 20:
            scanner.remove_root(other, rid, cfg)

    s = scan(con, cfg, progress=progress)
    assert s.get("roots_removed_during_scan") == 1
    consistent(con)
    assert count(con, "SELECT count(*) FROM files") == 0
    other.close()
    con.close()


# ---------------------------------------------------- incremental scans --
def test_renamed_and_moved_files_keep_their_id_and_user_data(tmp_path):
    root = tmp_path / "r"
    a = make_photo(root / "a.jpg", 6)
    b = write(root / "docs" / "report.txt", "quarterly flamingo")
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    text.run_text(con, cfg)
    ida = count(con, "SELECT id FROM files WHERE name='a.jpg'")
    idb = count(con, "SELECT id FROM files WHERE name='report.txt'")
    con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 'favourite', 'user')", (ida,))
    con.execute("UPDATE files SET area='Personal', project='Trips', area_by='user' WHERE id=?", (idb,))
    os.rename(a, root / "renamed.jpg")
    (root / "archive").mkdir()
    os.rename(b, root / "archive" / "report.txt")
    s = scan(con, cfg)
    assert s.get("moved") == 2 and s.get("new", 0) == 0 and s.get("removed", 0) == 0, s
    r = con.execute("SELECT * FROM files WHERE id=?", (ida,)).fetchone()
    assert r["name"] == "renamed.jpg" and r["rel"] == "renamed.jpg"
    assert count(con, "SELECT count(*) FROM tags WHERE file_id=? AND tag='favourite'", ida) == 1
    r = con.execute("SELECT * FROM files WHERE id=?", (idb,)).fetchone()
    assert (r["folder"], r["area"], r["project"], r["text_state"]) == ("archive", "Personal", "Trips", 1)
    assert count(con, "SELECT count(*) FROM fts_words WHERE fts_words MATCH 'flamingo'") == 1
    assert count(con, "SELECT count(*) FROM fts_tri WHERE fts_tri MATCH '\"renamed\"'") == 1
    assert count(con, "SELECT count(*) FROM fts_tri WHERE fts_tri MATCH '\"a.jpg\"'") == 0
    consistent(con)
    con.close()


def test_mtime_only_and_size_changes(tmp_path):
    root = tmp_path / "r"
    a = write(root / "a.txt", "alpha")
    b = write(root / "b.txt", "beta")
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    text.run_text(con, cfg)
    os.utime(a, (time.time() + 100, time.time() + 100))
    b.write_text("beta but longer", encoding="utf-8")
    os.utime(b, (os.stat(b).st_mtime, os.stat(b).st_mtime))
    s = scan(con, cfg)
    assert s["changed"] == 2 and s.get("unchanged", 0) == 0
    assert count(con, "SELECT count(*) FROM files WHERE text_state=0") == 2
    text.run_text(con, cfg)
    assert count(con, "SELECT count(*) FROM fts_words WHERE fts_words MATCH 'longer'") == 1
    consistent(con)
    con.close()


def test_duplicate_groups_follow_deletions(tmp_path):
    root = tmp_path / "r"
    paths = [write(root / f"copy{i}.bin", b"D" * 50_000) for i in range(3)]
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    scan(con, cfg)
    ids = sorted(r[0] for r in con.execute("SELECT id FROM files"))
    assert {r[0] for r in con.execute("SELECT dup FROM files")} == {ids[0]}
    os.remove(paths[0])  # the copy whose id named the group
    scan(con, cfg)
    assert {r[0] for r in con.execute("SELECT dup FROM files")} == {ids[1]}
    os.remove(paths[1])
    scan(con, cfg)
    assert count(con, "SELECT dup FROM files") == 0
    con.close()


def test_cancel_mid_scan_leaves_a_consistent_index(tmp_path, monkeypatch):
    root = tmp_path / "r"
    for i in range(80):
        write(root / f"f{i}.txt", "x")
    monkeypatch.setattr(scanner, "PROGRESS_EVERY", 10)
    monkeypatch.setattr(scanner, "BATCH", 7)
    cfg, con, _ = new_index(tmp_path, (root, "R"))
    seen = []
    s = scan(con, cfg, progress=lambda d, t, st: seen.append(d), cancel=lambda: len(seen) > 3)
    assert s["cancelled"]
    consistent(con)
    assert 0 < count(con, "SELECT count(*) FROM files") < 80
    s = scan(con, cfg)
    assert count(con, "SELECT count(*) FROM files") == 80
    consistent(con)
    con.close()


# --------------------------------------------------------- index file --
EARLIEST = """
CREATE TABLE roots(id INTEGER PRIMARY KEY, path TEXT NOT NULL, label TEXT NOT NULL, volume TEXT,
  online INTEGER DEFAULT 1, last_scan REAL);
CREATE TABLE files(id INTEGER PRIMARY KEY, root_id INTEGER NOT NULL, rel TEXT NOT NULL, name TEXT NOT NULL,
  ext TEXT, kind TEXT, size INTEGER, mtime REAL, date TEXT, year INTEGER, month INTEGER, date_src TEXT,
  area TEXT, project TEXT DEFAULT '', area_by TEXT DEFAULT 'rule', folder TEXT, cloud INTEGER DEFAULT 0,
  qhash TEXT, dup INTEGER DEFAULT 0, camera TEXT, width INTEGER, height INTEGER, text_state INTEGER DEFAULT 0,
  clip_state INTEGER DEFAULT 0, seen REAL, UNIQUE(root_id, rel));
CREATE VIRTUAL TABLE fts_words USING fts5(name, path, body, tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE fts_tri USING fts5(name, path, tokenize='trigram');
CREATE TABLE tags(file_id INTEGER NOT NULL, tag TEXT NOT NULL, src TEXT NOT NULL, PRIMARY KEY(file_id, tag));
CREATE TABLE clip(file_id INTEGER PRIMARY KEY, vec BLOB NOT NULL);
"""


def test_old_schema_is_upgraded(tmp_path):
    p = tmp_path / "data" / "tracer.db"
    p.parent.mkdir()
    old = sqlite3.connect(p)
    old.executescript(EARLIEST)
    old.execute("INSERT INTO roots(id, path, label) VALUES (1, 'X:\\\\', 'Old')")
    old.execute("INSERT INTO files(id, root_id, rel, name, ext, kind, size, area) VALUES "
                "(7, 1, 'a/b.txt', 'b.txt', '.txt', 'Documents', 3, 'Unsorted')")
    old.commit()
    old.close()
    con = db.connect(p)
    cols = {r[1] for r in con.execute("PRAGMA table_info(files)")}
    assert {"ocr_state", "clip_err"} <= cols
    assert {"kind", "added"} <= {r[1] for r in con.execute("PRAGMA table_info(roots)")}
    assert con.execute("SELECT name, ocr_state FROM files WHERE id=7").fetchone()[:] == ("b.txt", 0)
    assert con.execute("SELECT kind FROM roots").fetchone()[0] == "folder"
    assert con.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0] == str(db.SCHEMA_VERSION)
    assert db.next_file_id(con) == 8
    con.close()


def test_damaged_index_is_set_aside(tmp_path):
    from fastapi.testclient import TestClient

    from tracer_engine.api import create_app

    cfg = Config(data_dir=tmp_path / "data", models_dir=None)
    cfg.data_dir.mkdir()
    cfg.db_path.write_bytes(b"this is not a sqlite file at all" * 100)
    app = create_app(cfg, "t", jobs=None)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        assert c.get("/api/stats?t=t").json()["files"] == 0
    app.state.pool.close_all()
    aside = list(cfg.data_dir.glob("tracer.db.corrupt-*"))
    assert len(aside) == 1 and aside[0].read_bytes().startswith(b"this is not")
    log = (cfg.data_dir / "logs" / "tracer-engine.log").read_text(encoding="utf-8")
    assert "moved to tracer.db.corrupt-" in log
    bad = tmp_path / "bad.db"
    bad.write_bytes(b"garbage" * 1000)
    with pytest.raises(sqlite3.DatabaseError):  # jobs (recover=False) never move an index aside
        db.connect(bad)
    assert bad.exists()


def test_server_bad_data_dir_exits_with_a_message(tmp_path):
    blocker = write(tmp_path / "file.txt", "I am a file")
    r = subprocess.run([sys.executable, "-m", "tracer_engine.server", "--port", "0", "--token", "x",
                        "--data-dir", str(blocker / "data"), "--no-stdin-watch"],
                       cwd=str(ENGINE), capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
    assert r.returncode == 1
    err = r.stderr.decode(errors="replace")
    assert "cannot use the data folder" in err and "Traceback" not in err
    assert b"TRACER_READY" not in r.stdout


# ------------------------------------------------------------- log file --
def test_log_file_has_events_but_never_contents(synthetic_world, monkeypatch):
    from tracer_engine import logs
    from tracer_engine.jobs import JobRunner

    w = synthetic_world
    cfg = w["cfg"]
    logs.setup(cfg.data_dir)
    jobs = JobRunner(cfg)
    try:
        jid = jobs.submit("text")
        assert jobs.wait(jid, 60)["state"] == "done"

        def boom(*a, **kw):
            raise RuntimeError("synthetic failure")

        monkeypatch.setattr(scanner, "scan", boom)
        jid2 = jobs.submit("scan")
        assert jobs.wait(jid2, 60)["state"] == "failed"
    finally:
        jobs.shutdown()
    logs.flush()
    path = cfg.data_dir / "logs" / "tracer-engine.log"
    body = path.read_text(encoding="utf-8")
    assert f"job {jid} (text) started" in body and f"job {jid2} (scan) failed" in body
    assert "synthetic failure" in body
    for secret in ("hunter2", "topsecret", "PRIVATE KEY", "zebracorn", "flamingo"):
        assert secret not in body


# ---------------------------------------------------------- CLIP loading --
def test_clip_model_loaded_once(monkeypatch, tmp_path):
    from tracer_engine import ai

    made = []

    class FakeClip:
        def __init__(self, models_dir):
            time.sleep(0.2)
            made.append(1)

    monkeypatch.setattr(ai, "Clip", FakeClip)
    monkeypatch.setattr(ai, "clip_cache", lambda d: tmp_path)
    monkeypatch.setattr(ai, "_SHARED", {})
    out = []
    ts = [threading.Thread(target=lambda: out.append(ai.get_clip(tmp_path))) for _ in range(8)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert len(made) == 1 and len({id(x) for x in out}) == 1
