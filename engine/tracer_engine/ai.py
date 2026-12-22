"""Local CLIP model (fastembed ONNX on the CPU): image embeddings, scene tags,
memory vs screenshot / meme / document photo. No image ever leaves this computer, and the
models are loaded offline only (HF_HUB_OFFLINE, local_files_only).
"""
from __future__ import annotations

import os
import sqlite3
import threading
from collections import defaultdict
from pathlib import Path
from typing import Callable

import numpy as np

CLIP_VISION = "Qdrant/clip-ViT-B-32-vision"
CLIP_TEXT = "Qdrant/clip-ViT-B-32-text"
DIM = 512
LOGIT_SCALE = 100.0
BATCH = 32
MIN_SIZE = 15_000  # smaller pictures are icons and stickers

Progress = Callable[[int, "int | None", str], None] | None
Cancel = Callable[[], bool] | None

GROUPS: dict[str, list[str]] = {
    "memory": [
        "a photo of people", "a selfie", "a group photo of friends", "a family photo",
        "a photo of a child", "a landscape photo", "a photo of mountains", "a photo of a beach",
        "a photo of a city street", "a photo of a building", "a photo of food on a plate",
        "a photo of an animal", "a photo of a pet", "a photo taken at a wedding",
        "a photo of a party", "a photo of nature", "a photo inside a house", "a photo of a car",
        "a photo of the sky", "a photo of a temple", "a photo taken while travelling",
        "a photo of a lake", "a photo of a road", "a photo of flowers", "a blurry photo",
        "a portrait photo of a person", "a close-up photo of a face", "a photo of a woman",
        "a photo of a man", "a photo of people playing a sport", "a candid photo",
        "a photo of a room", "a photo of a street market", "a photo of a celebration",
        "a dark photo taken at night", "a photo of a monument",
    ],
    "screenshot": [
        "a screenshot of a phone screen", "a screenshot of a chat conversation",
        "a screenshot of a mobile app", "a screenshot of a website",
        "a screenshot of a computer screen", "a screenshot of a social media post",
        "a screenshot of a payment app", "a screenshot of a map app",
    ],
    "meme": [
        "a meme with text", "a funny meme", "a good morning greeting image with flowers and text",
        "an image with a quote written on it", "a festival greeting card image",
        "a cartoon or comic", "a forwarded message image with text",
        "a religious greeting image with text", "a sticker", "a poster with text",
    ],
    "document_photo": [
        "a photo of a document", "a photo of a printed page", "a photo of a receipt",
        "a photo of a bill or invoice", "a photo of an id card", "a scanned document",
        "a photo of handwritten notes", "a photo of a whiteboard", "a photo of a form",
        "a photo of a ticket", "a photo of a book page", "a photo of a certificate",
    ],
}
GROUP_TAG = {"memory": "memory", "screenshot": "screenshot", "meme": "meme", "document_photo": "document photo"}

# colourful scenes trigger these too easily: they need a clearer signal
STRICT_TAGS = {"holi", "diwali", "festival", "party", "dance", "concert"}

TAGS = [
    "mountains", "snow", "lake", "river", "beach", "sea", "waterfall", "forest", "desert",
    "sunset", "sunrise", "night", "clouds", "road", "motorbike", "car", "train", "airplane",
    "temple", "monastery", "church", "mosque", "fort", "monument", "city", "village", "market",
    "food", "cake", "restaurant", "party", "wedding", "birthday", "festival", "diwali", "holi",
    "concert", "baby", "children", "family", "friends", "selfie", "group photo", "couple",
    "dog", "cat", "cow", "bird", "flowers", "garden", "home", "office", "school", "sports",
    "cricket", "trekking", "camping", "tent", "hotel", "swimming pool", "aerial view",
    "prayer flags", "bridge", "valley", "farm", "graduation", "dance", "stage", "shopping",
]


# ------------------------------------------------------------------ models ---
def _dirs(models_dir) -> list[Path]:
    if models_dir is None:
        return []
    if isinstance(models_dir, (list, tuple)):
        return [Path(d) for d in models_dir if d]
    return [Path(models_dir)]


def _has_model(cache: Path, name: str) -> bool:
    d = cache / ("models--" + name.replace("/", "--"))
    try:
        return d.is_dir() and any(d.rglob("*.onnx"))
    except OSError:
        return False


def clip_cache(models_dir) -> Path | None:
    """The fastembed cache folder holding both CLIP models: <models> or <models>/clip."""
    for d in _dirs(models_dir):
        for c in (d, d / "clip"):
            if _has_model(c, CLIP_VISION) and _has_model(c, CLIP_TEXT):
                return c
    return None


def models_available(cfg) -> bool:
    return clip_cache(cfg.models_dir) is not None


class Clip:
    def __init__(self, models_dir, threads: int | None = None):
        cache = clip_cache(models_dir)
        if cache is None:
            raise RuntimeError("The AI model files are missing.")
        os.environ["HF_HUB_OFFLINE"] = "1"  # never reach out to the internet
        os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
        from fastembed import ImageEmbedding, TextEmbedding

        kw = {"cache_dir": str(cache), "threads": threads, "local_files_only": True}
        self.img = ImageEmbedding(CLIP_VISION, **kw)
        self.txt = TextEmbedding(CLIP_TEXT, **kw)
        self._prompts = [(g, p) for g, ps in GROUPS.items() for p in ps]
        self.prompt_emb = self.embed_texts([p for _, p in self._prompts])
        self.prompt_groups = np.array([g for g, _ in self._prompts])
        self.tag_emb = self.embed_texts([f"a photo of {t}" for t in TAGS])
        self.base_emb = self.embed_texts(["a photo", "an image", "a picture"])

    # -- embeddings --------------------------------------------------------
    @staticmethod
    def _norm(a) -> np.ndarray:
        a = np.asarray(a, dtype=np.float32)
        return a / np.maximum(np.linalg.norm(a, axis=-1, keepdims=True), 1e-8)

    def embed_texts(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, DIM), dtype=np.float32)
        return self._norm(np.stack(list(self.txt.embed(texts))))

    def embed_images(self, images) -> np.ndarray:
        if not images:
            return np.zeros((0, DIM), dtype=np.float32)
        return self._norm(np.stack(list(self.img.embed(images, batch_size=len(images)))))

    # -- decisions ---------------------------------------------------------
    def classify(self, emb: np.ndarray, has_camera_exif: bool, width: int | None = None,
                 height: int | None = None, faces: int = 0) -> tuple[dict[str, float], list[tuple[str, float]]]:
        """Group probabilities (memory/screenshot/meme/document_photo) and scene tags.

        Camera EXIF means a camera took it (not a screenshot/meme); a 4:3 or square shape is a
        camera shape (screens are long); visible faces point to a real memory.
        """
        logits = LOGIT_SCALE * (self.prompt_emb @ emb)
        if has_camera_exif:
            logits = np.where(np.isin(self.prompt_groups, ["screenshot", "meme"]), -1e9, logits)
        if width and height:
            r = max(width, height) / max(1, min(width, height))
            if r < 1.55:
                logits = np.where(self.prompt_groups == "screenshot", logits + np.log(0.15), logits)
        if faces:
            logits = np.where(self.prompt_groups != "memory", logits + np.log(0.6), logits)
        p = np.exp(logits - logits.max())
        p /= p.sum()
        probs = {g: float(p[self.prompt_groups == g].sum()) for g in GROUPS}
        return probs, self.tags(emb)

    def tags(self, emb: np.ndarray, top: int = 4) -> list[tuple[str, float]]:
        sims = self.tag_emb @ emb
        base = float((self.base_emb @ emb).max())
        order = np.argsort(-sims)[: top + 2]
        best = float(sims[order[0]]) - base
        out = []
        for i in order:
            margin = float(sims[i]) - base
            need = 0.035 if TAGS[i] in STRICT_TAGS else 0.015
            if margin >= need and margin >= best - 0.03:
                out.append((TAGS[i], round(margin, 4)))
        return out[:top]


_SHARED: dict[str, Clip] = {}
_SHARED_LOCK = threading.Lock()


def get_clip(models_dir) -> Clip:
    """One shared Clip per models folder (loading takes a few seconds). Raises if models are missing."""
    key = str(clip_cache(models_dir))
    with _SHARED_LOCK:
        if key not in _SHARED:
            _SHARED[key] = Clip(models_dir)
        return _SHARED[key]


def vec_to_blob(v) -> bytes:
    return np.asarray(v, dtype=np.float16).tobytes()


def blob_to_vec(b: bytes) -> np.ndarray:
    return np.frombuffer(b, dtype=np.float16).astype(np.float32)


# ------------------------------------------------------------------ run ---
def run_ai(con: sqlite3.Connection, cfg, progress: Progress = None, cancel: Cancel = None,
           skip_areas=("Project data", "Code repos")) -> dict:
    """CLIP embeddings, scene tags, memory/screenshot/document guess and thumbnails for photos and videos."""
    from .imaging import load_image_ex, save_thumb
    from .media import configure_tools, kind_of
    from .previews import thumb_path

    progress = progress or (lambda *a: None)
    cancel = cancel or (lambda: False)
    configure_tools(cfg.models_dir)
    q = ",".join("?" * len(skip_areas)) or "''"
    rows = con.execute(f"""SELECT f.id, f.name, f.kind, f.rel, f.mtime, f.area, f.area_by, f.camera, f.width,
        f.height, r.path AS rp FROM files f JOIN roots r ON r.id=f.root_id
        WHERE r.online=1 AND f.clip_state=0 AND f.cloud=0 AND f.kind IN ('Photos','Videos')
          AND f.size >= {MIN_SIZE} AND coalesce(f.area,'') NOT IN ({q})
        ORDER BY CASE f.area WHEN 'Personal' THEN 0 WHEN 'Photo library' THEN 0 WHEN 'Unsorted' THEN 1
                 WHEN 'Telegram' THEN 2 ELSE 3 END, f.kind='Videos', f.mtime DESC""",
                       tuple(skip_areas)).fetchall()
    total = len(rows)
    step = "Looking at photos"
    progress(0, total, step)
    if not rows:
        return {"looked_at": 0}
    if clip_cache(cfg.models_dir) is None:
        return {"looked_at": 0, "skipped": total, "error": "AI model files are missing"}
    clip = get_clip(cfg.models_dir)
    res: dict = defaultdict(int)
    done = 0
    for i in range(0, total, BATCH):
        batch = rows[i:i + BATCH]
        imgs, keep, failed = [], [], []
        for r in batch:
            path = os.path.join(r["rp"], r["rel"].replace("/", os.sep))
            k = "video" if r["kind"] == "Videos" else kind_of(r["name"])
            im, why = load_image_ex(path, k, max_side=448)
            if im is None:
                failed.append((why or "unreadable", r["id"]))
                if why in ("no ffmpeg", "no raw support", "no heif support"):
                    res["no_decoder"] += 1  # a missing tool, not a broken file
                else:
                    res["unreadable"] += 1
                continue
            try:
                save_thumb(im, str(thumb_path(cfg, r["id"], r["mtime"])), 360)
            except OSError:
                pass
            imgs.append(im)
            keep.append(r)
        embs = clip.embed_images(imgs) if imgs else []
        con.execute("BEGIN IMMEDIATE")
        try:
            con.executemany("UPDATE files SET clip_state=-1, clip_err=? WHERE id=?", failed)
            for r, e in zip(keep, embs):
                probs, tags = clip.classify(e, bool(r["camera"]), r["width"], r["height"])
                group = max(probs, key=probs.get)
                con.execute("INSERT OR REPLACE INTO clip(file_id, vec) VALUES (?,?)", (r["id"], vec_to_blob(e)))
                con.execute("DELETE FROM tags WHERE file_id=? AND src='ai'", (r["id"],))
                for t in [t for t, _ in tags] + [GROUP_TAG.get(group, group)]:
                    con.execute("INSERT OR IGNORE INTO tags(file_id, tag, src) VALUES (?,?,'ai')", (r["id"], t))
                if r["area"] == "Unsorted" and r["area_by"] != "user" and group == "memory" and probs[group] > 0.6:
                    con.execute("UPDATE files SET area='Personal', project='', area_by='ai' WHERE id=?", (r["id"],))
                    res["moved_to_personal"] += 1
                con.execute("UPDATE files SET clip_state=1, clip_err=NULL WHERE id=?", (r["id"],))
                res["looked_at"] += 1
            con.execute("COMMIT")
        except BaseException:
            con.execute("ROLLBACK")
            raise
        done += len(batch)
        progress(done, total, step)
        if cancel():
            res["cancelled"] = True
            break
    return dict(res)
