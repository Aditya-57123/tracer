"""Synthetic test data. Tests never touch real user files: everything lives in pytest tmp dirs.

`build_synthetic_world(tmp_path)` (also the fixture `synthetic_world`) makes two roots full of
generated files, scans them and reads document text, and returns:

    {"cfg": Config, "db_path": Path, "data_dir": Path,
     "home": Path, "code": Path,                # the two root folders
     "root_ids": {"home": id, "code": id},
     "paths": {key: Path}}                       # the interesting generated files
"""
from __future__ import annotations

import ctypes
import io
import json
import os
import random
import sys
import time
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from tracer_engine import db  # noqa: E402
from tracer_engine.config import Config  # noqa: E402

FILE_ATTRIBUTE_OFFLINE = 0x1000


# ------------------------------------------------------------- generators ---
def make_pdf(path: Path, text: str) -> Path:
    """A minimal one-page PDF with a real text object (Helvetica)."""
    stream = f"BT /F1 24 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % i + o + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(out.getvalue())
    return path


def make_image_pdf(path: Path, text: str) -> Path:
    """A PDF whose only page is a picture of text (a 'scanned' page: no text layer)."""
    from PIL import Image

    im = text_image(text, (1200, 500))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "PDF", resolution=150)
    return path


def make_docx(path: Path, paragraphs: list[str]) -> Path:
    body = "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paragraphs)
    doc = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           f"<w:body>{body}</w:body></w:document>")
    ct = ('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/'
          'content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("word/document.xml", doc)
    return path


def _font(size: int):
    from PIL import ImageFont

    for f in ("arialbd.ttf", "arial.ttf", "segoeui.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def text_image(text: str, size=(1080, 600)):
    from PIL import Image, ImageDraw

    im = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(im)
    d.text((40, size[1] // 2 - 60), text, fill="black", font=_font(96))
    return im


def make_photo(path: Path, seed: int, exif_date: str | None = "2023:05:12 10:10:10",
               make: str | None = "Canon", size=(480, 360)) -> Path:
    """A noisy JPEG (> 15 KB) with camera EXIF."""
    from PIL import Image

    rnd = random.Random(seed)
    im = Image.frombytes("RGB", size, rnd.randbytes(size[0] * size[1] * 3))
    exif = Image.Exif()
    if make:
        exif[0x010F] = make
        exif[0x0110] = "EOS Test"
    if exif_date:
        exif.get_ifd(0x8769)[0x9003] = exif_date
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "JPEG", quality=90, exif=exif.tobytes())
    return path


def make_png_noise(path: Path, seed: int, size=(200, 200)) -> Path:
    from PIL import Image

    rnd = random.Random(seed)
    im = Image.frombytes("RGB", size, rnd.randbytes(size[0] * size[1] * 3))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "PNG")
    return path


def write(path: Path, data: str | bytes) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, str):
        path.write_text(data, encoding="utf-8")
    else:
        path.write_bytes(data)
    return path


def set_offline(path: Path) -> bool:
    """Mark a file like a cloud-only placeholder (FILE_ATTRIBUTE_OFFLINE). False if not possible."""
    if os.name != "nt":
        return False
    attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
    ok = ctypes.windll.kernel32.SetFileAttributesW(str(path), attrs | FILE_ATTRIBUTE_OFFLINE)
    return bool(ok) and bool(os.stat(path).st_file_attributes & FILE_ATTRIBUTE_OFFLINE)


def clear_offline(path: Path) -> None:
    if os.name == "nt":
        attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
        ctypes.windll.kernel32.SetFileAttributesW(str(path), attrs & ~FILE_ATTRIBUTE_OFFLINE)


# ------------------------------------------------------------------- world ---
def make_files(tmp_path: Path) -> dict:
    home, code = tmp_path / "home", tmp_path / "code"
    p: dict[str, Path] = {}
    p["resume"] = make_docx(home / "Documents" / "Hiring" / "resume_jane_doe.docx",
                            ["Jane Doe", "Senior engineer with Kubernetes and pelican expertise"])
    p["report"] = make_pdf(home / "Documents" / "quarterly_report.pdf", "Quarterly revenue zebracorn growth")
    p["scanned"] = make_image_pdf(home / "Documents" / "Scans" / "scanned_letter.pdf", "INVOICE 4242")
    p["notes"] = write(home / "Documents" / "notes.txt", "Remember the flamingo meeting on Tuesday")
    p["page"] = write(home / "Documents" / "saved.html",
                      "<html><head><style>.x{}</style></head><body><p>Hello <b>toucan</b> page</p></body></html>")
    p["rtf"] = write(home / "Documents" / "letter.rtf", r"{\rtf1\ansi{\fonttbl\f0\fswiss Helvetica;}\f0 Dear walrus friend\par}")
    p["passwords"] = write(home / "Documents" / "passwords.txt", "gmail hunter2 supersecretvalue")
    p["pem"] = write(home / "Keys" / "server.pem", "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n")
    p["env"] = write(home / "app" / ".env", "API_KEY=topsecret")
    p["photo"] = make_photo(home / "Pictures" / "Trip" / "IMG_20230512_101010.jpg", 1)
    p["photo_copy"] = write(home / "Backup" / "Trip copy" / "IMG_20230512_101010.jpg", p["photo"].read_bytes())
    p["photo2"] = make_photo(home / "Pictures" / "DSC0001.jpg", 2, exif_date="2021:08:01 09:00:00")
    p["screenshot"] = home / "Pictures" / "Screenshots" / "Screenshot_2024-01-02-10-00-00.png"
    p["screenshot"].parent.mkdir(parents=True, exist_ok=True)
    text_image("HELLO TRACER 2024").save(p["screenshot"], "PNG")
    p["teams"] = make_docx(home / "OneDrive - Contoso" / "Microsoft Teams" / "plan.docx", ["team plan"])
    p["telegram"] = write(home / "Downloads" / "Telegram Desktop" / "clip.mp4", b"\x00" * 5000)
    p["project"] = write(home / "Projects" / "Alpha" / "spec.txt", "alpha spec")
    p["installer"] = write(home / "Downloads" / "setup_tool.exe", b"MZ" + b"\x00" * 6000)
    p["dup_a"] = write(home / "Downloads" / "big.bin", b"A" * 300_000)
    p["dup_b"] = write(home / "Desktop" / "big (1).bin", b"A" * 300_000)
    p["cloud"] = make_pdf(home / "OneDrive" / "cloud_only.pdf", "Cloudy narwhal text")
    p["node_mod"] = write(home / "proj" / "node_modules" / "pkg" / "index.js", "module.exports = 1")
    p["git"] = write(home / "proj" / ".git" / "config", "[core]")
    p["tiny"] = write(home / "Desktop" / "desktop.ini", "[.ShellClassInfo]")
    # a code root
    p["code_py"] = write(code / "repo1" / "src" / "main.py", "print('hi')")
    p["code_pdf"] = make_pdf(code / "repo1" / "docs" / "design.pdf", "Architecture of repo one")
    p["code_icon"] = make_png_noise(code / "repo1" / "assets" / "icon.png", 3, (40, 40))
    p["code_big"] = make_png_noise(code / "repo1" / "assets" / "hero.png", 4, (300, 300))
    p["code_mod"] = write(code / "repo1" / "node_modules" / "x" / "readme.pdf", b"%PDF-1.4")
    return {"home": home, "code": code, "paths": p}


def build_synthetic_world(tmp_path: Path, text: bool = True) -> dict:
    from tracer_engine import scanner
    from tracer_engine.config import save_settings
    from tracer_engine.rules import load_rules

    w = make_files(Path(tmp_path))
    w["cloud_marked"] = set_offline(w["paths"]["cloud"])
    data_dir = Path(tmp_path) / "data"
    cfg = Config(data_dir=data_dir, models_dir=Path(tmp_path) / "no-models")
    data_dir.mkdir(parents=True, exist_ok=True)
    save_settings(cfg, {"timezone": "UTC"})
    con = db.connect(cfg.db_path)
    rid_home = scanner.add_root(con, str(w["home"]), "Home", "folder")
    rid_code = scanner.add_root(con, str(w["code"]), "Code", "code")
    rules = load_rules(cfg)
    w["scan"] = scanner.scan(con, cfg, rules)
    if text:
        from tracer_engine.text import run_text

        w["text"] = run_text(con, cfg)
    con.close()
    w.update({"cfg": cfg, "db_path": cfg.db_path, "data_dir": data_dir,
              "root_ids": {"home": rid_home, "code": rid_code}})
    return w


@pytest.fixture
def synthetic_world(tmp_path):
    w = build_synthetic_world(tmp_path)
    yield w
    if w.get("cloud_marked"):
        clear_offline(w["paths"]["cloud"])


@pytest.fixture
def con_of():
    """con_of(world) -> sqlite3 connection to the world's index (closed after the test)."""
    opened = []

    def _open(world):
        c = db.connect(world["db_path"])
        opened.append(c)
        return c

    yield _open
    for c in opened:
        c.close()
