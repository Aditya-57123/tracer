"""Sorting rules: which area / project a file belongs to, what kind it is, and which files are secrets.

Rules are JSON: `rules/default.json` (generic, shipped with the app, also bundled as
`tracer_engine/rules_default.json`) merged with the user's own file (`<data dir>/rules.json`).

Merge: lists of named entries (`projects`, `office_groups`, `kinds`) merge by name/kind, the
user's entries first and winning; `areas` is a union; a key `<x>_extra` (for the regex keys
personal, family, deploy, secret, company) is OR-ed into the default; anything else in the
user file replaces the default value. A user entry `{"name": "X", "disabled": true}` removes X.

Regexes run against a normalised text: lower case, `_ - + .` turned into spaces.
Project / office-group entries take `match` (regex) and/or `keywords` (plain words).
"""
from __future__ import annotations

import copy
import json
import os
import re
import sys
from functools import lru_cache
from pathlib import Path

REGEX_KEYS = ("personal", "family", "deploy", "secret", "company")
NAMED_LISTS = {"projects": "name", "office_groups": "name", "kinds": "kind"}


def norm(name: str) -> str:
    return re.sub(r"[_\-+.‐-―]+", " ", name.lower())


# ------------------------------------------------------------------ loading ---
def _default_text() -> str:
    """default.json: the repo copy in dev, the bundled copy when frozen, else the package copy."""
    cands = []
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        cands.append(Path(sys._MEIPASS) / "rules" / "default.json")
    cands.append(Path(__file__).resolve().parent.parent.parent / "rules" / "default.json")
    for p in cands:
        try:
            return p.read_text(encoding="utf-8")
        except OSError:
            continue
    from importlib import resources

    return resources.files("tracer_engine").joinpath("rules_default.json").read_text(encoding="utf-8")


@lru_cache(maxsize=1)
def _default_json() -> str:
    return _default_text()


def default_rules_data() -> dict:
    return json.loads(_default_json())


def merge_rules(base: dict, user: dict | None) -> dict:
    out = copy.deepcopy(base)
    if not user:
        return out
    for key, val in user.items():
        if key.startswith("_"):
            continue
        if key in NAMED_LISTS and isinstance(val, list):
            k = NAMED_LISTS[key]
            mine = [e for e in val if isinstance(e, dict) and isinstance(e.get(k), str) and e.get(k)]
            names = {e[k] for e in mine}
            merged = [e for e in mine if not e.get("disabled")]
            merged += [e for e in out.get(key, []) if e.get(k) not in names]
            out[key] = merged
        elif key == "areas" and isinstance(val, list):
            out["areas"] = list(dict.fromkeys([a for a in val if isinstance(a, str)] + list(out.get("areas", []))))
        elif key.endswith("_extra") and key[:-6] in REGEX_KEYS:
            if val and isinstance(val, str):
                cur = out.get(key[:-6]) or ""
                out[key[:-6]] = f"{cur}|{val}" if cur else val
        elif isinstance(val, dict) and isinstance(out.get(key), dict):
            out[key] = {**out[key], **val}
        else:
            out[key] = val
    return out


MAX_TEXT = 400  # characters of folder/name text the regexes look at (bounds any slow pattern)


def regex_problem(pattern) -> str | None:
    """Why a user regex can't be used (None if it is fine): syntax errors, and nested repetition such
    as (a+)+ or (\\w+\\s?)* that can take forever on some file names (catastrophic backtracking)."""
    if not isinstance(pattern, str):
        return "must be text"
    if len(pattern) > 5000:
        return "is too long"
    try:
        tree = _sre_parse(pattern)
    except re.error as e:
        return str(e)
    except Exception as e:  # pragma: no cover - parser internals
        return str(e)
    if _nested_repeat(tree, False):
        return "has a repeated group that itself repeats, e.g. (a+)+; this can freeze the scan"
    return None


def _sre_parse(pattern: str):
    try:
        from re import _parser as sre_parse  # Python 3.11+
    except ImportError:  # pragma: no cover
        import sre_parse  # type: ignore
    re.compile(pattern)
    return sre_parse.parse(pattern)


def _nested_repeat(items, inside: bool) -> bool:
    try:
        from re import _constants as C  # Python 3.11+
    except ImportError:  # pragma: no cover
        import sre_constants as C  # type: ignore
    reps = {C.MAX_REPEAT, C.MIN_REPEAT}
    if hasattr(C, "POSSESSIVE_REPEAT"):
        reps.add(C.POSSESSIVE_REPEAT)
    for op, av in items:
        if op in reps:
            lo, hi, sub = av
            variable = hi is C.MAXREPEAT or hi > lo
            if inside and variable:
                return True  # a variable-length repeat inside another repeat
            if _nested_repeat(sub, inside or hi is C.MAXREPEAT or hi > 1):
                return True
        elif op == C.SUBPATTERN:
            if _nested_repeat(av[-1], inside):
                return True
        elif op == C.BRANCH:
            if any(_nested_repeat(b, inside) for b in av[1]):
                return True
        elif op in (C.ASSERT, C.ASSERT_NOT):
            if _nested_repeat(av[1], inside):
                return True
    return False


def _rx(pattern) -> re.Pattern | None:
    if not pattern or not isinstance(pattern, str) or regex_problem(pattern):
        return None
    return re.compile(pattern)


def _strs(v) -> list[str]:
    """A list of strings from a rules value (a single string counts as one; anything else is ignored)."""
    if isinstance(v, str):
        return [v]
    if isinstance(v, (list, tuple)):
        return [x for x in v if isinstance(x, str)]
    return []


def _entry_rx(e) -> re.Pattern | None:
    if not isinstance(e, dict):
        return None
    parts = []
    m = e.get("match")
    if m and isinstance(m, str) and not regex_problem(m):
        parts.append(m)
    for w in _strs(e.get("keywords")):
        w = norm(w).strip()
        if w:
            parts.append(r"\b" + r"\s*".join(re.escape(x) for x in w.split()))
    return re.compile("|".join(f"(?:{p})" for p in parts)) if parts else None


class Rules:
    """Compiled rules. Tolerant of a hand-edited rules file: values of the wrong shape are ignored."""

    def __init__(self, data: dict):
        self.data = data if isinstance(data, dict) else {}
        g = self.data.get
        self.areas: list[str] = _strs(g("areas"))
        self.area_folders = set(_strs(g("area_folders")))
        self.grouped = set(_strs(g("grouped_areas")))
        self.kind_folders = set(_strs(g("kind_folders")))
        self.dup_folders = set(_strs(g("duplicate_folders")))
        self.telegram_folders = set(_strs(g("telegram_folders")))
        self.library_markers = _strs(g("library_markers"))
        self.library_folders = set(_strs(g("library_folders")))
        self.old_backups = {x.lower() for x in _strs(g("old_backup_folders"))}
        wp = g("work_onedrive_prefix", "OneDrive - ")
        self.work_prefix = wp if isinstance(wp, str) and wp else None
        wf = g("work_onedrive_folders", {})
        self.work_folders: dict = {k: v for k, v in wf.items() if isinstance(k, str) and isinstance(v, str)} \
            if isinstance(wf, dict) else {}
        wd = g("work_onedrive_default", "Work OneDrive")
        self.work_default = wd if isinstance(wd, str) else "Work OneDrive"
        self.projects = [(e["name"], rx) for e in _dicts(g("projects"), "name") if (rx := _entry_rx(e))]
        self.office_groups = [(e["name"], rx) for e in _dicts(g("office_groups"), "name") if (rx := _entry_rx(e))]
        self.personal = _rx(g("personal"))
        self.family = _rx(g("family"))
        self.deploy = _rx(g("deploy"))
        self.secret = _rx(g("secret"))
        self.company = _rx(g("company"))
        self.code_names = {x.lower() for x in _strs(g("code_names"))}
        self.code_kinds = set(_strs(g("code_kinds")))
        try:
            self.code_min_image = int(g("code_min_image_bytes", 30000))
        except (TypeError, ValueError):
            self.code_min_image = 30000
        self.ext_kind: dict[str, str] = {}
        self.name_kind: dict[str, str] = {}
        for e in _dicts(g("kinds"), "kind"):  # earlier entries win
            for x in _strs(e.get("ext")):
                self.ext_kind.setdefault(x.lower(), e["kind"])
            for n in _strs(e.get("names")):
                self.name_kind.setdefault(n.lower(), e["kind"])
        self.key_ext = {x for x, k in self.ext_kind.items() if k == "Keys & certificates"}
        self.key_names = {n for n, k in self.name_kind.items() if k == "Keys & certificates"}

    def to_json(self) -> dict:
        return copy.deepcopy(self.data)

    # -- kinds / secrets ---------------------------------------------------
    def kind_label(self, name: str) -> str:
        low = name.lower()
        if low in self.name_kind:
            return self.name_kind[low]
        ext = os.path.splitext(low)[1]
        k = self.ext_kind.get(ext)
        if k:
            return k
        if low in self.code_names:
            return "Code & data"
        return "Other"

    def is_secret(self, name: str) -> bool:
        low = name.lower()
        ext = os.path.splitext(low)[1]
        if ext in self.key_ext or low in self.key_names or low.startswith(".env"):
            return True
        return bool(self.secret and self.secret.search(norm(name)[:MAX_TEXT]))

    def project_of(self, text: str) -> str | None:
        for n, rx in self.projects:
            if rx.search(text):
                return n
        return None

    # -- areas -------------------------------------------------------------
    def classify(self, parts: list[str], name: str, kind: str, root_kind: str = "folder",
                 drive_root: bool = False) -> tuple[str, str]:
        """(area, project) from where the file sits (`parts` = path below the root, file name last)."""
        folders = list(parts[:-1]) if parts and parts[-1] == name else list(parts)
        for i, p in enumerate(folders):
            if p in self.dup_folders:
                return "Duplicates", ""
            if p in self.area_folders:
                nxt = folders[i + 1] if i + 1 < len(folders) else ""
                proj = nxt if p in self.grouped and nxt and nxt not in self.kind_folders and not nxt.isdigit() else ""
                return p, proj
            if p in self.telegram_folders:
                return "Telegram", ""
        text = norm(" ".join(folders[-3:] + [name]))[-MAX_TEXT:]
        ext = os.path.splitext(name)[1].lower()
        if ext in self.key_ext or name.lower() in self.key_names or \
                (self.secret and self.secret.search(text) and kind in ("Documents", "Archives", "Other")):
            return "Keys & secrets", ""
        if root_kind == "code":
            top = folders[0] if folders else ""
            return "Code repos", (self.project_of(norm(top)[:MAX_TEXT]) or top)
        if root_kind == "library" and folders and folders[0] in self.library_folders:
            return "Photo library", folders[0]
        p = self.project_of(text)
        if p:
            return "Projects", p
        if (self.personal and self.personal.search(text)) or (self.family and self.family.search(text)):
            return "Personal", ""
        for g, rx in self.office_groups:
            if rx.search(text):
                return "Office", g
        if self.deploy and self.deploy.search(text):
            return "Deployment", ""
        if kind == "Installers":
            return "Software & installers", ""
        if self.company and self.company.search(text):
            return "Office", ""
        if drive_root and folders and folders[0].lower() in self.old_backups:
            return "Old backups", folders[0]
        if self.work_prefix and folders and folders[0].startswith(self.work_prefix):
            sub = next((self.work_folders[f] for f in folders[1:] if f in self.work_folders), "")
            return "Office", sub or self.work_default
        if kind == "Design files":
            return "Design & logos", ""
        return "Unsorted", ""


def _dicts(v, key: str) -> list[dict]:
    """Entries of a named list that have a text `key` (others are ignored)."""
    return [e for e in v if isinstance(e, dict) and isinstance(e.get(key), str) and e[key]] \
        if isinstance(v, list) else []


# ------------------------------------------------------------------ public ---
def load_user_rules(cfg) -> dict:
    try:
        d = json.loads(Path(cfg.rules_path).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _type_name(v) -> str:
    return {dict: "an object", list: "a list", str: "text", bool: "true/false", int: "a number",
            float: "a number"}.get(type(v), type(v).__name__)


def validate_user_rules(data) -> None:
    """Raise ValueError (with a message for the user) when the rules can't be used as they are."""
    if not isinstance(data, dict):
        raise ValueError("rules must be an object")
    base = default_rules_data()
    for key, val in data.items():
        if not isinstance(key, str):
            raise ValueError("rule names must be text")
        if key.startswith("_") or val is None:
            continue
        if key.endswith("_extra") and key[:-6] in REGEX_KEYS:
            if val and (why := regex_problem(val)):
                raise ValueError(f"{key}: {why}")
            continue
        if key in REGEX_KEYS:
            if val and (why := regex_problem(val)):
                raise ValueError(f"{key}: {why}")
            continue
        if key in NAMED_LISTS:
            if not isinstance(val, list):
                raise ValueError(f"{key} must be a list")
            k = NAMED_LISTS[key]
            for e in val:
                if not isinstance(e, dict) or not isinstance(e.get(k), str) or not e[k].strip():
                    raise ValueError(f"every entry of {key} needs a {k} (text)")
                if e.get("match") and (why := regex_problem(e["match"])):
                    raise ValueError(f"{key} {e[k]}: match {why}")
                for lk in ("keywords", "ext", "names"):
                    if lk in e and e[lk] is not None and (not isinstance(e[lk], list) or
                                                          not all(isinstance(x, str) for x in e[lk])):
                        raise ValueError(f"{key} {e[k]}: {lk} must be a list of text")
            continue
        if key in base and base[key] is not None:
            want = base[key]
            same = isinstance(val, type(want)) or (isinstance(want, (int, float)) and not isinstance(want, bool)
                                                   and isinstance(val, (int, float)) and not isinstance(val, bool))
            if not same:
                raise ValueError(f"{key} must be {_type_name(want)}")
            if isinstance(want, list) and not all(isinstance(x, str) for x in val):
                raise ValueError(f"{key} must be a list of text")
    merged = merge_rules(base, data)
    for key in REGEX_KEYS:  # the merged pattern (default | extra) must still be usable
        if merged.get(key) and (why := regex_problem(merged[key])):
            raise ValueError(f"{key}: {why}")
    Rules(merged)


def save_user_rules(cfg, data: dict) -> None:
    """Write the user's rules file atomically (validates it first; raises ValueError, writes nothing)."""
    validate_user_rules(data)
    p = Path(cfg.rules_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)


def load_rules(cfg=None) -> Rules:
    """Default rules merged with the user's rules file (if cfg is given and it exists).

    A user file that does not merge cleanly is ignored (the defaults are used) rather than failing."""
    data = default_rules_data()
    if cfg is not None:
        try:
            merged = merge_rules(data, load_user_rules(cfg))
            return Rules(merged)
        except Exception:
            from .logs import log

            log.warning("the user rules file could not be used; using the default rules")
    return Rules(data)


@lru_cache(maxsize=1)
def default_rules() -> Rules:
    return Rules(default_rules_data())


def kind_label(name: str) -> str:
    return default_rules().kind_label(name)


def is_secret(name: str) -> bool:
    return default_rules().is_secret(name)
