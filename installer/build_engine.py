"""Freeze the Python engine with PyInstaller (onedir) into installer/dist/engine/.

Result:
    installer/dist/engine/tracer-engine.exe     (console subsystem; Tauri starts it with CREATE_NO_WINDOW)
    installer/dist/engine/_internal/...        (Python runtime, packages, rules/default.json)
    installer/dist/engine/bin/ffmpeg.exe       (video thumbnails / metadata; looked up as <exe dir>/bin)
    installer/dist/engine/bin/ffprobe.exe

Run with the engine's venv Python (it needs the engine's dependencies plus pyinstaller):
    engine\\.venv\\Scripts\\python.exe installer\\build_engine.py
Options:
    --clean      wipe PyInstaller's work folder first
    --ffmpeg-dir folder holding ffmpeg.exe and ffprobe.exe (overrides the automatic lookup)
                 Releases use an LGPL build (https://github.com/BtbN/FFmpeg-Builds, *-win64-lgpl-*.zip).
                 Its LICENSE.txt is copied next to the binaries as FFMPEG-LICENSE.txt.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ENGINE = ROOT / "engine"
RULES = ROOT / "rules" / "default.json"
DIST = HERE / "dist"
OUT = DIST / "engine"
WORK = HERE / "build"
SHIM = HERE / "shim"
# Entry script (shared with `tauri dev`): installs the non-blocking stdin watcher, then runs the server.
# A thread blocked in ReadFile on the stdin pipe deadlocks every later native-DLL load (numpy, onnxruntime,
# cv2) and ffmpeg start-up; see shim/stdin_watch.py.
ENTRY = SHIM / "entry.py"

# Packages whose data files / binaries / submodules PyInstaller can't discover on its own.
COLLECT_ALL = [
    "fastembed",
    "onnxruntime",
    "rapidocr_onnxruntime",
    "pypdfium2",
    "pypdfium2_raw",
    "pi_heif",
    "uvicorn",
    "tzdata",
    # Pulled in by the above; collected explicitly so a missing hook can't break the frozen app.
    "tokenizers",
    "exifread",
    "send2trash",
]
COLLECT_DATA = ["tracer_engine"]  # tracer_engine/rules_default.json etc.
HIDDEN = ["tracer_engine.server", "tracer_engine.api", "stdin_watch"]

# Where to find ffmpeg/ffprobe if --ffmpeg-dir isn't given (first hit wins), then PATH.
FFMPEG_CANDIDATES = [Path(p) for p in [os.environ.get("TRACER_FFMPEG_DIR", "")] if p]


def have(mod: str) -> bool:
    try:
        return importlib.util.find_spec(mod) is not None
    except (ImportError, ValueError):
        return False


def find_ffmpeg(explicit: str | None) -> tuple[Path | None, Path | None]:
    dirs = [Path(explicit)] if explicit else FFMPEG_CANDIDATES
    for d in dirs:
        ff, fp = d / "ffmpeg.exe", d / "ffprobe.exe"
        if ff.is_file() and fp.is_file():
            return ff, fp
    if explicit:
        return None, None
    ff, fp = shutil.which("ffmpeg"), shutil.which("ffprobe")
    return (Path(ff) if ff else None), (Path(fp) if fp else None)


def app_version() -> str:
    """The one release version, from tauri.conf.json (it also stamps tracer.exe and the installer)."""
    conf = json.loads((ROOT / "app" / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    return conf["version"]


def write_version_file(version: str) -> Path:
    """Windows version resource for tracer-engine.exe. Code signing (SignPath) requires every signed
    file to carry the product name "Tracer" and the same product version as the rest of the release."""
    nums = [int(n) for n in version.split("-")[0].split(".")][:3]
    nums += [0] * (4 - len(nums))
    t = tuple(nums)
    fields = {
        "CompanyName": "Tracer contributors",
        "FileDescription": "Tracer engine",
        "FileVersion": version,
        "InternalName": "tracer-engine",
        "LegalCopyright": "Copyright (c) 2026 Aditya Raj Mangalam and Tracer contributors. MIT License.",
        "OriginalFilename": "tracer-engine.exe",
        "ProductName": "Tracer",
        "ProductVersion": version,
    }
    strings = ",\n          ".join(f"StringStruct({k!r}, {v!r})" for k, v in fields.items())
    text = f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={t}, prodvers={t}, mask=0x3f, flags=0x0, OS=0x40004,
                    fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
          {strings}])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"""
    path = WORK / "version_info.txt"
    path.write_text(text, encoding="utf-8")
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--clean", action="store_true")
    ap.add_argument("--ffmpeg-dir", default=None)
    args = ap.parse_args()

    if not have("PyInstaller"):
        print("PyInstaller is not installed in this Python. Run:\n"
              f"  {sys.executable} -m pip install \"pyinstaller>=6.10\"", file=sys.stderr)
        return 2
    if not have("tracer_engine"):
        print("tracer_engine is not importable. Install the engine into this venv first:\n"
              f"  {sys.executable} -m pip install -e {ENGINE}", file=sys.stderr)
        return 2
    if not RULES.is_file():
        print(f"missing {RULES}", file=sys.stderr)
        return 2

    WORK.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--onedir",
        "--console",  # stdout must be a real pipe for the TRACER_READY handshake; Tauri hides the window
        "--name", "tracer-engine",
        "--distpath", str(WORK / "pyi-dist"),
        "--workpath", str(WORK / "pyi-work"),
        "--specpath", str(WORK),
        "--paths", str(ENGINE),
        "--paths", str(SHIM),
        "--add-data", f"{RULES}{';' if sys.platform == 'win32' else ':'}rules",
        "--exclude-module", "tkinter",
        "--exclude-module", "matplotlib",
        "--exclude-module", "pytest",
        "--version-file", str(write_version_file(app_version())),
    ]
    icon = ROOT / "app" / "src-tauri" / "icons" / "icon.ico"
    if icon.is_file():
        cmd += ["--icon", str(icon)]
    if args.clean:
        cmd.append("--clean")
    for mod in COLLECT_ALL:
        if have(mod):
            cmd += ["--collect-all", mod]
        else:
            print(f"warning: {mod} not installed; skipping --collect-all {mod}")
    for mod in COLLECT_DATA:
        cmd += ["--collect-data", mod]
    for mod in HIDDEN:
        cmd += ["--hidden-import", mod]
    cmd.append(str(ENTRY))

    print(">", " ".join(cmd))
    r = subprocess.run(cmd, cwd=ENGINE)
    if r.returncode != 0:
        print("PyInstaller failed", file=sys.stderr)
        return r.returncode

    built = WORK / "pyi-dist" / "tracer-engine"
    if not (built / "tracer-engine.exe").is_file():
        print(f"expected {built / 'tracer-engine.exe'}", file=sys.stderr)
        return 1
    if OUT.exists():
        shutil.rmtree(OUT)
    DIST.mkdir(parents=True, exist_ok=True)
    shutil.move(str(built), str(OUT))

    # FFmpeg binaries next to the engine (the engine looks for <exe dir>/bin/ffmpeg.exe when frozen).
    ff, fp = find_ffmpeg(args.ffmpeg_dir)
    if ff and fp:
        (OUT / "bin").mkdir(exist_ok=True)
        shutil.copy2(ff, OUT / "bin" / "ffmpeg.exe")
        shutil.copy2(fp, OUT / "bin" / "ffprobe.exe")
        print(f"copied ffmpeg/ffprobe from {ff.parent}")
        # Ship FFmpeg's licence with it (LGPL/GPL obligations). Builds keep it beside bin/ or one level up.
        for lic in (ff.parent / "LICENSE.txt", ff.parent.parent / "LICENSE.txt", ff.parent / "LICENSE"):
            if lic.is_file():
                shutil.copy2(lic, OUT / "bin" / "FFMPEG-LICENSE.txt")
                break
        else:
            print("warning: no FFmpeg LICENSE.txt found next to the binaries; add its licence text before publishing.")
    else:
        print("warning: ffmpeg.exe/ffprobe.exe not found; video thumbnails will be unavailable in the build.\n"
              "         Pass --ffmpeg-dir <folder> or put ffmpeg on PATH.")

    size = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print(f"engine ready: {OUT / 'tracer-engine.exe'}  ({size / 1e6:.0f} MB)")

    # Smoke test: --help must run without importing anything that fails when frozen.
    r = subprocess.run([str(OUT / "tracer-engine.exe"), "--help"], capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        print("warning: frozen engine --help failed:\n" + r.stdout + r.stderr, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
