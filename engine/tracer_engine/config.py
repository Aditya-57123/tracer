"""Where Tracer keeps its data, its settings and the AI models."""
from __future__ import annotations

import json
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path

VERSION = "0.1.0"
APP = "Tracer"

# Folders never worth indexing (rebuildable, system, caches). Users can edit this list in Settings.
DEFAULT_SKIP_DIRS = [
    "node_modules", ".git", ".svn", ".hg", ".venv", "venv", "env", "site-packages", "__pycache__", ".next",
    ".nuxt", ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".gradle", ".dart_tool", ".idea",
    ".vs", ".vscode", ".turbo", ".terraform", ".parcel-cache", "bower_components", "Pods", "DerivedData",
    "AppData", "Application Data", "Local Settings", "uv-cache", "Docker", "WindowsApps",
]

DEFAULT_SETTINGS: dict = {
    "theme": "dark",
    "accent": "#6d8cff",
    "density": "comfortable",
    "timezone": "UTC",  # replaced by the system zone at load time
    "ai_enabled": True,
    "ocr_enabled": True,
    "skip_dirs": DEFAULT_SKIP_DIRS,
    "first_run_done": False,
}


def local_appdata() -> Path:
    return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))


# The app's earlier names, newest first: (data folder, index file). Pika on 2026-12-22, Atlas before that.
LEGACY = (("Pika", "pika.db"), ("Atlas", "atlas.db"))
DB = "tracer.db"
DB_SUFFIXES = ("", "-wal", "-shm")


def _legacy_db(folder: Path) -> str | None:
    for _, db in LEGACY:
        if (folder / db).exists():
            return db
    return None


def migrate_legacy(old: Path, new: Path) -> None:
    """Move data from an older app folder (Pika, Atlas) into the Tracer folder, once.

    The shell may already have created ``new`` (for its logs), so this merges: items already in ``new``
    are kept and the old copies stay behind. Does nothing once ``new`` holds an index.
    """
    try:
        if not old.is_dir() or (new / DB).exists() or _legacy_db(new) or not _legacy_db(old):
            return
        new.mkdir(parents=True, exist_ok=True)
        for item in old.iterdir():
            target = new / item.name
            if not target.exists():
                item.rename(target)
        try:
            old.rmdir()  # only if everything moved
        except OSError:
            pass
    except OSError:
        pass  # never block start-up; the user can still rescan


def rename_legacy_db(d: Path) -> None:
    """pika.db / atlas.db (+ -wal, -shm) -> tracer.db, when there is no tracer.db yet."""
    old = None if (d / DB).exists() else _legacy_db(d)
    if not old:
        return
    for sfx in DB_SUFFIXES:
        src = d / (old + sfx)
        if src.exists():
            src.rename(d / (DB + sfx))


def exe_dir() -> Path:
    """Folder of the frozen tracer-engine.exe (or of this package in dev)."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).parent
    return Path(__file__).resolve().parent


@dataclass
class Config:
    data_dir: Path
    models_dir: Path | None = None

    @property
    def db_path(self) -> Path:
        return self.data_dir / DB

    @property
    def thumbs_dir(self) -> Path:
        return self.data_dir / "thumbs"

    @property
    def settings_path(self) -> Path:
        return self.data_dir / "settings.json"

    @property
    def rules_path(self) -> Path:
        return self.data_dir / "rules.json"

    @classmethod
    def from_env(cls, data_dir: str | os.PathLike | None = None,
                 models_dir: str | os.PathLike | None = None) -> "Config":
        d = Path(data_dir) if data_dir else local_appdata() / APP
        if not data_dir:
            for name, _ in LEGACY:  # newest first: the most recent index wins
                migrate_legacy(local_appdata() / name, d)
        d.mkdir(parents=True, exist_ok=True)
        rename_legacy_db(d)
        if models_dir:
            m: Path | None = Path(models_dir)
        elif os.environ.get("TRACER_MODELS"):
            m = Path(os.environ["TRACER_MODELS"])
        elif getattr(sys, "frozen", False) and (exe_dir() / "models").is_dir():
            m = exe_dir() / "models"
        else:
            m = local_appdata() / APP / "models"
        return cls(data_dir=d, models_dir=m)


# ---------------------------------------------------------------- timezone ---
# Windows zone names -> IANA (the common ones; anything else falls back to UTC).
_WIN_TZ = {
    "India Standard Time": "Asia/Kolkata", "UTC": "UTC", "Coordinated Universal Time": "UTC",
    "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik",
    "W. Europe Standard Time": "Europe/Berlin", "Central Europe Standard Time": "Europe/Budapest",
    "Romance Standard Time": "Europe/Paris", "Central European Standard Time": "Europe/Warsaw",
    "E. Europe Standard Time": "Europe/Chisinau", "FLE Standard Time": "Europe/Kiev",
    "GTB Standard Time": "Europe/Bucharest", "Russian Standard Time": "Europe/Moscow",
    "Turkey Standard Time": "Europe/Istanbul", "Israel Standard Time": "Asia/Jerusalem",
    "Arabian Standard Time": "Asia/Dubai", "Arab Standard Time": "Asia/Riyadh",
    "Pakistan Standard Time": "Asia/Karachi", "Nepal Standard Time": "Asia/Kathmandu",
    "Bangladesh Standard Time": "Asia/Dhaka", "Sri Lanka Standard Time": "Asia/Colombo",
    "SE Asia Standard Time": "Asia/Bangkok", "Singapore Standard Time": "Asia/Singapore",
    "China Standard Time": "Asia/Shanghai", "Taipei Standard Time": "Asia/Taipei",
    "Tokyo Standard Time": "Asia/Tokyo", "Korea Standard Time": "Asia/Seoul",
    "AUS Eastern Standard Time": "Australia/Sydney", "W. Australia Standard Time": "Australia/Perth",
    "New Zealand Standard Time": "Pacific/Auckland", "Eastern Standard Time": "America/New_York",
    "Central Standard Time": "America/Chicago", "Mountain Standard Time": "America/Denver",
    "Pacific Standard Time": "America/Los_Angeles", "Alaskan Standard Time": "America/Anchorage",
    "Hawaiian Standard Time": "Pacific/Honolulu", "US Mountain Standard Time": "America/Phoenix",
    "Canada Central Standard Time": "America/Regina", "Atlantic Standard Time": "America/Halifax",
    "E. South America Standard Time": "America/Sao_Paulo", "Argentina Standard Time": "America/Buenos_Aires",
    "SA Pacific Standard Time": "America/Bogota", "Central Standard Time (Mexico)": "America/Mexico_City",
    "South Africa Standard Time": "Africa/Johannesburg", "Egypt Standard Time": "Africa/Cairo",
    "W. Central Africa Standard Time": "Africa/Lagos", "E. Africa Standard Time": "Africa/Nairobi",
    "Iran Standard Time": "Asia/Tehran", "Afghanistan Standard Time": "Asia/Kabul",
    "West Asia Standard Time": "Asia/Tashkent", "Myanmar Standard Time": "Asia/Yangon",
    "North Asia Standard Time": "Asia/Krasnoyarsk", "Ekaterinburg Standard Time": "Asia/Yekaterinburg",
}


def _valid_tz(name: str | None) -> bool:
    if not name:
        return False
    try:
        from zoneinfo import ZoneInfo

        ZoneInfo(name)
        return True
    except Exception:
        return False


def system_timezone() -> str:
    """IANA name of this computer's time zone, or "UTC"."""
    env = os.environ.get("TZ")
    if _valid_tz(env):
        return env  # type: ignore[return-value]
    if os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                r"SYSTEM\CurrentControlSet\Control\TimeZoneInformation") as k:
                name = winreg.QueryValueEx(k, "TimeZoneKeyName")[0]
            name = str(name).rstrip("\x00")
            if name in _WIN_TZ:
                return _WIN_TZ[name]
        except OSError:
            pass
    for n in time.tzname:
        if n in _WIN_TZ:
            return _WIN_TZ[n]
    try:  # Linux/mac style
        link = os.path.realpath("/etc/localtime")
        if "zoneinfo/" in link:
            cand = link.split("zoneinfo/", 1)[1]
            if _valid_tz(cand):
                return cand
    except OSError:
        pass
    return "UTC"


# ---------------------------------------------------------------- settings ---
def default_settings() -> dict:
    s = json.loads(json.dumps(DEFAULT_SETTINGS))
    s["timezone"] = system_timezone()
    return s


def load_settings(cfg: Config) -> dict:
    s = default_settings()
    try:
        user = json.loads(cfg.settings_path.read_text(encoding="utf-8"))
        if isinstance(user, dict):
            s.update({k: v for k, v in user.items() if v is not None})
    except (OSError, ValueError):
        pass
    for k, v in DEFAULT_SETTINGS.items():  # a hand-edited file with a wrong type: use the default
        if k != "timezone" and not isinstance(s.get(k), type(v)):
            s[k] = json.loads(json.dumps(v))
    if not isinstance(s.get("timezone"), str) or not _valid_tz(s.get("timezone")):
        s["timezone"] = system_timezone()
    s["skip_dirs"] = [x for x in s["skip_dirs"] if isinstance(x, str)]
    return s


def save_settings(cfg: Config, settings: dict) -> dict:
    """Merge `settings` over the current ones and write them atomically. Returns the result."""
    cur = load_settings(cfg)
    cur.update({k: v for k, v in (settings or {}).items() if v is not None})
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    tmp = cfg.settings_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cur, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, cfg.settings_path)
    return cur
