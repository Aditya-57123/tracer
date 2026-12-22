"""Document text for full-text search, and OCR of screenshots / scanned pages.

text_state / ocr_state values:
   0  not done yet       1  text found        3  read, but no text in it
   2  skipped (secret, too big, OCR engine missing)          -1  could not be read
Secrets, cloud-only placeholders and files on offline roots are never opened.
"""
from __future__ import annotations

import os
import re
import sqlite3
import time
from collections import defaultdict
from typing import Callable

from .fsutil import is_cloud, lp
from .media import kind_of
from .previews import HTMLX, OFFICE, html_text, office_text, plain_text, rtf_text
from .rules import is_secret

Progress = Callable[[int, "int | None", str], None] | None
Cancel = Callable[[], bool] | None

TEXT_EXT = {".pdf", ".docx", ".docm", ".pptx", ".pptm", ".xlsx", ".xlsm", ".odt", ".odp", ".ods", ".txt", ".md",
            ".csv", ".tsv", ".rtf", ".html", ".htm", ".mhtml", ".mht", ".eml", ".log", ".json", ".xml", ".yaml",
            ".yml"}
TEXT_LIMIT = 40_000          # characters of text kept per document
TEXT_MAX_SIZE = 80_000_000   # bigger documents are searched by name only
PDF_PAGES = 40
OCR_PDF_PAGES = 3
OCR_IMAGE_EXT = {".png", ".jpg", ".jpeg", ".jpe", ".jfif", ".webp", ".bmp", ".tif", ".tiff", ".gif", ".heic",
                 ".heif"}
OCR_MAX_SIDE = 1800
OCR_MAX_SIZE = 40_000_000
SCREENSHOT_WORDS = re.compile(r"screen\s*shot|screenshot|screen\s*capture|snip|capture", re.I)
OCR_TAGS = ("screenshot", "document photo")


def _noop(*a):  # pragma: no cover
    pass


# ---------------------------------------------------------------- extract ---
def pdf_text(path: str, limit: int = TEXT_LIMIT) -> str:
    import pypdfium2 as pdfium

    from .fsutil import PDFIUM_LOCK

    out, total = [], 0
    with PDFIUM_LOCK:  # PDFium is not thread-safe
        pdf = pdfium.PdfDocument(lp(path))
        try:
            for i in range(min(len(pdf), PDF_PAGES)):
                page = pdf[i]
                try:
                    tp = page.get_textpage()
                    try:
                        t = tp.get_text_range()
                    finally:
                        tp.close()
                finally:
                    page.close()
                out.append(t)
                total += len(t)
                if total > limit:
                    break
        finally:
            pdf.close()
    return "\n".join(out)[:limit]


def extract(path: str, ext: str) -> str:
    """Plain text of a document (raises on unreadable files). Callers must check secrets/cloud first."""
    ext = ext.lower()
    if ext == ".pdf":
        return pdf_text(path)
    if ext in OFFICE:
        return office_text(path, ext, TEXT_LIMIT)[0]
    if ext in HTMLX:
        return html_text(path, TEXT_LIMIT)
    if ext == ".rtf":
        return rtf_text(path, TEXT_LIMIT)
    return plain_text(path, TEXT_LIMIT)


def _clean(s: str) -> str:
    return re.sub(r"\s+", " ", s.replace("\x00", " ")).strip()[:TEXT_LIMIT]


def _set_body(con: sqlite3.Connection, fid: int, body: str, append: bool = False) -> None:
    row = con.execute("SELECT name, path, body FROM fts_words WHERE rowid=?", (fid,)).fetchone()
    if row is None:
        return
    if append and row["body"]:
        body = (row["body"] + " " + body)[: TEXT_LIMIT * 2]
    con.execute("UPDATE fts_words SET body=? WHERE rowid=?", (body, fid))


# ------------------------------------------------------------------- text ---
def run_text(con: sqlite3.Connection, cfg=None, progress: Progress = None, cancel: Cancel = None) -> dict:
    """Read the text of every new or changed document into the search index.

    Files are read outside any write transaction; results are written in short batches, so the API
    (tags, area changes) never waits long for the index."""
    progress = progress or _noop
    cancel = cancel or (lambda: False)
    exts = ",".join(f"'{e}'" for e in sorted(TEXT_EXT))
    rows = con.execute(f"""SELECT f.id, f.name, f.ext, f.size, f.rel, r.path AS rp FROM files f
        JOIN roots r ON r.id=f.root_id
        WHERE r.online=1 AND f.text_state=0 AND f.cloud=0 AND f.ext IN ({exts})
        ORDER BY f.mtime DESC""").fetchall()
    res: dict = defaultdict(int)
    total = len(rows)
    step = "Reading documents"
    progress(0, total, step)
    batch: list[tuple[int, int, str]] = []
    last = time.monotonic()

    def write():
        nonlocal batch, last
        if batch:
            con.execute("BEGIN IMMEDIATE")
            try:
                for fid, state, body in batch:
                    if body:
                        _set_body(con, fid, body)
                    con.execute("UPDATE files SET text_state=? WHERE id=?", (state, fid))
                con.execute("COMMIT")
            except BaseException:
                con.execute("ROLLBACK")
                raise
        batch, last = [], time.monotonic()

    for i, r in enumerate(rows, 1):
        path = os.path.join(r["rp"], r["rel"].replace("/", os.sep))
        state, body = 2, ""
        if (r["size"] or 0) <= TEXT_MAX_SIZE and not is_secret(r["name"]) and not is_cloud(path):
            try:
                body = _clean(extract(path, r["ext"]))
                state = 1 if body else 3
            except MemoryError:
                state = -1
            except Exception:
                state = -1
        batch.append((r["id"], state, body))
        res[{1: "read", 3: "empty", 2: "skipped", -1: "unreadable"}[state]] += 1
        if i % 100 == 0 or i == total:
            write()
            progress(i, total, step)
            if cancel():
                res["cancelled"] = True
                break
        elif time.monotonic() - last > 3:
            write()  # slow documents: don't keep results (or the index) waiting
    write()
    return dict(res)


# -------------------------------------------------------------------- OCR ---
def _ocr_candidates(con: sqlite3.Connection, only_count: bool = False):
    img_exts = ",".join(f"'{e}'" for e in sorted(OCR_IMAGE_EXT))
    tag_list = ",".join(f"'{t}'" for t in OCR_TAGS)
    where = f"""r.online=1 AND f.cloud=0 AND (
          (f.ext='.pdf' AND f.text_state=3)
          OR (f.kind='Photos' AND f.ext IN ({img_exts}) AND (
                EXISTS (SELECT 1 FROM tags t WHERE t.file_id=f.id AND t.tag IN ({tag_list}))
                OR lower(f.name) LIKE '%screenshot%' OR lower(f.name) LIKE '%screen shot%'
                OR lower(f.name) LIKE 'screen_%' OR lower(f.folder) LIKE '%screenshot%'
                OR lower(f.name) LIKE '%scan%' OR lower(f.folder) LIKE '%scans%')))"""
    if only_count:
        return where
    return con.execute(f"""SELECT f.id, f.name, f.ext, f.size, f.rel, r.path AS rp FROM files f
        JOIN roots r ON r.id=f.root_id WHERE f.ocr_state=0 AND {where}
        ORDER BY f.mtime DESC""").fetchall()


def ocr_counts(con: sqlite3.Connection) -> dict:
    """{done, total} over the files OCR looks at (for /api/stats)."""
    where = _ocr_candidates(con, only_count=True)
    r = con.execute(f"""SELECT count(*) AS total, coalesce(sum(f.ocr_state!=0), 0) AS done
        FROM files f JOIN roots r ON r.id=f.root_id WHERE {where}""").fetchone()
    return {"done": int(r["done"]), "total": int(r["total"])}


def text_counts(con: sqlite3.Connection) -> dict:
    exts = ",".join(f"'{e}'" for e in sorted(TEXT_EXT))
    r = con.execute(f"""SELECT count(*) AS total, coalesce(sum(text_state!=0), 0) AS done FROM files
        WHERE cloud=0 AND ext IN ({exts})""").fetchone()
    return {"done": int(r["done"]), "total": int(r["total"])}


_ENGINE = None


def _transient(e: BaseException) -> bool:
    """Out-of-memory style failures: not the file's fault, so it is tried again later."""
    return isinstance(e, MemoryError) or "bad alloc" in str(e).lower() or "not enough memory" in str(e).lower()


def _engine():
    global _ENGINE
    if _ENGINE is None:
        from rapidocr_onnxruntime import RapidOCR  # lazy: heavy, and optional

        _ENGINE = RapidOCR()
    return _ENGINE


def ocr_image(engine, im) -> str:
    """Text found in a PIL image (lines in reading order)."""
    import numpy as np

    im = im.convert("RGB")
    if max(im.size) > OCR_MAX_SIDE:
        im.thumbnail((OCR_MAX_SIDE, OCR_MAX_SIDE))
    arr = np.asarray(im)[:, :, ::-1].copy()  # RapidOCR wants BGR like OpenCV
    result, _ = engine(arr)
    if not result:
        return ""
    lines = sorted(result, key=lambda r: (round(min(p[1] for p in r[0]) / 12), min(p[0] for p in r[0])))
    return " ".join(str(r[1]) for r in lines if r[1] and (len(r) < 3 or float(r[2]) >= 0.5))


def _ocr_pdf(engine, path: str) -> str:
    import pypdfium2 as pdfium

    from .fsutil import PDFIUM_LOCK

    images = []
    with PDFIUM_LOCK:  # PDFium is not thread-safe; OCR itself runs outside the lock
        pdf = pdfium.PdfDocument(lp(path))
        try:
            for i in range(min(len(pdf), OCR_PDF_PAGES)):
                page = pdf[i]
                try:
                    w, h = page.get_size()
                    bm = page.render(scale=min(3.0, OCR_MAX_SIDE / max(w, h, 1)))
                    try:
                        images.append(bm.to_pil().convert("RGB"))  # a copy, independent of PDFium's buffer
                    finally:
                        bm.close()
                finally:
                    page.close()
        finally:
            pdf.close()
    out = [ocr_image(engine, im) for im in images]
    return " ".join(x for x in out if x)


def run_ocr(con: sqlite3.Connection, cfg=None, progress: Progress = None, cancel: Cancel = None) -> dict:
    """Read text in screenshots, document photos and scanned PDFs (on this computer, RapidOCR)."""
    from .imaging import load_image

    progress = progress or _noop
    cancel = cancel or (lambda: False)
    rows = _ocr_candidates(con)
    res: dict = defaultdict(int)
    total = len(rows)
    step = "Reading text in images"
    progress(0, total, step)
    if not rows:
        return {}
    try:
        engine = _engine()
    except Exception as e:  # not installed / models missing: skip, don't fail the job
        if _transient(e):  # out of memory right now: try again next time
            return {"retry_later": total, "error": f"OCR could not start: {e}"[:300]}
        con.execute("BEGIN IMMEDIATE")
        con.executemany("UPDATE files SET ocr_state=2 WHERE id=?", [(r["id"],) for r in rows])
        con.execute("COMMIT")
        return {"skipped": total, "error": f"OCR not available: {type(e).__name__}: {e}"[:300]}
    for i, r in enumerate(rows, 1):
        path = os.path.join(r["rp"], r["rel"].replace("/", os.sep))
        state, body = 2, ""
        if r["size"] <= OCR_MAX_SIZE and not is_secret(r["name"]) and not is_cloud(path):
            try:
                if r["ext"] == ".pdf":
                    body = _ocr_pdf(engine, path)
                    state = 1 if body else 3
                else:
                    im = load_image(path, kind_of(r["name"]), max_side=OCR_MAX_SIDE)
                    if im is None:
                        state = -1
                    else:
                        body = ocr_image(engine, im)
                        state = 1 if body else 3
            except Exception as e:
                if _transient(e):  # low memory: leave it for the next run
                    res["retry_later"] += 1
                    progress(i, total, step)
                    if cancel():
                        res["cancelled"] = True
                        break
                    continue
                state = -1
        body = _clean(body)
        # OCR often drops the space between a word and a number ("INVOICE4242"): also index the split form
        split = _clean(re.sub(r"(?<=[^\W\d_])(?=\d)|(?<=\d)(?=[^\W\d_])", " ", body))
        if split != body:
            body = f"{body} {split}"
        con.execute("BEGIN IMMEDIATE")
        try:
            if body:
                _set_body(con, r["id"], body, append=True)
            con.execute("UPDATE files SET ocr_state=? WHERE id=?", (state, r["id"]))
            con.execute("COMMIT")
        except BaseException:
            con.execute("ROLLBACK")
            raise
        res[{1: "read", 3: "empty", 2: "skipped", -1: "unreadable"}[state]] += 1
        progress(i, total, step)
        if cancel():
            res["cancelled"] = True
            break
    return dict(res)
