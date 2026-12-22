"""Decode any photo / RAW / video frame to a small upright RGB image (ported from photo-vault).

`load_image_ex` also says why a file could not be read, so the AI step can record it.
RAW needs the optional `rawpy` package; video frames need ffmpeg (see media.find_tool).
Missing tools fail soft: the file just gets no picture.
"""
from __future__ import annotations

import io
import os
import subprocess

import numpy as np
from PIL import Image, ImageFile, ImageOps

from .fsutil import lp
from .media import find_tool

try:  # HEIC/HEIF decoding (pi-heif: decode-only, LGPL libheif/libde265, no GPL encoders)
    import pi_heif

    pi_heif.register_heif_opener()
    HEIF = True
except Exception:  # pragma: no cover
    HEIF = False

Image.MAX_IMAGE_PIXELS = 400_000_000
ImageFile.LOAD_TRUNCATED_IMAGES = True  # half-downloaded / damaged JPEGs still give a picture
WORK_SIZE = 1280  # longest side used for AI
HEIF_EXT = (".heic", ".heif", ".hif", ".avif")


def _flatten(im: Image.Image) -> Image.Image:
    if im.mode == "RGB":
        return im
    if im.mode in ("RGBA", "LA", "P", "PA"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        return bg
    if im.mode in ("I;16", "I;16B", "I;16L", "I"):
        a = np.asarray(im, dtype=np.float32)
        a = (255 * (a - a.min()) / max(float(a.max() - a.min()), 1.0)).astype(np.uint8)
        return Image.fromarray(a).convert("RGB")
    return im.convert("RGB")


def _photo(path: str, max_side: int) -> Image.Image:
    im = Image.open(lp(path))
    try:
        im.draft("RGB", (max_side, max_side))  # JPEG: decode at reduced size (fast, low memory)
    except Exception:
        pass
    try:
        if getattr(im, "n_frames", 1) > 1:
            try:
                im.seek(0)
            except Exception:
                pass
        im.load()
        if getattr(im, "fp", None) is not None:  # multi-frame files keep the file open: copy, then close it
            frame = im.copy()
            im.close()
            im = frame
    except BaseException:
        im.close()  # don't leave the file open (and locked on Windows) after a decode error
        raise
    try:
        im = ImageOps.exif_transpose(im)
    except Exception:
        pass  # broken orientation tag: keep as is
    return im


def _raw(path: str) -> Image.Image:
    import rawpy  # optional

    with rawpy.imread(lp(path)) as raw:
        try:
            th = raw.extract_thumb()
            if th.format == rawpy.ThumbFormat.JPEG:
                return ImageOps.exif_transpose(Image.open(io.BytesIO(th.data)))
            return Image.fromarray(th.data)
        except (rawpy.LibRawNoThumbnailError, rawpy.LibRawUnsupportedThumbnailError):
            return Image.fromarray(raw.postprocess(half_size=True, use_camera_wb=True))


def _video(path: str, max_side: int, duration: float | None) -> tuple[Image.Image | None, str]:
    exe = find_tool("ffmpeg")
    if not exe:
        return None, "no ffmpeg"
    t = 1.0 if not duration else min(1.0, duration / 2)
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
    for seek in (t, 0.0):
        try:
            r = subprocess.run(
                [exe, "-v", "error", "-ss", f"{seek:.2f}", "-i", lp(path), "-frames:v", "1",
                 "-vf", f"scale='min({max_side},iw)':-2", "-f", "image2pipe", "-vcodec", "mjpeg", "-"],
                capture_output=True, timeout=120, creationflags=flags, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return None, "video timeout"
        if r.returncode == 0 and r.stdout:
            return Image.open(io.BytesIO(r.stdout)), ""
    return None, "no video frame"


def load_image_ex(path: str, kind: str, duration: float | None = None,
                  max_side: int = WORK_SIZE) -> tuple[Image.Image | None, str]:
    """(upright RGB image no bigger than max_side, "") or (None, short reason)."""
    try:
        if kind == "photo":
            if path.lower().endswith(HEIF_EXT) and not HEIF:
                return None, "no heif support"
            im = _photo(path, max_side)
        elif kind == "raw":
            try:
                im = _raw(path)
            except ImportError:
                return None, "no raw support"
        elif kind == "video":
            im, why = _video(path, max_side, duration)
            if im is None:
                return None, why
        else:
            return None, "not an image"
        im = _flatten(im)
        im.thumbnail((max_side, max_side), Image.Resampling.BILINEAR)
        return im, ""
    except MemoryError:
        return None, "too large"
    except Image.DecompressionBombError:
        return None, "too large"
    except OSError as e:
        return None, f"unreadable: {str(e)[:80]}"
    except Exception as e:
        return None, f"{type(e).__name__}: {str(e)[:80]}"


def load_image(path: str, kind: str, duration: float | None = None, max_side: int = WORK_SIZE) -> Image.Image | None:
    """Return an upright RGB image no bigger than max_side, or None if unreadable."""
    return load_image_ex(path, kind, duration, max_side)[0]


def dhash(im: Image.Image) -> str:
    """64-bit difference hash: survives resizing and recompression."""
    g = im.convert("L").resize((9, 8), Image.Resampling.LANCZOS)
    a = np.asarray(g, dtype=np.int16)
    bits = (a[:, 1:] > a[:, :-1]).flatten()
    v = 0
    for b in bits:
        v = (v << 1) | int(b)
    return f"{v:016x}"


def save_thumb(im: Image.Image, dest, side: int = 360) -> None:
    t = im.convert("RGB") if im.mode != "RGB" else im.copy()
    t.thumbnail((side, side), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = f"{dest}.part"
    t.save(tmp, "JPEG", quality=80, optimize=True)
    os.replace(tmp, dest)
