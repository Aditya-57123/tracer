"""Thumbnails and readable text for the viewer (ported from photo-vault web/previews.py).

Everything is read and drawn on this computer. Key / certificate / password files are never
opened: they get a lock card. Cloud-only placeholders are never opened either (that would
download them): they get no preview.
"""
from __future__ import annotations

import html
import io
import os
import re
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from .fsutil import is_cloud, lp
from .media import kind_of
from .rules import is_secret as _is_secret

OFFICE = {".docx", ".pptx", ".xlsx", ".odt", ".odp", ".ods", ".docm", ".pptm", ".xlsm"}
TEXT = {".txt", ".md", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".py", ".js", ".ts", ".tsx",
        ".jsx", ".css", ".sql", ".sh", ".ps1", ".log", ".ini", ".cfg", ".toml", ".fa", ".fasta", ".eml", ".rtf"}
HTMLX = {".html", ".htm", ".mhtml", ".mht"}
ARCH = {".zip"}
W, H = 300, 380
THUMB_SIDE = 360


def is_secret(name: str) -> bool:
    """Key, certificate or password file (by name; contents are never read)."""
    return _is_secret(os.path.basename(name))


def thumb_path(cfg, fid: int, mtime: float | None) -> Path:
    """Cached thumbnail file: thumbs/<id//1000>/<id>-<int(mtime)>.jpg."""
    return Path(cfg.thumbs_dir) / str(int(fid) // 1000) / f"{int(fid)}-{int(mtime or 0)}.jpg"


def _font(size: int):
    for f in ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            continue
    return ImageFont.load_default()


def text_card(text: str, label: str = "") -> bytes:
    im = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(im)
    f = _font(12)
    y = 10
    if label:
        d.rectangle([0, 0, W, 22], fill=(236, 239, 246))
        d.text((8, 4), label, fill=(70, 80, 100), font=_font(11))
        y = 28
    for para in text.splitlines():
        para = para.strip()
        if not para:
            continue
        line = ""
        for word in para.split():
            cand = f"{line} {word}".strip()
            if d.textlength(cand, font=f) > W - 16:
                d.text((8, y), line, fill=(40, 40, 45), font=f)
                y += 16
                line = word[:60]
                if y > H - 16:
                    break
            else:
                line = cand
        if y > H - 16:
            break
        d.text((8, y), line, fill=(40, 40, 45), font=f)
        y += 18
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def lock_card() -> bytes:
    return text_card("Keys, certificates or passwords.\n\nNot previewed, to keep them private. "
                     "Use \u201cOpen in Windows\u201d if you need to look.", "PRIVATE")


# ------------------------------------------------------------ text helpers ---
def _strip_xml(xml: str, para_end: str) -> str:
    xml = re.sub(para_end, "\n", xml)
    return html.unescape(re.sub(r"<[^>]+>", "", xml))


XML_MAX = 8_000_000      # bytes of one XML part read from an Office file (zip bombs stop here)
THUMB_MAX = 4_000_000    # embedded thumbnail
OFFICE_TOTAL = 24_000_000


def _zread(z: zipfile.ZipFile, name: str, cap: int) -> bytes:
    """Read at most `cap` decompressed bytes of one member (never trusts the declared size)."""
    with z.open(name) as f:
        return f.read(cap)


def office_text(path: str, ext: str, limit: int = 20000) -> tuple[str, bytes | None]:
    """(text, embedded thumbnail bytes or None) of an Office Open XML / OpenDocument file.

    Reads are capped (a few MB per part), so a zip bomb renamed .docx cannot exhaust memory."""
    with zipfile.ZipFile(lp(path)) as z:
        names = z.namelist()
        thumb = next((n for n in names if n.lower() in ("docprops/thumbnail.jpeg", "docprops/thumbnail.jpg",
                                                         "docprops/thumbnail.png", "thumbnails/thumbnail.png")), None)
        tb = _zread(z, thumb, THUMB_MAX + 1) if thumb else None
        if tb is not None and len(tb) > THUMB_MAX:
            tb = None  # not a real thumbnail
        cap = min(XML_MAX, max(limit, 1000) * 40)
        parts: list[str] = []
        total = 0
        if ext in (".docx", ".docm"):
            parts.append(_strip_xml(_zread(z, "word/document.xml", cap).decode("utf8", "replace"), r"</w:p>"))
        elif ext in (".pptx", ".pptm"):
            slides = sorted((n for n in names if re.match(r"ppt/slides/slide\d+\.xml$", n)),
                            key=lambda n: int(re.findall(r"\d+", n)[-1]))
            read = 0
            for i, n in enumerate(slides[:60], 1):
                raw = _zread(z, n, cap)
                read += len(raw)
                t = f"\u2014 slide {i} \u2014\n" + _strip_xml(raw.decode("utf8", "replace"), r"</a:p>")
                parts.append(t)
                total += len(t)
                if total > limit or read > OFFICE_TOTAL:
                    break
        elif ext in (".xlsx", ".xlsm"):
            if "xl/sharedStrings.xml" in names:
                parts.append(_strip_xml(_zread(z, "xl/sharedStrings.xml", cap).decode("utf8", "replace"), r"</si>"))
        elif "content.xml" in names:
            parts.append(_strip_xml(_zread(z, "content.xml", cap).decode("utf8", "replace"), r"</text:p>|</text:h>"))
    return "\n".join(parts)[:limit], tb


def html_text(path: str, limit: int = 20000) -> str:
    with open(lp(path), "rb") as f:
        raw = f.read(2_000_000).decode("utf8", "replace")
    raw = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", raw)
    raw = re.sub(r"(?i)<br\s*/?>|</(p|div|h\d|li|tr|title)>", "\n", raw)
    txt = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    return re.sub(r"[ \t]+", " ", txt).strip()[:limit]


def rtf_text(path: str, limit: int = 20000) -> str:
    with open(lp(path), "rb") as f:
        raw = f.read(limit * 4)
    raw = re.sub(rb"\\'[0-9a-f]{2}", b" ", raw)
    raw = re.sub(rb"\\[a-z]+-?\d* ?|[{}]|\\\*", b" ", raw)
    return re.sub(r"[ \t]+", " ", raw.decode("utf8", "replace")).strip()[:limit]


def zip_list(path: str, limit: int = 400) -> str:
    with zipfile.ZipFile(lp(path)) as z:  # only the directory is read, never the members
        names = [n for n in z.namelist() if not n.endswith("/")]
    head = f"{len(names)} files inside:\n"
    return head + "\n".join(names[:limit]) + ("\n\u2026" if len(names) > limit else "")


def plain_text(path: str, limit: int = 20000) -> str:
    with open(lp(path), "rb") as f:
        raw = f.read(limit * 2)
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", "replace")[:limit]
    return raw.decode("utf-8-sig", "replace")[:limit]


def extract_text_live(path: str, limit: int = 40000) -> str | None:
    """Readable text for the viewer, read now (None for secrets, cloud-only files and kinds without text)."""
    name = os.path.basename(path)
    ext = os.path.splitext(name)[1].lower()
    if is_secret(name) or is_cloud(path):
        return None
    try:
        if ext == ".pdf":
            from .text import pdf_text

            return pdf_text(path, limit)
        if ext in OFFICE:
            return office_text(path, ext, limit)[0]
        if ext in HTMLX:
            return html_text(path, limit)
        if ext == ".rtf":
            return rtf_text(path, limit)
        if ext in ARCH:
            return zip_list(path)
        if ext in TEXT:
            return plain_text(path, limit)
    except Exception:
        return None
    return None


def _jpeg(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=80)
    return buf.getvalue()


def preview(path: str) -> tuple[bytes, str] | None:
    """(image bytes, mime) for the grid, or None for a plain type icon."""
    from .imaging import load_image

    name = os.path.basename(path)
    ext = os.path.splitext(name)[1].lower()
    if is_secret(name):
        return lock_card(), "image/png"
    if is_cloud(path):
        return None
    try:
        k = kind_of(name)
        if k in ("photo", "raw", "video"):
            im = load_image(path, k, None, max_side=THUMB_SIDE)
            return (_jpeg(im), "image/jpeg") if im is not None else None
        if ext == ".svg":
            with open(lp(path), "rb") as f:
                return f.read(3_000_000), "image/svg+xml"
        if ext == ".pdf":
            import pypdfium2 as pdfium

            from .fsutil import PDFIUM_LOCK

            with PDFIUM_LOCK:  # every PDFium object is created and closed while holding the lock
                pdf = pdfium.PdfDocument(lp(path))
                try:
                    page = pdf[0]
                    try:
                        w, h = page.get_size()
                        bm = page.render(scale=min(2.0, 420 / max(w, h, 1)))
                        try:
                            im = bm.to_pil().convert("RGB")  # a copy: independent of the PDFium buffer
                        finally:
                            bm.close()
                    finally:
                        page.close()
                finally:
                    pdf.close()
            return _jpeg(im), "image/jpeg"
        if ext in OFFICE:
            txt, tb = office_text(path, ext, 3000)
            if tb:
                return tb, "image/png" if tb[:4] == b"\x89PNG" else "image/jpeg"
            return text_card(txt or "(no text)", ext[1:].upper()), "image/png"
        if ext in HTMLX:
            return text_card(html_text(path, 3000) or "(empty page)", "WEB PAGE"), "image/png"
        if ext in ARCH:
            return text_card(zip_list(path, 25), "ZIP"), "image/png"
        if ext == ".rtf":
            return text_card(rtf_text(path, 3000), "RTF"), "image/png"
        if ext in TEXT:
            return text_card(plain_text(path, 3000), ext[1:].upper()), "image/png"
    except Exception:
        return None
    return None
