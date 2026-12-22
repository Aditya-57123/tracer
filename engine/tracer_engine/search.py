"""Search: query parser, filters (WHERE builder), hybrid ranking, CLIP "photos by meaning", suggest.

Everything here only reads the index (SQLite). Nothing leaves the computer.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable

KINDS = ("Photos", "Videos", "Documents", "Archives", "Audio", "Design files", "Code & data",
         "Keys & certificates", "Installers", "DICOM scans", "Web pages & emails", "Other")
CODE_KIND = "Code & data"
MODES = ("all", "names", "text", "photos")
FROM = "FROM files f JOIN roots r ON r.id = f.root_id"
FILE_COLS = ("f.id, f.name, f.ext, f.kind, f.size, f.mtime, f.date, f.date_src, f.area, f.project, f.folder, "
             "f.cloud, f.dup, f.text_state, f.ocr_state, f.clip_state, r.label AS source, r.online")
LIST_COLS = {"area": "f.area", "project": "f.project", "kind": "f.kind", "source": "r.label", "ext": "f.ext",
             "year": "f.year"}
SORTS = {"date": "f.date DESC, f.id DESC", "date_asc": "f.date ASC, f.id ASC", "size": "f.size DESC, f.id DESC",
         "name": "f.name COLLATE NOCASE, f.id", "recent": "f.mtime DESC, f.id DESC"}

# type:xxx -> kind (anything else is an extension, e.g. type:pdf -> .pdf)
TYPE_KIND = {}
for _k, _words in {
    "Photos": "photo photos image images picture pictures pic pics img imgs",
    "Videos": "video videos movie movies film films",
    "Documents": "doc docs document documents",
    "Archives": "archive archives",
    "Audio": "audio music sound sounds song songs",
    "Design files": "design designs",
    "Code & data": "code data",
    "Keys & certificates": "key keys cert certs certificate certificates secret secrets",
    "Installers": "installer installers setup",
    "DICOM scans": "dicom",
    "Web pages & emails": "web webpage webpages email emails mail",
    "Other": "other",
}.items():
    for _w in _words.split():
        TYPE_KIND[_w] = _k
EXT_ALIASES = {"jpg": ["jpg", "jpeg"], "jpeg": ["jpg", "jpeg"], "tif": ["tif", "tiff"], "tiff": ["tif", "tiff"],
               "htm": ["htm", "html"], "html": ["htm", "html"], "yml": ["yml", "yaml"], "yaml": ["yml", "yaml"],
               "mpg": ["mpg", "mpeg"], "mpeg": ["mpg", "mpeg"]}
BM25_MAX_ROWS = 30_000
MAX_Q = 1000        # characters of search text looked at
MAX_TERMS = 16      # words / phrases that must all match
FUZZY_MAX_LEN = 40  # typo matching only for word-sized terms
SIZE_MAX = 2**62
THUMB_KINDS = {"Photos", "Videos"}
THUMB_EXT = {".pdf", ".svg", ".docx", ".pptx", ".xlsx", ".odt", ".odp", ".ods", ".docm", ".pptm", ".xlsm",
             ".txt", ".md", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".log", ".ini", ".eml",
             ".html", ".htm", ".mhtml", ".zip", ".psd"}


def human(n: float | None) -> str:
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} TB"


# ------------------------------------------------------------------ parser --
@dataclass
class Term:
    text: str
    phrase: bool = False


@dataclass
class ParsedQuery:
    words: list[str] = field(default_factory=list)
    phrases: list[str] = field(default_factory=list)
    kinds: list[str] = field(default_factory=list)
    exts: list[str] = field(default_factory=list)
    areas: list[str] = field(default_factory=list)
    projects: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    years: list[int] = field(default_factory=list)
    drives: list[str] = field(default_factory=list)
    before: str | None = None
    after: str | None = None
    size_min: int | None = None
    size_max: int | None = None

    @property
    def terms(self) -> list[Term]:
        return [Term(w) for w in self.words] + [Term(p, True) for p in self.phrases]

    @property
    def text(self) -> str:
        """The free text (words and phrases), e.g. for CLIP."""
        return " ".join(self.words + self.phrases).strip()

    @property
    def has_operators(self) -> bool:
        return bool(self.kinds or self.exts or self.areas or self.projects or self.tags or self.years
                    or self.drives or self.before or self.after or self.size_min is not None
                    or self.size_max is not None)


_TOKEN = re.compile(r'(?P<key>[A-Za-z]+)(?P<op>:|>=|<=|>|<)(?:"(?P<qv>[^"]*)"?|(?P<v>[^\s"]*))'
                    r'|"(?P<ph>[^"]*)"?'
                    r'|(?P<w>[^\s"]+)')
_DATE = re.compile(r"^\d{4}(-\d{1,2}(-\d{1,2})?)?$")
_SIZE = re.compile(r"^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb|t|tb)?$", re.I)
_UNITS = {"b": 1, "k": 1e3, "kb": 1e3, "m": 1e6, "mb": 1e6, "g": 1e9, "gb": 1e9, "t": 1e12, "tb": 1e12}
_WORDCH = re.compile(r"[^\W_]+")


def _size(v: str) -> int | None:
    m = _SIZE.match(v.strip())
    if not m:
        return None
    n = float(m.group(1)) * _UNITS[(m.group(2) or "mb").lower()]
    return int(min(n, SIZE_MAX)) if n == n else None


def _number(v: str) -> float | None:
    """A finite number from a query parameter (None for '', 'abc', 'nan', 'inf')."""
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x and abs(x) != float("inf") else None


def _norm_date(v: str) -> str:
    parts = v.split("-")
    return "-".join([parts[0]] + [p.zfill(2) for p in parts[1:]])


def _add_words(pq: ParsedQuery, text: str) -> None:
    for w in text.split():
        if _WORDCH.search(w):
            pq.words.append(w)


def parse_query(q: str | None) -> ParsedQuery:
    """Split the search text into free words, "phrases" and operators (case-insensitive keys)."""
    pq = ParsedQuery()
    for m in _TOKEN.finditer((q or "")[:MAX_Q]):
        if m.group("ph") is not None:
            if m.group("ph").strip():
                pq.phrases.append(m.group("ph").strip())
            continue
        if m.group("w") is not None:
            _add_words(pq, m.group("w"))
            continue
        key, op = m.group("key").lower(), m.group("op")
        val = (m.group("qv") if m.group("qv") is not None else m.group("v") or "").strip()
        if key == "size" and op == ":" and val[:1] in "<>" and val:
            op, val = (val[:2], val[2:]) if val[:2] in (">=", "<=") else (val[:1], val[1:])
        if op != ":":
            n = _size(val) if key == "size" else None
            if n is None:
                _add_words(pq, m.group(0))
            elif op.startswith(">"):
                pq.size_min = n
            else:
                pq.size_max = n
            continue
        if not val:
            continue  # "type:" while typing
        lv = val.lower()
        if key == "type":
            kind = TYPE_KIND.get(lv) or next((k for k in KINDS if k.lower() == lv), None)
            if kind:
                pq.kinds.append(kind)
            else:
                e = lv.lstrip(".")
                pq.exts.extend("." + x for x in EXT_ALIASES.get(e, [e]))
        elif key == "ext":
            e = lv.lstrip(".")
            pq.exts.extend("." + x for x in EXT_ALIASES.get(e, [e]))
        elif key in ("in", "area"):
            pq.areas.append(val)
        elif key == "project":
            pq.projects.append(val)
        elif key == "tag":
            pq.tags.append(val)
        elif key in ("drive", "source"):
            pq.drives.append(val)
        elif key == "year":
            rng = re.match(r"^(\d{4})(?:-|\.\.)(\d{4})$", val)
            if rng:
                a, b = sorted((int(rng.group(1)), int(rng.group(2))))
                pq.years.extend(range(a, min(b, a + 200) + 1))
            elif re.match(r"^\d{4}$", val):
                pq.years.append(int(val))
            else:
                _add_words(pq, m.group(0))
        elif key in ("before", "after"):
            if _DATE.match(val):
                setattr(pq, key, _norm_date(val))
            else:
                _add_words(pq, m.group(0))
        else:  # unknown foo:bar -> plain words
            _add_words(pq, f"{m.group('key')} {val}")
    return pq


# ------------------------------------------------------------ fts helpers --
def _q(s: str) -> str:
    return '"' + s.replace('"', '""') + '"'


def words_expr(t: Term) -> str | None:
    """fts_words expression for one term: prefix match on its last token (phrases: exact)."""
    toks = _WORDCH.findall(t.text)
    if not toks:
        return None
    return _q(" ".join(toks)) + ("" if t.phrase else "*")


def tri_expr(t: Term) -> str | None:
    """fts_tri expression (substring match) for one term; trigram needs 3+ characters."""
    s = t.text.strip()
    return _q(s) if len(s) >= 3 else None


def scoped(expr: str, cols: str | None) -> str:
    if not cols:
        return expr
    return f"{{{cols}}} : ({expr})" if " " in cols else f"{cols} : ({expr})"


def _trigrams(s: str) -> set[str]:
    s = "  " + s.lower() + " "
    return {s[i:i + 3] for i in range(len(s) - 2)}


def similarity(a: str, b: str) -> float:
    """Trigram similarity (like pg_trgm): |A and B| / |A or B| with word padding."""
    ta, tb = _trigrams(a), _trigrams(b)
    return len(ta & tb) / len(ta | tb) if ta and tb else 0.0


def fuzzy_names(con, term: str, limit: int = 2000, min_sim: float = 0.3) -> dict[int, float]:
    """Typo-tolerant match: files whose name (or, a little weaker, a folder above them) has a word with
    trigram similarity >= min_sim. "projetc" finds files in a "Projects" folder; "radoikit" finds "RadioKit"."""
    t = term.lower().strip()
    if len(t) > FUZZY_MAX_LEN:
        return {}
    grams = sorted({t[i:i + 3] for i in range(len(t) - 2)})
    if not grams:
        return {}
    expr = "{name path} : (" + " OR ".join(_q(g) for g in grams) + ")"
    try:
        rows = con.execute("SELECT f.id, f.name, f.folder FROM files f WHERE f.id IN (SELECT rowid FROM fts_tri "
                           "WHERE fts_tri MATCH ? ORDER BY rank LIMIT ?)", (expr, limit)).fetchall()
    except Exception:
        return {}
    out = {}
    folder_sim: dict[str, float] = {}
    for r in rows:
        name = r[1] or ""
        stem = os.path.splitext(name)[0]
        cands = set(_WORDCH.findall(stem)) | {stem}
        best = max((similarity(t, c) for c in cands if c), default=0.0)
        fo = r[2] or ""
        if fo not in folder_sim:
            words = {w for part in fo.split("/") for w in (_WORDCH.findall(part) + [part]) if w}
            folder_sim[fo] = 0.9 * max((similarity(t, w) for w in words), default=0.0)
        best = max(best, folder_sim[fo])
        if best >= min_sim:
            out[int(r[0])] = best
    return out


# ------------------------------------------------------------------ CLIP --
class Semantic:
    """'Photos by meaning' with the local CLIP text model; vectors cached as a numpy matrix."""

    def __init__(self, cfg):
        self.cfg = cfg
        self._clip = None
        self._mat = None
        self._ids = None
        self._stamp = None
        self._checked = 0.0
        self._lock = threading.Lock()
        self._loading = False
        self.error: str | None = None

    def models_available(self) -> bool:
        try:
            from . import ai

            return bool(ai.models_available(self.cfg))
        except Exception:
            return False

    @property
    def loaded(self) -> bool:
        return self._clip is not None

    def _load_clip(self):
        if self._clip is None:
            from . import ai

            get = getattr(ai, "get_clip", None)  # shared with the AI job when available
            self._clip = get(self.cfg.models_dir) if get else ai.Clip(self.cfg.models_dir)
        return self._clip

    def warm_async(self) -> None:
        """Load the text model in the background (so the first palette query stays fast)."""
        if self._clip is not None or self._loading or not self.models_available():
            return
        with _SEM_LOCK:  # two palette keystrokes at once must not start two loads
            if self._loading:
                return
            self._loading = True

        def work():
            try:
                with self._lock:
                    self._load_clip()
            except Exception as e:  # pragma: no cover - depends on models
                self.error = str(e)
            finally:
                self._loading = False

        threading.Thread(target=work, daemon=True).start()

    def _matrix(self, con):
        import numpy as np

        now = time.monotonic()
        if self._mat is None or now - self._checked > 5:
            stamp = tuple(con.execute("SELECT count(*), coalesce(max(file_id), 0) FROM clip").fetchone())
            self._checked = now
            if stamp != self._stamp or self._mat is None:
                rows = con.execute("SELECT file_id, vec FROM clip").fetchall()
                if rows:
                    self._ids = np.array([r[0] for r in rows], dtype=np.int64)
                    self._mat = np.stack([np.frombuffer(r[1], dtype=np.float16) for r in rows]).astype(np.float32)
                else:
                    self._ids, self._mat = np.zeros(0, dtype=np.int64), np.zeros((0, 512), dtype=np.float32)
                self._stamp = stamp
        return self._ids, self._mat

    def has_vectors(self, con) -> bool:
        try:
            return con.execute("SELECT 1 FROM clip LIMIT 1").fetchone() is not None
        except Exception:
            return False

    def search(self, con, text: str, top: int = 600, margin: float = 0.05) -> list[tuple[int, float]]:
        """[(file id, similarity)] best first. Keeps photos that stand out from the whole library
        (similarity >= mean + 2 std) and are close to the best match (>= best - margin), at most `top`."""
        import numpy as np

        with self._lock:
            ids, mat = self._matrix(con)
            if not len(ids):
                return []
            e = np.asarray(self._load_clip().embed_texts([f"a photo of {text}"])[0], dtype=np.float32)
            sims = mat @ e
            k = min(top, len(sims))
            idx = np.argpartition(-sims, k - 1)[:k] if k < len(sims) else np.arange(len(sims))
            idx = idx[np.argsort(-sims[idx])]
            best = float(sims[idx[0]])
            floor = best - margin
            if len(sims) >= 50:  # relative to the library: only clear stand-outs
                floor = max(floor, float(sims.mean() + 2 * sims.std()))
            floor = min(floor, best)
            return [(int(ids[i]), float(sims[i])) for i in idx if sims[i] >= floor]


_SEMANTIC: dict[str, Semantic] = {}
_SEM_LOCK = threading.Lock()


def get_semantic(cfg) -> Semantic:
    key = str(getattr(cfg, "models_dir", ""))
    with _SEM_LOCK:
        if key not in _SEMANTIC:
            _SEMANTIC[key] = Semantic(cfg)
        return _SEMANTIC[key]


# --------------------------------------------------------------- filters --
def _params(params) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    if params is None:
        return out
    if hasattr(params, "multi_items"):
        for k, v in params.multi_items():
            out.setdefault(k, []).append(v)
        return out
    for k, v in dict(params).items():
        if v is None:
            continue
        out[k] = [str(x) for x in v] if isinstance(v, (list, tuple)) else [str(v)]
    return out


def _fts_ids(con, table: str, expr: str) -> set[int]:
    try:
        return {r[0] for r in con.execute(f"SELECT rowid FROM {table} WHERE {table} MATCH ?", (expr,))}
    except Exception:  # an FTS syntax corner case: treat as no match
        return set()


def _like_escape(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class Filters:
    """Query parameters (+ the parsed search text) -> WHERE clause and parameters.

    `build(skip)` leaves one list facet out (for that facet's own counts). The text part (search
    terms, fuzzy fallback, CLIP) is computed once per request. Uses aliases f (files) and r (roots).
    """

    def __init__(self, params=None, con=None, *, semantic: Semantic | None = None, text: bool = True):
        self.p = _params(params)
        self.q = self.one("q").strip()[:MAX_Q]
        mode = self.one("mode") or "all"
        self.mode = mode if mode in MODES else "all"
        if self.one("ai") == "1":  # old photovault flag
            self.mode = "photos"
        self.pq = parse_query(self.q)
        self.terms: list[Term] = self.pq.terms[:MAX_TERMS] if text and self.mode != "photos" else []
        self.fuzzy: dict[int, float] = {}
        self.order_ids: list[int] | None = None  # CLIP similarity order (mode=photos)
        self.sims: dict[int, float] = {}
        self.note: str | None = None
        self.word_hits = 0  # rows matched in fts_words (decides whether bm25 is worth computing)
        self.hit_count: int | None = None
        self._text_cl: list[str] = []
        self._text_ps: list[Any] = []
        self._op_cl, self._op_ps = self._operators()
        if text:
            self._build_text(con, semantic)

    # helpers
    def one(self, key: str, default: str = "") -> str:
        v = self.p.get(key)
        return v[0] if v else default

    def many(self, key: str) -> list[str]:
        return [v for v in self.p.get(key, []) if v != ""]

    def _operators(self) -> tuple[list[str], list[Any]]:
        pq, cl, ps = self.pq, [], []
        if pq.kinds or pq.exts:
            parts = []
            if pq.kinds:
                parts.append(f"f.kind IN ({','.join('?' * len(pq.kinds))})")
                ps += pq.kinds
            if pq.exts:
                parts.append(f"f.ext IN ({','.join('?' * len(pq.exts))})")
                ps += pq.exts
            cl.append("(" + " OR ".join(parts) + ")")
        for vals, col in ((pq.areas, "f.area"), (pq.projects, "f.project")):
            if vals:
                cl.append(f"{col} COLLATE NOCASE IN ({','.join('?' * len(vals))})")
                ps += vals
        for t in pq.tags:
            cl.append("f.id IN (SELECT file_id FROM tags WHERE tag = ? COLLATE NOCASE)")
            ps.append(t)
        if pq.years:
            cl.append(f"f.year IN ({','.join('?' * len(pq.years))})")
            ps += pq.years
        if pq.before:
            cl.append("f.date < ?")
            ps.append(pq.before)
        if pq.after:  # strictly after the whole period: after:2023 -> 2024-01-01 onwards
            cl.append("f.date > ?")
            ps.append(pq.after + "~")
        if pq.size_min is not None:
            cl.append("f.size >= ?")
            ps.append(pq.size_min)
        if pq.size_max is not None:
            cl.append("f.size <= ?")
            ps.append(pq.size_max)
        if pq.drives:
            parts = []
            for d in pq.drives:
                if re.match(r"^[A-Za-z]:?$", d):
                    parts.append("r.path LIKE ?")
                    ps.append(d[0].upper() + ":%")
                else:
                    parts.append("r.label = ? COLLATE NOCASE")
                    ps.append(d)
            cl.append("(" + " OR ".join(parts) + ")")
        return cl, ps

    def _words_scope(self) -> str | None:
        return {"names": "name path", "text": "body"}.get(self.mode)

    def _build_text(self, con, semantic: Semantic | None) -> None:
        if self.mode == "photos":
            text = self.pq.text
            if not text:
                self._text_cl.append("f.kind IN ('Photos', 'Videos')")
                return
            hits: list[tuple[int, float]] = []
            if semantic is None or con is None:
                self.note = "photo search by meaning is not available"
            else:
                try:
                    if not semantic.models_available():
                        self.note = "AI models are not installed"
                    else:
                        hits = semantic.search(con, text)
                except Exception as e:
                    self.note = f"photo search by meaning is not available ({e})"
            self.order_ids = [i for i, _ in hits]
            self.sims = dict(hits)
            self.restrict(self.order_ids)
            return
        scope = self._words_scope()
        if con is not None:
            self._resolve_terms(con, scope)
            return
        for t in self.terms:  # no connection: plain SQL subqueries (no typo fallback)
            we = words_expr(t)
            te = tri_expr(t) if self.mode != "text" else None
            parts, ps = [], []
            if we:
                parts.append("f.id IN (SELECT rowid FROM fts_words WHERE fts_words MATCH ?)")
                ps.append(scoped(we, scope))
            if te:
                parts.append("f.id IN (SELECT rowid FROM fts_tri WHERE fts_tri MATCH ?)")
                ps.append(te)
            if parts:
                self._text_cl.append("(" + " OR ".join(parts) + ")")
                self._text_ps += ps

    def _resolve_terms(self, con, scope: str | None) -> None:
        """Each term matches by word prefix (fts_words) or substring (fts_tri); all terms must match.

        The ids are found once here and passed to SQL as one JSON parameter (much faster than OR-ed FTS
        subqueries, which SQLite runs twice). A term with no hit at all falls back to typo matching on names.
        """
        hit_sets: list[set[int]] = []
        self.word_hits = 0
        running: set[int] | None = None
        for t in self.terms:
            if running is not None and not running:
                break  # nothing can match any more: don't look up the remaining terms
            we = words_expr(t)
            te = tri_expr(t) if self.mode != "text" else None
            if not we and not te:
                continue
            ids: set[int] = set()
            if we:
                w = _fts_ids(con, "fts_words", scoped(we, scope))
                self.word_hits += len(w)
                ids |= w
            if te:
                ids |= _fts_ids(con, "fts_tri", te)
            if not ids and self.mode in ("all", "names") and not t.phrase and len(t.text) >= 4:
                sims = fuzzy_names(con, t.text)
                for i, sim in sims.items():
                    self.fuzzy[i] = max(self.fuzzy.get(i, 0.0), sim)
                ids = set(sims)
            hit_sets.append(ids)
            running = ids if running is None else running & ids
        if not hit_sets:
            return
        hits = set.intersection(*hit_sets) if len(hit_sets) > 1 else hit_sets[0]
        self.hit_count = len(hits)
        if not hits:
            self._text_cl.append("0")
        else:
            self._text_cl.append("f.id IN (SELECT value FROM json_each(?))")
            self._text_ps.append(json.dumps(sorted(hits)))

    @staticmethod
    def _exists(con, wq: str | None, tq: str | None) -> bool:
        try:
            if wq and con.execute("SELECT 1 FROM fts_words WHERE fts_words MATCH ? LIMIT 1", (wq,)).fetchone():
                return True
            if tq and con.execute("SELECT 1 FROM fts_tri WHERE fts_tri MATCH ? LIMIT 1", (tq,)).fetchone():
                return True
        except Exception:
            return True  # don't fall back on an FTS error
        return False

    def restrict(self, ids: Iterable[int]) -> None:
        ids = [int(i) for i in ids]
        self._text_cl.append(f"f.id IN ({','.join(map(str, ids))})" if ids else "0")

    @property
    def code_hidden(self) -> bool:
        return not (self.one("code") == "1" or self.many("kind") or self.many("ext")
                    or self.pq.kinds or self.pq.exts)

    def build(self, skip: str = "") -> tuple[str, list[Any]]:
        cl: list[str] = []
        ps: list[Any] = []
        for key, col in LIST_COLS.items():
            vals = self.many(key)
            if key == "year":
                vals = [int(v) for v in (x.strip() for x in vals) if re.fullmatch(r"-?\d{1,6}", v)]
            elif key == "ext":  # accept "pdf" as well as ".pdf"
                vals = [("" if v.startswith(".") else ".") + v.lower() for v in (x.strip() for x in vals) if v]
            if vals and key != skip:
                cl.append(f"{col} IN ({','.join('?' * len(vals))})")
                ps.extend(vals)
        tags = self.many("tag")
        if tags and skip != "tag":
            cl.append(f"f.id IN (SELECT file_id FROM tags WHERE tag IN ({','.join('?' * len(tags))}))")
            ps.extend(tags)
        month = self.one("month")
        if re.match(r"^\d{4}-\d{1,2}$", month):
            y, m = month.split("-")
            cl.append("f.year = ? AND f.month = ?")
            ps += [int(y), int(m)]
        for key, op in (("from", ">="), ("to", "<=")):
            v = self.one(key)
            if v and _DATE.match(v):
                cl.append(f"f.date {op} ?")
                ps.append(_norm_date(v) + ("~" if op == "<=" and v.count("-") < 2 else ""))
        if self.one("dup") == "1":
            cl.append("f.dup != 0")
        for key, op in (("min_mb", ">="), ("max_mb", "<=")):
            v = _number(self.one(key))
            if v is not None:
                cl.append(f"f.size {op} ?")
                ps.append(int(max(-1.0, min(v * 1e6, float(SIZE_MAX)))))
        fo = self.one("folder").strip("/")
        if fo:
            cl.append("(f.folder = ? OR f.folder LIKE ? ESCAPE '\\')")
            ps += [fo, _like_escape(fo) + "/%"]
        if self.one("path"):
            cl.append("(f.folder LIKE ? ESCAPE '\\' OR f.name LIKE ? ESCAPE '\\')")
            ps += ["%" + _like_escape(self.one("path")) + "%"] * 2
        if self.code_hidden:
            cl.append("f.kind IS NOT 'Code & data'")
        cl += self._op_cl
        ps += self._op_ps
        cl += self._text_cl
        ps += self._text_ps
        return (("WHERE " + " AND ".join(cl)) if cl else ""), ps

    @property
    def where(self) -> str:
        return self.build()[0]

    @property
    def ps(self) -> list[Any]:
        return self.build()[1]

    def and_(self, where: str) -> str:
        """Glue for appending a condition after `where`."""
        return " AND " if where else " WHERE "

    # ranking
    def rank_sql(self) -> tuple[str, list[Any], str, list[Any]]:
        """(score expression, its params, extra JOIN, its params) for sort=relevance."""
        sel: list[str] = []
        sps: list[Any] = []
        if self.mode != "text":
            for t in self.terms:
                s = t.text.lower()
                sel.append("(CASE WHEN instr(lower(f.name), ?) = 1 THEN 60 WHEN instr(lower(f.name), ?) > 0 "
                           "THEN 50 ELSE 0 END)")
                sel.append("(instr(lower(coalesce(f.folder, '')), ?) > 0) * 8")
                sps += [s, s, s]
        join, jps = "", []
        exprs = [e for e in (words_expr(t) for t in self.terms) if e]
        if exprs and self.word_hits <= BM25_MAX_ROWS:  # beyond that, bm25 costs more than it tells
            join = ("LEFT JOIN (SELECT rowid AS rid, bm25(fts_words, 10.0, 4.0, 1.0) AS b FROM fts_words "
                    "WHERE fts_words MATCH ?) w ON w.rid = f.id")
            jps.append(scoped(" OR ".join(exprs), self._words_scope()))
            sel.append("-coalesce(w.b, 0)")
        if self.fuzzy:
            vals = ",".join(f"({int(i)},{s:.4f})" for i, s in self.fuzzy.items())
            join += f" LEFT JOIN (SELECT column1 AS fid, column2 AS sim FROM (VALUES {vals})) fz ON fz.fid = f.id"
            sel.append("coalesce(fz.sim, 0) * 60")
        sel.append("3.0 / (1.0 + max(0, ? - coalesce(f.mtime, 0)) / 31536000.0)")
        sps.append(time.time())
        return " + ".join(sel), sps, join, jps


# -------------------------------------------------------------- results --
def _thumb_exists(cfg, fid: int, mtime) -> bool:
    if cfg is None:
        return False
    try:
        from . import previews

        return os.path.exists(previews.thumb_path(cfg, fid, mtime))
    except Exception:
        return False


def _is_secret(name: str) -> bool:
    try:
        from . import rules

        if rules.is_secret(name):
            return True
    except Exception:
        pass
    try:
        from . import previews

        return bool(previews.is_secret(name))
    except Exception:
        return False


def tags_for(con, ids: list[int]) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = defaultdict(list)
    for i in range(0, len(ids), 900):
        ch = ids[i:i + 900]
        for t in con.execute(f"SELECT file_id, tag, src FROM tags WHERE file_id IN ({','.join('?' * len(ch))}) "
                             "ORDER BY src = 'user' DESC, tag", ch):
            out[t[0]].append({"t": t[1], "u": t[2] == "user"})
    return out


def file_json(con, cfg, rows) -> list[dict]:
    """Rows selected with FILE_COLS -> the SPEC's File objects."""
    rows = list(rows)
    tags = tags_for(con, [r["id"] for r in rows])
    out = []
    for r in rows:
        keys = r.keys()
        online, cloud = bool(r["online"]), bool(r["cloud"])
        ext = (r["ext"] or "").lower()
        has_thumb = _thumb_exists(cfg, r["id"], r["mtime"]) or (
            online and not cloud and (r["kind"] in THUMB_KINDS or ext in THUMB_EXT))
        out.append({
            "id": r["id"], "name": r["name"], "ext": r["ext"], "kind": r["kind"], "size": r["size"] or 0,
            "hsize": human(r["size"]), "date": r["date"], "date_src": r["date_src"], "area": r["area"],
            "project": r["project"] or "", "folder": r["folder"] or "", "source": r["source"], "online": online,
            "cloud": cloud, "dup": r["dup"] or 0, "tags": tags.get(r["id"], []),
            "has_text": (r["text_state"] == 1) or ("ocr_state" in keys and r["ocr_state"] == 1),
            "has_thumb": bool(has_thumb), "mtime": r["mtime"],
        })
    return out


def search_files(con, cfg, f: Filters, sort: str = "", offset: int = 0, limit: int = 120
                 ) -> tuple[int, list[dict]]:
    """(total, File list) for /api/files."""
    where, ps = f.build()
    offset, limit = max(0, min(int(offset), 10**9)), max(1, min(int(limit), 500))
    total = con.execute(f"SELECT count(*) {FROM} {where}", ps).fetchone()[0]
    if not sort:
        sort = "relevance" if (f.terms or f.order_ids is not None) else "date"
    if sort == "relevance" and f.order_ids is not None:
        rows = con.execute(f"SELECT {FILE_COLS} {FROM} {where}", ps).fetchall()
        rank = {i: n for n, i in enumerate(f.order_ids)}
        rows = sorted(rows, key=lambda r: rank.get(r["id"], 1 << 30))[offset:offset + limit]
    elif sort == "relevance" and f.terms:
        sel, sps, join, jps = f.rank_sql()
        rows = con.execute(f"SELECT {FILE_COLS}, ({sel}) AS score {FROM} {join} {where} "
                           f"ORDER BY score DESC, f.mtime DESC, f.id DESC LIMIT ? OFFSET ?",
                           sps + jps + ps + [limit, offset]).fetchall()
    else:
        rows = con.execute(f"SELECT {FILE_COLS} {FROM} {where} ORDER BY {SORTS.get(sort, SORTS['date'])} "
                           f"LIMIT ? OFFSET ?", ps + [limit, offset]).fetchall()
    return total, file_json(con, cfg, rows)


# --------------------------------------------------------------- suggest --
class FacetValues:
    """Cached facet values with counts (area, project, kind, source, tag) and folders for the palette.

    Served stale while a background refresh runs, so the palette never waits for a full count.
    """

    TTL = 60.0

    def __init__(self):
        self._data: dict[str, tuple[float, dict]] = {}
        self._lock = threading.Lock()
        self._busy: set[str] = set()

    @staticmethod
    def compute(con) -> dict:
        """{"facets": [(key, value, n)], "folders": [(source, folder, folder.lower(), n)]}."""
        out = []
        for key, col in (("area", "f.area"), ("project", "f.project"), ("kind", "f.kind")):
            for v, n in con.execute(f"SELECT {col}, count(*) FROM files f WHERE {col} IS NOT NULL AND {col} != '' "
                                    f"GROUP BY {col}"):
                out.append((key, v, n))
        for v, n in con.execute("SELECT r.label, count(f.id) FROM roots r LEFT JOIN files f ON f.root_id = r.id "
                                "GROUP BY r.id"):
            out.append(("source", v, n))
        for v, n in con.execute("SELECT tag, count(*) FROM tags GROUP BY tag"):
            out.append(("tag", v, n))
        folders = [(src, fo, fo.lower(), n) for src, fo, n in con.execute(
            "SELECT r.label, f.folder, count(*) FROM files f JOIN roots r ON r.id = f.root_id "
            "WHERE f.kind IS NOT 'Code & data' AND f.folder IS NOT NULL AND f.folder != '' "
            "GROUP BY f.root_id, f.folder")]
        return {"facets": out, "folders": folders}

    def invalidate(self) -> None:
        with self._lock:
            for k, (t, d) in list(self._data.items()):
                self._data[k] = (0.0, d)

    def get(self, con, key: str, connect: Callable[[], Any] | None = None) -> dict:
        with self._lock:
            hit = self._data.get(key)
        if hit and time.monotonic() - hit[0] < self.TTL:
            return hit[1]
        if hit and connect is not None:  # stale: refresh in the background, answer now
            self._refresh_async(key, connect)
            return hit[1]
        data = self.compute(con)
        with self._lock:
            self._data[key] = (time.monotonic(), data)
        return data

    def warm(self, key: str, connect: Callable[[], Any]) -> None:
        """Count the values in the background (e.g. at startup)."""
        self._refresh_async(key, connect)

    def _refresh_async(self, key: str, connect: Callable[[], Any]) -> None:
        with self._lock:
            if key in self._busy:
                return
            self._busy.add(key)

        def work():
            try:
                con = connect()
                try:
                    data = self.compute(con)
                finally:
                    try:
                        con.close()
                    except Exception:
                        pass
                with self._lock:
                    self._data[key] = (time.monotonic(), data)
            except Exception:
                pass
            finally:
                with self._lock:
                    self._busy.discard(key)

        threading.Thread(target=work, daemon=True).start()


FACET_VALUES = FacetValues()


def _candidate_ids(con, sql: str, args: list) -> list[int]:
    try:
        return [r[0] for r in con.execute(sql, args)]
    except Exception:
        return []


def _suggest_files(con, cfg, pq: ParsedQuery, where: str, ps: list) -> list[dict]:
    terms = pq.terms
    main = max(terms, key=lambda t: len(t.text))
    cand: list[int] = []
    te, we = tri_expr(main), words_expr(main)
    if te:
        cand += _candidate_ids(con, "SELECT rowid FROM fts_tri WHERE fts_tri MATCH ? LIMIT 500",
                               [scoped(te, "name")])
        if len(cand) < 100:
            cand += _candidate_ids(con, "SELECT rowid FROM fts_tri WHERE fts_tri MATCH ? LIMIT 300", [te])
    if we and len(cand) < 500:
        cand += _candidate_ids(con, "SELECT rowid FROM fts_words WHERE fts_words MATCH ? LIMIT 300",
                               [scoped(we, "name")])
    fuzzy: dict[int, float] = {}
    if not cand and not main.phrase and len(main.text) >= 4:
        fuzzy = fuzzy_names(con, main.text, limit=400)
        cand = list(fuzzy)
    if not cand:
        return []
    cand = list(dict.fromkeys(cand))[:1200]
    rows = con.execute(f"SELECT {FILE_COLS} {FROM} {where}{' AND ' if where else ' WHERE '}"
                       f"f.id IN ({','.join(map(str, cand))})", ps).fetchall()
    now = time.time()
    others = [t.text.lower() for t in terms if t is not main]
    scored = []
    for r in rows:
        name, folder = (r["name"] or "").lower(), (r["folder"] or "").lower()
        if any(o not in name and o not in folder for o in others):
            continue
        s = fuzzy.get(r["id"], 0) * 60
        for t in terms:
            tl = t.text.lower()
            s += 60 if name.startswith(tl) else 50 if tl in name else 0
            s += 8 if tl in folder else 0
        s += 3.0 / (1.0 + max(0.0, now - (r["mtime"] or 0)) / 31536000.0)
        scored.append((s, r["mtime"] or 0, r))
    scored.sort(key=lambda x: (-x[0], -x[1]))
    return file_json(con, cfg, [r for _, _, r in scored[:8]])


def _suggest_folders(con, text: str, cache_key: str, connect=None) -> list[dict]:
    """Folders whose name contains the text, from the cached folder list: [{source, folder, n}] (n includes
    sub-folders)."""
    tl = text.lower().strip()
    if not tl:
        return []
    agg: dict[tuple[str, str], int] = defaultdict(int)
    starts: dict[tuple[str, str], bool] = {}
    for src, fo, low, n in FACET_VALUES.get(con, cache_key, connect)["folders"]:
        if tl not in low:
            continue
        segs, lsegs = fo.split("/"), low.split("/")
        for i, seg in enumerate(lsegs):
            if tl in seg:
                k = (src, "/".join(segs[:i + 1]))
                agg[k] += n
                starts[k] = seg.startswith(tl)
                break
    best = sorted(agg.items(), key=lambda kv: (not starts[kv[0]], -kv[1], len(kv[0][1])))[:5]
    return [{"source": s, "folder": fo, "n": n} for (s, fo), n in best]


def _suggest_facets(con, text: str, cache_key: str, connect=None) -> list[dict]:
    tl = text.lower().strip()
    if not tl:
        return []
    vals = FACET_VALUES.get(con, cache_key, connect)["facets"]
    order = {"area": 0, "project": 1, "kind": 2, "source": 3, "tag": 4}
    hits = [(k, v, n) for k, v, n in vals if v and tl in str(v).lower()]
    hits.sort(key=lambda x: (not str(x[1]).lower().startswith(tl), order.get(x[0], 9), -x[2]))
    return [{"key": k, "v": v, "n": n} for k, v, n in hits[:8]]


def _suggest_photos(con, cfg, text: str, semantic: Semantic | None, where: str, ps: list) -> list[dict]:
    if semantic is None or len(text) < 3:
        return []
    try:
        if not semantic.models_available() or not semantic.has_vectors(con):
            return []
        if not semantic.loaded:
            semantic.warm_async()  # next keystroke will have it
            return []
        hits = semantic.search(con, text, top=200)
        if not hits:
            return []
        ids = [i for i, _ in hits]
        rows = con.execute(f"SELECT {FILE_COLS} {FROM} {where}{' AND ' if where else ' WHERE '}"
                           f"f.id IN ({','.join(map(str, ids))})", ps).fetchall()
        rank = {i: n for n, i in enumerate(ids)}
        rows = sorted(rows, key=lambda r: rank.get(r["id"], 1 << 30))[:8]
        return file_json(con, cfg, rows)
    except Exception:
        return []


def suggest(con, cfg, q: str, semantic: Semantic | None = None, connect: Callable[[], Any] | None = None) -> dict:
    """Instant grouped results for the Ctrl+K palette: files, folders, facet values, photos by meaning."""
    out: dict[str, list] = {"files": [], "folders": [], "facets": [], "photos": []}
    q = (q or "").strip()[:MAX_Q]
    if not q:
        return out
    pq = parse_query(q)
    f = Filters({"q": q}, text=False)
    where, ps = f.build()
    if pq.terms:
        try:
            out["files"] = _suggest_files(con, cfg, pq, where, ps)
        except Exception:
            out["files"] = []
    elif pq.has_operators:  # only operators (e.g. "type:pdf"): the most recent matches
        try:
            rows = con.execute(f"SELECT {FILE_COLS} {FROM} {where} ORDER BY f.mtime DESC LIMIT 8", ps).fetchall()
            out["files"] = file_json(con, cfg, rows)
        except Exception:
            out["files"] = []
    key = str(getattr(cfg, "db_path", ""))
    try:
        if pq.terms:
            main = max(pq.terms, key=lambda t: len(t.text)).text
            out["folders"] = _suggest_folders(con, main, key, connect)
        out["facets"] = _suggest_facets(con, pq.text, key, connect)
    except Exception:
        pass
    if semantic is None and cfg is not None:
        semantic = get_semantic(cfg)
    out["photos"] = _suggest_photos(con, cfg, pq.text, semantic, where, ps)
    return out
