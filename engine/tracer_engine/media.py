"""File types and metadata: dates, GPS, camera, size, duration (ported from photo-vault).

Date priority (first one that exists wins):
  1. Camera EXIF (DateTimeOriginal)       -> 'exif'
  2. Google Takeout .json photoTakenTime  -> 'takeout'   (set by takeout.py)
  3. Video container metadata             -> 'video'
  4. Date written in the file name        -> 'filename'
  5. Google Drive metadata                -> 'drive'     (set by drive.py)
  6. File modified time                   -> 'mtime'     (treated as "unknown date")
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .fsutil import lp

try:  # HEIC/HEIF (iPhone) support for Pillow; pi-heif decodes only (no GPL x265 encoder)
    import pi_heif

    pi_heif.register_heif_opener()
except Exception:  # pragma: no cover
    pass

PHOTO_EXT = {".jpg", ".jpeg", ".jpe", ".png", ".heic", ".heif", ".hif", ".webp", ".gif",
             ".bmp", ".tif", ".tiff", ".avif", ".jfif"}
RAW_EXT = {".cr2", ".cr3", ".crw", ".nef", ".nrw", ".arw", ".srf", ".sr2", ".dng", ".orf",
           ".rw2", ".raf", ".srw", ".pef", ".x3f", ".3fr", ".iiq", ".rwl", ".erf", ".kdc"}
VIDEO_EXT = {".mp4", ".mov", ".m4v", ".3gp", ".3g2", ".mkv", ".avi", ".mts", ".m2ts", ".ts",
             ".wmv", ".webm", ".mpg", ".mpeg", ".flv", ".insv", ".360"}
DOC_EXT = {".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods",
           ".odp", ".rtf", ".txt", ".csv", ".md", ".pages", ".numbers", ".key", ".epub",
           ".xps", ".one", ".gdoc", ".gsheet", ".gslides", ".tsv", ".json_doc"}
# Files that belong to a photo/video and must travel with it.
SIDECAR_EXT = {".xmp", ".aae", ".thm", ".lrv", ".srt", ".lrf"}

PAIR_VIDEO_EXT = {".mov", ".mp4"}  # Live Photo video part


def kind_of(name: str) -> str:
    ext = os.path.splitext(name)[1].lower()
    if ext in PHOTO_EXT:
        return "photo"
    if ext in RAW_EXT:
        return "raw"
    if ext in VIDEO_EXT:
        return "video"
    if ext in DOC_EXT:
        return "doc"
    if ext in SIDECAR_EXT:
        return "sidecar"
    return "other"


@dataclass
class Meta:
    taken_at: str | None = None
    date_source: str | None = None
    lat: float | None = None
    lon: float | None = None
    make: str | None = None
    model: str | None = None
    width: int | None = None
    height: int | None = None
    duration: float | None = None
    extra: dict = field(default_factory=dict)


# ------------------------------------------------------------------ dates ---
MIN_YEAR = 1971


def _valid(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.year < MIN_YEAR or dt > datetime.now() + timedelta(days=2):
        return None
    return dt


def iso(dt: datetime) -> str:
    return dt.replace(tzinfo=None, microsecond=0).isoformat()


def utc_to_local(dt_utc: datetime, tz: str) -> datetime:
    if dt_utc.tzinfo is None:
        dt_utc = dt_utc.replace(tzinfo=timezone.utc)
    return dt_utc.astimezone(ZoneInfo(tz)).replace(tzinfo=None)


def epoch_to_local(ts: float, tz: str) -> datetime | None:
    try:
        return _valid(datetime.fromtimestamp(float(ts), tz=timezone.utc).astimezone(ZoneInfo(tz)).replace(tzinfo=None))
    except (OverflowError, OSError, ValueError):
        return None


def parse_exif_dt(s) -> datetime | None:
    if not s:
        return None
    if isinstance(s, bytes):
        s = s.decode(errors="ignore")
    s = str(s).strip().replace("\x00", "")
    for fmt in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y:%m:%d %H:%M", "%Y-%m-%dT%H:%M:%S"):
        try:
            return _valid(datetime.strptime(s[:19] if "%S" in fmt else s[:16], fmt))
        except ValueError:
            continue
    return None


_FN_DATE = re.compile(
    r"(?<!\d)(?P<y>(?:19|20)\d{2})[-_.]?(?P<m>0[1-9]|1[0-2])[-_.]?(?P<d>0[1-9]|[12]\d|3[01])"
    r"(?:(?:[ _\-T.]|\s+at\s+|_?-?)(?P<H>[01]\d|2[0-3])[-_.:h]?(?P<M>[0-5]\d)[-_.:m]?(?P<S>[0-5]\d)(?:\d{3})?)?(?!\d)"
)
_FN_EPOCH_MS = re.compile(r"(?<!\d)(1[3-9]\d{11})(?!\d)")  # 2011..2033 in milliseconds


def date_from_filename(name: str, tz: str) -> datetime | None:
    """IMG_20190512_123456, IMG-20190512-WA0001, Screenshot_2019-05-12-12-34-56,
    'WhatsApp Image 2023-05-12 at 10.11.12', PXL_20210101_123456789, FB_IMG_1557657600000."""
    stem = os.path.splitext(os.path.basename(name))[0]
    for m in _FN_DATE.finditer(stem):
        try:
            dt = datetime(int(m["y"]), int(m["m"]), int(m["d"]),
                          int(m["H"] or 0), int(m["M"] or 0), int(m["S"] or 0))
        except ValueError:
            continue
        if _valid(dt):
            return dt
    m = _FN_EPOCH_MS.search(stem)
    if m:
        return epoch_to_local(int(m.group(1)) / 1000, tz)
    return None


# ------------------------------------------------------------------- EXIF ---
def _ratio(v) -> float:
    try:
        return float(v)
    except TypeError:
        n, d = v
        return n / d if d else 0.0


def _gps_to_deg(vals, ref) -> float | None:
    try:
        d, m, s = (_ratio(x) for x in vals)
        deg = d + m / 60 + s / 3600
        if ref and str(ref).upper().startswith(("S", "W")):
            deg = -deg
        return deg
    except Exception:
        return None


def _clean_gps(lat, lon):
    if lat is None or lon is None:
        return None, None
    if abs(lat) < 1e-6 and abs(lon) < 1e-6:
        return None, None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None, None
    return round(lat, 6), round(lon, 6)


def _txt(v):
    if v is None:
        return None
    if isinstance(v, bytes):
        v = v.decode(errors="ignore")
    v = str(v).replace("\x00", "").strip()
    return v or None


def read_photo(path: str, meta: Meta) -> None:
    from PIL import Image, ImageOps

    with Image.open(lp(path)) as im:
        w, h = im.size
        exif = im.getexif()
        orient = exif.get(0x0112)
        if orient in (5, 6, 7, 8):
            w, h = h, w
        meta.width, meta.height = w, h
        meta.make = _txt(exif.get(0x010F))
        meta.model = _txt(exif.get(0x0110))
        sub = exif.get_ifd(0x8769)
        dt = parse_exif_dt(sub.get(0x9003) or sub.get(0x9004) or exif.get(0x0132))
        if dt:
            off = _txt(sub.get(0x9011))
            meta.taken_at, meta.date_source = iso(dt), "exif"
            if off:
                meta.extra["offset"] = off
        gps = exif.get_ifd(0x8825)
        if gps and 2 in gps and 4 in gps:
            lat = _gps_to_deg(gps[2], gps.get(1))
            lon = _gps_to_deg(gps[4], gps.get(3))
            meta.lat, meta.lon = _clean_gps(lat, lon)
        meta.extra["software"] = _txt(exif.get(0x0131))
        meta.extra["has_camera_exif"] = bool(meta.make or meta.model or sub.get(0x829A) or sub.get(0x829D))
        meta.extra["format"] = im.format
        _ = ImageOps  # keep import for callers that need exif_transpose


def read_raw(path: str, meta: Meta) -> None:
    import exifread

    with open(lp(path), "rb") as f:
        tags = exifread.process_file(f, details=False, stop_tag="GPS GPSLongitude")
    dt = parse_exif_dt(str(tags.get("EXIF DateTimeOriginal") or tags.get("Image DateTime") or ""))
    if dt:
        meta.taken_at, meta.date_source = iso(dt), "exif"
    meta.make = _txt(str(tags.get("Image Make", "")) or None)
    meta.model = _txt(str(tags.get("Image Model", "")) or None)
    meta.extra["has_camera_exif"] = True
    try:
        lat = _gps_to_deg([x for x in tags["GPS GPSLatitude"].values], str(tags.get("GPS GPSLatitudeRef", "N")))
        lon = _gps_to_deg([x for x in tags["GPS GPSLongitude"].values], str(tags.get("GPS GPSLongitudeRef", "E")))
        meta.lat, meta.lon = _clean_gps(lat, lon)
    except Exception:
        pass


_TOOL_DIRS: list[Path] = []
_TOOL_CACHE: dict[str, str | None] = {}


def configure_tools(models_dir: Path | str | None) -> None:
    """Remember <models_dir>/../bin as a place to look for ffmpeg/ffprobe."""
    if models_dir:
        d = Path(models_dir).parent / "bin"
        if d not in _TOOL_DIRS:
            _TOOL_DIRS.append(d)
            _TOOL_CACHE.clear()


def find_tool(name: str) -> str | None:
    """ffmpeg/ffprobe: env TRACER_<NAME> -> <exe dir>/bin when frozen -> <models>/../bin -> PATH."""
    if name in _TOOL_CACHE:
        return _TOOL_CACHE[name]
    import shutil
    import sys

    found = None
    env = os.environ.get(f"TRACER_{name.upper()}")
    if env and os.path.isfile(env):
        found = env
    cands: list[Path] = []
    if getattr(sys, "frozen", False):
        cands.append(Path(sys.executable).parent / "bin")
    cands += _TOOL_DIRS
    for d in cands:
        if found:
            break
        for exe in (f"{name}.exe", name):
            if (d / exe).is_file():
                found = str(d / exe)
                break
    found = found or shutil.which(name)
    _TOOL_CACHE[name] = found
    return found
_ISO6709 = re.compile(r"([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)")


def ffprobe(path: str) -> dict:
    exe = find_tool("ffprobe")
    if not exe:
        return {}
    cmd = [exe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", lp(path)]
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
    r = subprocess.run(cmd, capture_output=True, timeout=120, creationflags=flags, stdin=subprocess.DEVNULL)
    if r.returncode != 0:
        return {}
    return json.loads(r.stdout.decode("utf-8", errors="ignore") or "{}")


def read_video(path: str, meta: Meta, tz: str) -> None:
    info = ffprobe(path)
    fmt = info.get("format", {})
    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    try:
        meta.duration = round(float(fmt.get("duration")), 3)
    except (TypeError, ValueError):
        pass
    for st in info.get("streams", []):
        if st.get("codec_type") == "video" and st.get("width"):
            w, h = int(st["width"]), int(st["height"])
            rot = 0
            for sd in st.get("side_data_list", []) or []:
                if "rotation" in sd:
                    rot = int(sd["rotation"])
            rot = rot or int((st.get("tags") or {}).get("rotate", 0) or 0)
            if abs(rot) % 180 == 90:
                w, h = h, w
            meta.width, meta.height = w, h
            meta.extra["codec"] = st.get("codec_name")
            stags = {k.lower(): v for k, v in (st.get("tags") or {}).items()}
            tags.setdefault("creation_time", stags.get("creation_time"))
            break
    meta.make = _txt(tags.get("com.apple.quicktime.make") or tags.get("make"))
    meta.model = _txt(tags.get("com.apple.quicktime.model") or tags.get("model"))
    if not meta.make:  # action cams / drones / Android phones mark their files differently
        handlers = " ".join(str((st.get("tags") or {}).get("handler_name", "")) for st in info.get("streams", []))
        enc = str(tags.get("encoder", ""))
        if "gopro" in handlers.lower() or tags.get("firmware", "").upper().startswith(("H", "HD")):
            meta.make = "GoPro"
        elif "dji" in enc.lower() or "dji" in handlers.lower():
            meta.make = "DJI"
        elif tags.get("com.android.version") or tags.get("com.android.capture.fps"):
            meta.make = "Android phone"
        elif "insta360" in enc.lower():
            meta.make = "Insta360"
    # Apple writes local time with offset; others write UTC creation_time.
    apple = tags.get("com.apple.quicktime.creationdate")
    dt = None
    if apple:
        try:
            dt = _valid(datetime.fromisoformat(apple.replace("Z", "+00:00")).replace(tzinfo=None))
        except ValueError:
            dt = None
    if dt is None and tags.get("creation_time"):
        try:
            raw = datetime.fromisoformat(str(tags["creation_time"]).replace("Z", "+00:00"))
            if raw.year > 1971:
                dt = _valid(utc_to_local(raw, tz))
        except ValueError:
            dt = None
    if dt:
        meta.taken_at, meta.date_source = iso(dt), "video"
    loc = tags.get("com.apple.quicktime.location.iso6709") or tags.get("location") or tags.get("location-eng")
    if loc:
        m = _ISO6709.match(loc)
        if m:
            meta.lat, meta.lon = _clean_gps(float(m.group(1)), float(m.group(2)))


def read_meta(path: str, kind: str, tz: str, mtime: float | None = None) -> Meta:
    """Read everything we can; never raises (a broken file just gets less metadata)."""
    meta = Meta()
    try:
        if kind == "photo":
            read_photo(path, meta)
        elif kind == "raw":
            read_raw(path, meta)
        elif kind == "video":
            read_video(path, meta, tz)
    except Exception as e:  # corrupt / unsupported files
        meta.extra["error"] = f"{type(e).__name__}: {e}"[:200]
    if meta.taken_at is None and kind in ("photo", "raw", "video"):
        dt = date_from_filename(path, tz)
        if dt:
            meta.taken_at, meta.date_source = iso(dt), "filename"
    if meta.taken_at is None and mtime:
        dt = epoch_to_local(mtime, tz)
        if dt:
            meta.taken_at, meta.date_source = iso(dt), "mtime"
    return meta


# ------------------------------------------------------- rule-based hints ---
_SCREENSHOT_NAME = re.compile(r"screen[\s_-]?shot|screenshot|screen[\s_-]?record|scr_|capture d", re.I)
_SCREENSHOT_DIR = re.compile(r"(^|/)(screenshots?|screen ?recordings?|screen ?shots?)(/|$)", re.I)
_FORWARD_DIR = re.compile(r"(^|/)(whatsapp (images|video|animated gifs|stickers)|sent|.?statuses|memes?|forwards?)(/|$)", re.I)
_STICKER = re.compile(r"(^|/)whatsapp (stickers|animated gifs)(/|$)", re.I)

# Common phone/PC screen sizes (portrait and landscape).
_SCREEN_SIZES = {(1080, 1920), (1080, 2340), (1080, 2400), (1080, 2408), (1080, 2412),
                 (1080, 2280), (1080, 2160), (1440, 2560), (1440, 3040), (1440, 3200),
                 (1440, 3120), (1170, 2532), (1179, 2556), (1284, 2778), (1290, 2796),
                 (1125, 2436), (1242, 2688), (828, 1792), (750, 1334), (1242, 2208),
                 (720, 1280), (720, 1600), (720, 1560), (1366, 768), (1920, 1080),
                 (2560, 1440), (1536, 864), (1280, 720), (1600, 900), (2880, 1800),
                 (2560, 1600), (1920, 1200), (1280, 800), (3840, 2160), (1600, 720)}


def rule_category(rel_path: str, kind: str, meta: Meta) -> tuple[str | None, float]:
    """Quick decisions that don't need AI. Returns (category, confidence) or (None, 0)."""
    name = os.path.basename(rel_path)
    folder = os.path.dirname(rel_path).replace("\\", "/")
    if _SCREENSHOT_NAME.search(name) or _SCREENSHOT_DIR.search(folder):
        return "screenshot", 0.95
    if kind == "photo" and _STICKER.search(folder):
        return "meme", 0.9
    if kind == "photo" and not meta.extra.get("has_camera_exif"):
        w, h = meta.width or 0, meta.height or 0
        if (w, h) in _SCREEN_SIZES or (h, w) in _SCREEN_SIZES:
            if meta.extra.get("format") == "PNG":
                return "screenshot", 0.85
    if kind == "photo" and meta.width and meta.height and max(meta.width, meta.height) < 200:
        return "tiny", 0.9
    if meta.extra.get("has_camera_exif") and kind in ("photo", "raw"):
        return "memory", 0.6  # AI can still flag document photos
    return None, 0.0


def is_forward_folder(rel_path: str) -> bool:
    return bool(_FORWARD_DIR.search(os.path.dirname(rel_path).replace("\\", "/")))
