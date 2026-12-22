"""Document text extraction, secrets never indexed, OCR of screenshots and scanned PDFs, previews."""
from __future__ import annotations

import pytest

from conftest import make_docx, make_pdf

from tracer_engine import previews, text
from tracer_engine.config import Config


def body_of(con, name):
    r = con.execute("SELECT f.id, f.text_state, f.ocr_state, w.body FROM files f JOIN fts_words w ON w.rowid=f.id "
                    "WHERE f.name=?", (name,)).fetchone()
    return r


def words(con, q):
    return {r[0] for r in con.execute("SELECT f.name FROM fts_words w JOIN files f ON f.id=w.rowid "
                                      "WHERE fts_words MATCH ?", (q,))}


def test_extract_generated_files(tmp_path):
    d = make_docx(tmp_path / "a.docx", ["Hello", "pelican world"])
    assert "pelican world" in text.extract(str(d), ".docx")
    p = make_pdf(tmp_path / "a.pdf", "Quarterly revenue zebracorn")
    assert "zebracorn" in text.extract(str(p), ".pdf")
    h = tmp_path / "a.html"
    h.write_text("<html><script>var no=1</script><p>Visible &amp; good</p></html>", encoding="utf-8")
    t = text.extract(str(h), ".html")
    assert "Visible & good" in t and "var no" not in t
    r = tmp_path / "a.rtf"
    r.write_text(r"{\rtf1\ansi\f0 Dear walrus\par}", encoding="utf-8")
    assert "Dear walrus" in text.extract(str(r), ".rtf")


def test_run_text_indexes_bodies(synthetic_world, con_of):
    con = con_of(synthetic_world)
    res = synthetic_world["text"]
    assert res.get("read", 0) >= 5
    assert body_of(con, "resume_jane_doe.docx")["text_state"] == 1
    assert "resume_jane_doe.docx" in words(con, "body:pelican")
    assert "quarterly_report.pdf" in words(con, "zebracorn")
    assert "notes.txt" in words(con, "flamingo")
    assert "saved.html" in words(con, "toucan")
    assert "letter.rtf" in words(con, "walrus")
    assert "design.pdf" in words(con, "architecture")
    # a scanned PDF has no text layer: read, but empty (OCR picks it up)
    assert body_of(con, "scanned_letter.pdf")["text_state"] == 3
    # running again does nothing
    assert text.run_text(con, synthetic_world["cfg"]) == {}


def test_secrets_never_text_indexed(synthetic_world, con_of):
    con = con_of(synthetic_world)
    for name in ("passwords.txt", "server.pem", ".env"):
        r = body_of(con, name)
        assert r["body"] == ""
    assert body_of(con, "passwords.txt")["text_state"] == 2
    assert not words(con, "hunter2")
    assert not words(con, "topsecret")
    assert previews.extract_text_live(str(synthetic_world["paths"]["passwords"])) is None
    data, mime = previews.preview(str(synthetic_world["paths"]["pem"]))
    assert mime == "image/png" and data[:4] == b"\x89PNG"  # lock card, contents not read


def test_cloud_file_not_read(synthetic_world, con_of):
    if not synthetic_world["cloud_marked"]:
        pytest.skip("offline attribute not supported here")
    con = con_of(synthetic_world)
    assert not words(con, "narwhal")
    assert previews.preview(str(synthetic_world["paths"]["cloud"])) is None
    assert previews.extract_text_live(str(synthetic_world["paths"]["cloud"])) is None


def test_offline_root_skipped(synthetic_world, con_of):
    con = con_of(synthetic_world)
    con.execute("UPDATE files SET text_state=0 WHERE name='notes.txt'")
    con.execute("UPDATE roots SET online=0")
    assert text.run_text(con, synthetic_world["cfg"]) == {}
    assert body_of(con, "notes.txt")["text_state"] == 0


def test_text_progress_and_cancel(tmp_path):
    from conftest import write

    from tracer_engine import db, scanner
    from tracer_engine.rules import load_rules

    for i in range(250):
        write(tmp_path / "r" / f"n{i}.txt", f"note {i}")
    cfg = Config(tmp_path / "d", None)
    con = db.connect(cfg.db_path)
    scanner.add_root(con, str(tmp_path / "r"))
    scanner.scan(con, cfg, load_rules(cfg))
    seen = []
    res = text.run_text(con, cfg, lambda d, t, s: seen.append((d, t, s)), lambda: len(seen) >= 2)
    assert res.get("cancelled") and res["read"] == 100
    assert seen[0] == (0, 250, "Reading documents")
    assert con.execute("SELECT count(*) FROM files WHERE text_state=1").fetchone()[0] == 100
    res = text.run_text(con, cfg)
    assert res["read"] == 150
    con.close()


def test_previews(synthetic_world):
    p = synthetic_world["paths"]
    data, mime = previews.preview(str(p["report"]))
    assert mime == "image/jpeg" and data[:2] == b"\xff\xd8"
    data, mime = previews.preview(str(p["photo"]))
    assert mime == "image/jpeg"
    data, mime = previews.preview(str(p["resume"]))
    assert mime == "image/png"
    assert "pelican" in previews.extract_text_live(str(p["resume"]))
    assert "zebracorn" in previews.extract_text_live(str(p["report"]))
    assert previews.preview(str(p["installer"])) is None
    cfg = synthetic_world["cfg"]
    tp = previews.thumb_path(cfg, 12345, 1700000000.7)
    assert tp == cfg.thumbs_dir / "12" / "12345-1700000000.jpg"


# -------------------------------------------------------------------- OCR ---
def _ocr_ok() -> bool:
    try:
        import rapidocr_onnxruntime  # noqa: F401

        return True
    except Exception:
        return False


@pytest.mark.skipif(not _ocr_ok(), reason="rapidocr_onnxruntime not installed")
def test_ocr_screenshot_and_scanned_pdf(synthetic_world, con_of):
    con = con_of(synthetic_world)
    assert text.ocr_counts(con)["total"] >= 2
    res = text.run_ocr(con, synthetic_world["cfg"])
    assert res.get("read", 0) >= 2, res
    shot = body_of(con, "Screenshot_2024-01-02-10-00-00.png")
    assert shot["ocr_state"] == 1
    assert "TRACER" in shot["body"].upper()
    scan = body_of(con, "scanned_letter.pdf")
    assert scan["ocr_state"] == 1 and "4242" in scan["body"]
    assert "Screenshot_2024-01-02-10-00-00.png" in words(con, "body:2024")
    assert "scanned_letter.pdf" in words(con, "body:4242")
    # photos that are not screenshots / documents are not OCR'd
    assert body_of(con, "DSC0001.jpg")["ocr_state"] == 0
    assert text.ocr_counts(con)["done"] == text.ocr_counts(con)["total"]
    assert text.run_ocr(con, synthetic_world["cfg"]) == {}


def test_ocr_engine_missing_is_soft(synthetic_world, con_of, monkeypatch):
    con = con_of(synthetic_world)

    def boom():
        raise ImportError("no rapidocr")

    monkeypatch.setattr(text, "_engine", boom)
    res = text.run_ocr(con, synthetic_world["cfg"])
    assert res["skipped"] >= 2 and "OCR not available" in res["error"]
    assert body_of(con, "Screenshot_2024-01-02-10-00-00.png")["ocr_state"] == 2


def test_ocr_tagged_document_photo(synthetic_world, con_of):
    """A photo the AI called a 'document photo' becomes an OCR candidate."""
    con = con_of(synthetic_world)
    fid = con.execute("SELECT id FROM files WHERE name='DSC0001.jpg'").fetchone()[0]
    before = text.ocr_counts(con)["total"]
    con.execute("INSERT INTO tags(file_id, tag, src) VALUES (?, 'document photo', 'ai')", (fid,))
    assert text.ocr_counts(con)["total"] == before + 1
