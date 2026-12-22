"""File-system helpers: long Windows paths, hashing, sizes (ported from photo-vault).

Tracer never moves, renames or deletes user files, so the move helpers are not ported.
"""
from __future__ import annotations

import hashlib
import os
import re
import threading

CHUNK = 1024 * 1024
QUICK = 64 * 1024
CLOUD_ATTRS = 0x400000 | 0x40000 | 0x1000  # RECALL_ON_DATA_ACCESS | RECALL_ON_OPEN | OFFLINE


def lp(p: str | os.PathLike) -> str:
    """Path usable even beyond Windows' 260-character limit."""
    s = os.fspath(p)
    if s.startswith("\\\\?\\"):
        return s
    # normpath, not abspath, for absolute paths: Windows' GetFullPathName (behind abspath) drops trailing
    # dots and spaces ("notes." -> "notes"), which would point at another (or no) file.
    s = os.path.normpath(s) if os.path.isabs(s) and os.path.splitdrive(s)[0] else os.path.abspath(s)
    if os.name == "nt" and not s.startswith("\\\\?\\"):
        if s.startswith("\\\\"):
            return "\\\\?\\UNC\\" + s[2:]
        return "\\\\?\\" + s
    return s


def is_cloud_stat(st: os.stat_result) -> bool:
    """True for a cloud-only (OneDrive etc.) placeholder: opening it would download it."""
    return bool(getattr(st, "st_file_attributes", 0) & CLOUD_ATTRS)


def is_cloud(path: str | os.PathLike) -> bool:
    try:
        return is_cloud_stat(os.stat(lp(path)))
    except OSError:
        return False


def quick_hash(path: str | os.PathLike, size: int | None = None) -> str:
    """Cheap fingerprint: size + first and last 64 KB. Only used to find candidates."""
    if size is None:
        size = os.path.getsize(lp(path))
    h = hashlib.sha1(str(size).encode())
    with open(lp(path), "rb") as f:
        h.update(f.read(QUICK))
        if size > 2 * QUICK:
            f.seek(-QUICK, os.SEEK_END)
            h.update(f.read(QUICK))
    return h.hexdigest()


def full_hash(path: str | os.PathLike) -> tuple[str, str]:
    """(sha256, md5) of the whole file in one read."""
    s, m = hashlib.sha256(), hashlib.md5()
    with open(lp(path), "rb") as f:
        while True:
            b = f.read(CHUNK)
            if not b:
                break
            s.update(b)
            m.update(b)
    return s.hexdigest(), m.hexdigest()


_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def safe_name(name: str, max_len: int = 120) -> str:
    """Make a string safe as a Windows file/folder name."""
    name = _BAD.sub("_", name).strip().rstrip(".")
    if name.upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
                        *(f"LPT{i}" for i in range(1, 10))}:
        name = "_" + name
    return name[:max_len] or "_"


def human(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} TB"


# PDFium is not thread-safe: every pypdfium2 call (thumbnails, text, OCR) must hold this lock,
# otherwise parallel thumbnail requests and a running text job crash the whole process.
PDFIUM_LOCK = threading.RLock()
