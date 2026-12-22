"""Copy the CLIP model folders (public fastembed cache) into installer/dist/models/.

Source (first that has both models, in the folder itself or its clip/ sub-folder): --src, %TRACER_MODELS%,
%LOCALAPPDATA%\\PhotoVault\\models, %LOCALAPPDATA%\\Tracer\\models.
Only the two model folders are copied; nothing else in those places is opened or read.

    python installer\\copy_models.py [--src DIR]
    python installer\\copy_models.py --download      (fresh machines / CI: fetch them from Hugging Face first)

The fastembed cache layout is kept as-is, e.g.
    models/models--Qdrant--clip-ViT-B-32-vision/...
    models/models--Qdrant--clip-ViT-B-32-text/...
so the engine can point fastembed's cache_dir straight at <resources>/models.
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "dist" / "models"

MODELS = ["Qdrant/clip-ViT-B-32-vision", "Qdrant/clip-ViT-B-32-text"]


def candidates(explicit: str | None) -> list[Path]:
    out: list[Path] = []
    if explicit:
        out.append(Path(explicit))
    if os.environ.get("TRACER_MODELS"):
        out.append(Path(os.environ["TRACER_MODELS"]))
    la = os.environ.get("LOCALAPPDATA")
    if la:
        out += [Path(la) / "PhotoVault" / "models", Path(la) / "Tracer" / "models"]
    return out


def model_dirs(base: Path, model: str) -> list[Path]:
    """Folder names fastembed / huggingface_hub use for a model id (both layouts seen in the wild)."""
    org, name = model.split("/", 1)
    names = [f"models--{org}--{name}", f"fast-{name}", name]
    return [base / n for n in names if (base / n).is_dir()]


def download() -> Path:
    """Fetch the public CLIP ONNX models (Qdrant/clip-ViT-B-32-*: MIT / Apache-2.0) into a build cache."""
    from fastembed import ImageEmbedding, TextEmbedding

    cache = HERE / "build" / "model-cache"
    cache.mkdir(parents=True, exist_ok=True)
    ImageEmbedding(MODELS[0], cache_dir=str(cache))
    TextEmbedding(MODELS[1], cache_dir=str(cache))
    print(f"downloaded {', '.join(MODELS)} into {cache}")
    return cache


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", default=None, help="folder holding the fastembed cache")
    ap.add_argument("--download", action="store_true",
                    help="download the two public models with fastembed into installer/build/model-cache first")
    args = ap.parse_args()
    if args.download:
        args.src = str(download())

    bases = [b for c in candidates(args.src) for b in (c, c / "clip")]
    for base in bases:
        found = {m: model_dirs(base, m) for m in MODELS}
        if all(found.values()):
            break
    else:
        print("CLIP model folders not found. Looked in:\n  " + "\n  ".join(map(str, bases)) +
              f"\nExpected folders for: {', '.join(MODELS)}.\n"
              "Run the engine once with AI enabled (it downloads the models), or pass --src.", file=sys.stderr)
        return 2

    OUT.mkdir(parents=True, exist_ok=True)
    total = 0
    for model, dirs in found.items():
        for d in dirs:
            dst = OUT / d.name
            if dst.exists():
                shutil.rmtree(dst)
            # Follow symlinks: HF caches link snapshots/ -> blobs/; the installer needs real files.
            # Once followed, blobs/ is a second full copy of every file (on Windows HF often stores real
            # copies in both), and fastembed's offline load only reads refs/ + snapshots/ +
            # files_metadata.json, so blobs/ is skipped. That halves the size (~1.2 GB -> ~0.6 GB).
            def skip(folder: str, names: list[str], root: Path = d) -> list[str]:
                drop = [n for n in names if n.endswith((".lock", ".incomplete"))]
                if Path(folder) == root and "blobs" in names:
                    drop.append("blobs")
                return drop

            shutil.copytree(d, dst, symlinks=False, ignore=skip)
            size = sum(p.stat().st_size for p in dst.rglob("*") if p.is_file())
            total += size
            print(f"{model}: {d.name}  ({size / 1e6:.0f} MB)")
    print(f"models ready in {OUT}  ({total / 1e6:.0f} MB total)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
