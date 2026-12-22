"""Walk the chosen folders and drives, record every file, guess area/project/date, find duplicates.

Incremental: a file whose size and modified time are unchanged is not read again.
Cloud-only OneDrive placeholders are listed by name but never opened (opening downloads them).
External drives are recognised by their volume serial number, so a changed drive letter is fine.
Nothing here ever moves, renames or deletes a user file.
"""
from __future__ import annotations

import ctypes
import os
import re
import sqlite3
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Callable

from . import db as dbm
from .config import Config, load_settings
from .fsutil import is_cloud_stat, lp, quick_hash
from .logs import log
from .media import date_from_filename, epoch_to_local, kind_of, read_meta
from .rules import Rules

Progress = Callable[[int, "int | None", str], None] | None
Cancel = Callable[[], bool] | None

# Always skipped, whatever the settings say (system and recycle folders).
HARD_SKIP_DIRS = {"$RECYCLE.BIN", "System Volume Information", "RECYCLER", "$Recycle.Bin", "$WinREAgent",
                  "WindowsApps", "Windows", "Program Files", "Program Files (x86)", "ProgramData",
                  "$SysReset", "$Windows.~BT", "$Windows.~WS", "Config.Msi", "Recovery", "PerfLogs",
                  "_Tidy", "_App"}
SKIP_FILES = re.compile(r"^(desktop\.ini|thumbs\.db|\.ds_store|ntuser\..*|~\$.*|.*\.tmp|.*\.crdownload|.*\.partial|"
                        r"dumpstack\.log.*|pagefile\.sys|hiberfil\.sys|swapfile\.sys|iconcache.*\.db)$", re.I)
BATCH = 5000          # files per transaction
DUP_MIN_SIZE = 4096   # smaller files are not checked for duplicates
PROGRESS_EVERY = 200  # files between progress reports / cancel checks


def _noop_progress(done, total, step):  # pragma: no cover
    pass


# ------------------------------------------------------------------ drives ---
def volume_serial(path: str) -> str | None:
    """Windows volume serial of the drive holding path (survives drive-letter changes)."""
    if os.name != "nt":
        return None
    drive = os.path.splitdrive(os.path.abspath(path))[0] + "\\"
    serial = ctypes.c_ulong(0)
    ok = ctypes.windll.kernel32.GetVolumeInformationW(ctypes.c_wchar_p(drive), None, 0,
                                                       ctypes.byref(serial), None, None, None, 0)
    return f"{serial.value:08X}" if ok else None


def _drive_letters() -> list[str]:
    if os.name != "nt":
        return []
    mask = ctypes.windll.kernel32.GetLogicalDrives()
    return [f"{chr(65 + i)}:\\" for i in range(26) if mask >> i & 1]


def _drive_type(d: str) -> int:
    return ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(d)) if os.name == "nt" else 0


def list_drives() -> list[dict]:
    """Fixed and removable Windows drives: [{path, label, kind: fixed|removable, free, total}]."""
    out = []
    for d in _drive_letters():
        t = _drive_type(d)
        if t not in (2, 3):  # 2 removable, 3 fixed
            continue
        name = ctypes.create_unicode_buffer(261)
        ok = ctypes.windll.kernel32.GetVolumeInformationW(ctypes.c_wchar_p(d), name, 261,
                                                           None, None, None, None, 0)
        if not ok:
            continue  # empty card reader etc.
        free, total = ctypes.c_ulonglong(0), ctypes.c_ulonglong(0)
        ctypes.windll.kernel32.GetDiskFreeSpaceExW(ctypes.c_wchar_p(d), None, ctypes.byref(total),
                                                   ctypes.byref(free))
        label = name.value or ("Local Disk" if t == 3 else "USB drive")
        out.append({"path": d, "label": f"{label} ({d[:2]})", "kind": "fixed" if t == 3 else "removable",
                    "free": int(free.value), "total": int(total.value)})
    return out


def is_drive_root(path: str) -> bool:
    return os.path.splitdrive(os.path.abspath(path))[1] in ("\\", "/", "")


def is_unc(path: str) -> bool:
    """A network path (\\\\server\\share\\...)."""
    return path.startswith(("\\\\", "//")) and not path.startswith(("\\\\?\\", "\\\\.\\"))


def plain_path(path: str) -> str:
    """Absolute path without the \\\\?\\ long-path prefix (roots are stored in this form)."""
    path = str(path).strip()
    if path.startswith("\\\\?\\UNC\\"):
        path = "\\\\" + path[8:]
    elif path.startswith("\\\\?\\"):
        path = path[4:]
    return os.path.abspath(path)


def _inside(child: str, parent: str) -> bool:
    """True when `child` is strictly below `parent` (case-insensitive, Windows rules)."""
    c = os.path.normcase(os.path.abspath(child)).rstrip("\\/")
    p = os.path.normcase(os.path.abspath(parent)).rstrip("\\/")
    return c != p and c.startswith(p + os.sep)


def default_roots() -> list[tuple[str, str, str]]:
    """(path, label, kind) suggested on first run: the user folder and every other fixed/removable drive."""
    out = [(str(Path.home()), "User folder", "folder")]
    sysdrive = (os.environ.get("SystemDrive") or "C:").upper()[:2]
    for d in list_drives():
        if d["path"].upper().startswith(sysdrive):
            continue
        out.append((d["path"], f"{d['path'][0]}: drive", "drive" if d["kind"] == "fixed" else "external"))
    return out


# ------------------------------------------------------------------- roots ---
def _default_label(path: str) -> str:
    if is_unc(path):
        parts = [p for p in path.replace("/", "\\").split("\\") if p]
        if len(parts) <= 2:  # \\server\share
            return f"{parts[-1]} on {parts[0]}" if len(parts) == 2 else path
        return parts[-1]
    if is_drive_root(path):
        return f"{path[0].upper()}: drive"
    return os.path.basename(path.rstrip("\\/")) or path


def add_root(con: sqlite3.Connection, path: str, label: str | None = None, kind: str = "folder",
             rules: Rules | None = None) -> int:
    """Add a folder / drive / network share (\\\\server\\share) to the index. Returns its id.

    A root inside another root takes over the files already indexed under it (same ids, so tags,
    text, AI results and thumbnails are kept); the outer root skips it from then on. Raises ValueError
    for an unusable path or kind."""
    if not isinstance(path, str) or not path.strip() or "\x00" in path:
        raise ValueError("a full folder path is needed")
    if not isinstance(kind, str):
        raise ValueError("kind must be text")
    if label is not None and not isinstance(label, str):
        label = str(label)
    path = plain_path(path)
    kind = {"fixed": "drive", "removable": "external"}.get(kind, kind)  # /api/drives kinds
    if is_drive_root(path):
        path = os.path.splitdrive(path)[0] + "\\"
        if kind == "folder" and not is_unc(path):
            kind = "external" if os.name == "nt" and _drive_type(path) == 2 else "drive"
    if kind not in ("folder", "drive", "external", "code"):
        raise ValueError(f"unknown root kind {kind!r}")
    label = (label or "").strip()[:120] or _default_label(path)
    row = con.execute("SELECT id FROM roots WHERE lower(path)=lower(?)", (path,)).fetchone()
    if row:
        con.execute("UPDATE roots SET label=?, kind=? WHERE id=?", (label, kind, row[0]))
        return row[0]
    con.execute("BEGIN IMMEDIATE")
    try:
        cur = con.execute("INSERT INTO roots(path, label, volume, kind, online, added) VALUES (?,?,?,?,?,?)",
                          (path, label, None if is_unc(path) else volume_serial(path), kind,
                           int(os.path.isdir(lp(path))), time.time()))
        rid = cur.lastrowid
        _adopt_nested(con, rid, path, kind, rules)
        con.execute("COMMIT")
    except BaseException:
        con.execute("ROLLBACK")
        raise
    return rid


def _adopt_nested(con: sqlite3.Connection, rid: int, path: str, kind: str, rules: Rules | None) -> int:
    """Move files indexed under an outer root that are inside the new root `path` over to it."""
    moved = 0
    for o in con.execute("SELECT id, path FROM roots WHERE id != ?", (rid,)).fetchall():
        if not _inside(path, o["path"]):
            continue
        prefix = os.path.abspath(path)[len(os.path.abspath(o["path"]).rstrip("\\/")) + 1:]
        prefix = prefix.replace("\\", "/").strip("/")
        if not prefix:
            continue
        low = prefix.lower() + "/"
        like = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "/%"
        rows = [r for r in con.execute("SELECT id, rel, name, kind, area_by FROM files WHERE root_id=? AND "
                                       "rel LIKE ? ESCAPE '\\'", (o["id"], like)).fetchall()
                if r["rel"].lower().startswith(low)]
        drive_root = is_drive_root(path)
        for r in rows:
            rel = r["rel"][len(prefix) + 1:]
            parts = rel.split("/")
            folder = "/".join(parts[:-1])
            con.execute("UPDATE files SET root_id=?, rel=?, folder=? WHERE id=?", (rid, rel, folder, r["id"]))
            if rules is not None and r["area_by"] == "rule":
                a, p = rules.classify(parts, r["name"], r["kind"], kind, drive_root)
                con.execute("UPDATE files SET area=?, project=? WHERE id=?", (a, p, r["id"]))
            pw = dbm.path_words(folder)
            con.execute("UPDATE fts_words SET path=? WHERE rowid=?", (pw, r["id"]))
            con.execute("UPDATE fts_tri SET path=? WHERE rowid=?", (pw, r["id"]))
        moved += len(rows)
    return moved


def remove_root(con: sqlite3.Connection, root_id: int, cfg: Config | None = None) -> int:
    """Forget a root and its files (index rows and cached thumbnails only). Returns the number forgotten."""
    con.execute("BEGIN IMMEDIATE")
    try:
        ids = [r[0] for r in con.execute("SELECT id FROM files WHERE root_id=?", (root_id,))]
        dbm.delete_files(con, ids)
        con.execute("DELETE FROM roots WHERE id=?", (root_id,))
        con.execute("COMMIT")
    except BaseException:
        con.execute("ROLLBACK")
        raise
    if cfg is not None:
        drop_thumbs(cfg, ids)
    return len(ids)


def drop_thumbs(cfg: Config, ids) -> int:
    """Delete cached thumbnails of these file ids (any mtime). Returns the number of files deleted."""
    by_bucket: dict[int, set[str]] = defaultdict(set)
    for i in ids:
        by_bucket[int(i) // 1000].add(str(int(i)))
    n = 0
    for bucket, want in by_bucket.items():
        d = Path(cfg.thumbs_dir) / str(bucket)
        try:
            with os.scandir(d) as it:
                names = [e.name for e in it]
        except OSError:
            continue
        for name in names:
            if name.split("-", 1)[0] in want:
                try:
                    os.remove(d / name)
                    n += 1
                except OSError:
                    pass
    return n


def relocate_roots(con: sqlite3.Connection) -> None:
    """Mark roots online/offline; a disk now under another letter gets its new path."""
    letters = None
    for r in con.execute("SELECT * FROM roots").fetchall():
        if os.path.isdir(r["path"]):
            if not r["online"]:
                con.execute("UPDATE roots SET online=1 WHERE id=?", (r["id"],))
            if not r["volume"]:
                v = volume_serial(r["path"])
                if v:
                    con.execute("UPDATE roots SET volume=? WHERE id=?", (v, r["id"]))
            continue
        moved = None
        if r["volume"] and not is_unc(r["path"]):
            if letters is None:
                letters = [(d, volume_serial(d)) for d in _drive_letters()]
            for d, serial in letters:
                if serial == r["volume"]:
                    cand = d + os.path.splitdrive(r["path"])[1].lstrip("\\/")
                    if os.path.isdir(cand):
                        moved = cand
                        break
        if moved:
            con.execute("UPDATE roots SET path=?, online=1 WHERE id=?", (moved, r["id"]))
        elif r["online"]:
            con.execute("UPDATE roots SET online=0 WHERE id=?", (r["id"],))


def _root_kind(r, rules: Rules) -> str:
    kind = r["kind"] or "folder"
    if kind != "code" and any(os.path.isdir(os.path.join(r["path"], m)) for m in rules.library_markers):
        return "library"
    return kind


# -------------------------------------------------------------------- walk ---
def _walk(root: str, skip: set[str], skip_paths: set[str], failed: list[str] | None = None):
    """Yield (path, rel_parts, stat) for every file, skipping system/rebuildable folders and other roots.

    Folders that cannot be listed (no permission, disk gone, ...) are skipped; their rel paths ("" for
    the root itself) are appended to `failed`, so the caller keeps what it already knew about them."""
    stack = [(root, [])]
    while stack:
        d, parts = stack.pop()
        try:
            with os.scandir(lp(d)) as it:
                entries = list(it)
        except OSError:
            if failed is not None:
                failed.append("/".join(parts))
            continue
        for e in entries:
            name = e.name
            try:
                if e.is_symlink() or (hasattr(e, "is_junction") and e.is_junction()):
                    continue
                if e.is_dir(follow_symlinks=False):
                    if name in skip or name.lower() in skip or (name.startswith(".") and name != ".github"):
                        continue
                    full = os.path.join(d, name)
                    if os.path.normcase(full) in skip_paths:
                        continue  # another root: scanned on its own
                    stack.append((full, parts + [name]))
                elif e.is_file(follow_symlinks=False):
                    if SKIP_FILES.match(name):
                        continue
                    # DirEntry.stat comes from the directory listing on Windows: no file is opened
                    yield os.path.join(d, name), parts + [name], e.stat(follow_symlinks=False)
            except OSError:
                continue


def best_date(path: str, name: str, kind: str, mtime: float, cloud: bool, tz: str):
    """(iso date, source, camera, width, height). Photos are opened only when not cloud-only."""
    if kind == "Photos" and not cloud:
        k = kind_of(name)
        if k in ("photo", "raw"):
            m = read_meta(path, k, tz, None)
            cam = " ".join(x for x in (m.make, m.model) if x) or None
            if m.taken_at and m.date_source in ("exif", "filename"):
                return m.taken_at[:10], m.date_source, cam, m.width, m.height
            dt = date_from_filename(name, tz)
            if dt:
                return dt.date().isoformat(), "filename", cam, m.width, m.height
            dt = epoch_to_local(mtime, tz) or _fromts(mtime)
            return dt.date().isoformat(), "modified", cam, m.width, m.height
    dt = date_from_filename(name, tz)
    if dt:
        return dt.date().isoformat(), "filename", None, None, None
    dt = epoch_to_local(mtime, tz) or _fromts(mtime)
    return dt.date().isoformat(), "modified", None, None, None


def _fromts(ts: float) -> datetime:
    try:
        return datetime.fromtimestamp(ts)
    except (OverflowError, OSError, ValueError):
        return datetime(1980, 1, 1)


# -------------------------------------------------------------------- scan ---
def _skip_set(settings: dict) -> set[str]:
    s = set(HARD_SKIP_DIRS)
    for x in settings.get("skip_dirs") or []:
        if isinstance(x, str) and x.strip():
            s.add(x.strip())
            s.add(x.strip().lower())
    return s


class _RootGone(Exception):
    """The root was removed (from the API) while it was being scanned."""


def _under(rel: str, prefixes: list[str]) -> bool:
    return any(p == "" or rel == p or rel.startswith(p + "/") for p in prefixes)


def _match_moves(gone: dict[str, tuple], new_rows: list[tuple]) -> list[tuple[int, int]]:
    """Pair files that disappeared with files that appeared in the same scan (renamed / moved inside the
    root): same size, same modified time (to the second) and same extension; the same name wins ties.
    Returns [(old id, new id)]. Ambiguous candidates are left alone."""
    by_key: dict[tuple, list[tuple]] = defaultdict(list)
    for rel, (fid, size, mtime, _cloud) in gone.items():
        if size:  # empty files all look alike
            by_key[(size, int(mtime or 0), os.path.splitext(rel)[1].lower())].append((fid, rel.rsplit("/", 1)[-1]))
    pairs = []
    for nid, size, mtime, name in new_rows:
        cands = by_key.get((size, int(mtime or 0), os.path.splitext(name)[1].lower()))
        if not cands:
            continue
        same = [c for c in cands if c[1] == name]
        pick = same[0] if len(same) == 1 else (cands[0] if len(cands) == 1 else None)
        if pick:
            cands.remove(pick)
            pairs.append((pick[0], nid))
    return pairs


def _apply_moves(con: sqlite3.Connection, pairs: list[tuple[int, int]]) -> None:
    """Give the old row (id, tags, text, AI results, thumbnails) the new row's place; drop the new row."""
    cols = ("rel", "name", "ext", "kind", "folder", "date", "year", "month", "date_src", "cloud", "seen",
            "area", "project")
    for old_id, new_id in pairs:
        n = con.execute(f"SELECT {', '.join(cols)} FROM files WHERE id=?", (new_id,)).fetchone()
        o = con.execute("SELECT area_by FROM files WHERE id=?", (old_id,)).fetchone()
        if n is None or o is None:
            continue
        dbm.delete_files(con, [new_id])
        keep_area = o["area_by"] != "rule"
        con.execute("UPDATE files SET rel=?, name=?, ext=?, kind=?, folder=?, date=?, year=?, month=?, date_src=?, "
                    "cloud=?, seen=?, area=CASE WHEN ? THEN area ELSE ? END, "
                    "project=CASE WHEN ? THEN project ELSE ? END WHERE id=?",
                    (n["rel"], n["name"], n["ext"], n["kind"], n["folder"], n["date"], n["year"], n["month"],
                     n["date_src"], n["cloud"], n["seen"], keep_area, n["area"], keep_area, n["project"], old_id))
        pw = dbm.path_words(n["folder"])
        con.execute("UPDATE fts_words SET name=?, path=? WHERE rowid=?", (n["name"], pw, old_id))
        con.execute("UPDATE fts_tri SET name=?, path=? WHERE rowid=?", (n["name"], pw, old_id))


def scan(con: sqlite3.Connection, cfg: Config, rules: Rules, roots: list[int] | None = None,
         progress: Progress = None, cancel: Cancel = None) -> dict:
    """Index (or re-index) the roots. Returns counts: new, changed, unchanged, moved, removed, files, ...

    Files are only forgotten when their folder was listed completely: a folder that cannot be read
    (no permission, disk unplugged mid-scan) keeps what was known about it."""
    progress = progress or _noop_progress
    cancel = cancel or (lambda: False)
    settings = load_settings(cfg)
    tz = settings.get("timezone") or "UTC"
    skip = _skip_set(settings)
    if dbm.cleanup_orphans(con):
        log.info("scan: forgot files of roots removed during an earlier job")
    relocate_roots(con)
    all_roots = con.execute("SELECT * FROM roots ORDER BY id").fetchall()
    todo = [r for r in all_roots if r["online"] and (not roots or r["id"] in roots)]
    stats: dict = defaultdict(int)
    stats["offline_roots"] = sum(1 for r in all_roots if not r["online"] and (not roots or r["id"] in roots))
    done = 0
    cancelled = False
    for r in todo:
        root_path = r["path"]
        rkind = _root_kind(r, rules)
        drive_root = is_drive_root(root_path)
        here = os.path.normcase(os.path.abspath(root_path))
        skip_paths = {os.path.normcase(os.path.abspath(o["path"])) for o in all_roots} - {here}
        stamp = time.time()
        known = {row[1]: (row[0], row[2], row[3], row[4]) for row in
                 con.execute("SELECT id, rel, size, mtime, cloud FROM files WHERE root_id=?", (r["id"],))}
        step = f"Scanning {r['label']}"
        progress(done, None, step)
        seen_ids: list[int] = []
        inserts: list[tuple] = []
        updates: list[tuple] = []
        fts_rows: list[tuple] = []
        changed_ids: list[int] = []
        new_rows: list[tuple] = []     # (id, size, mtime, name) inserted in this scan
        stale_thumbs: list[int] = []
        failed: list[str] = []
        pending = 0

        def flush():
            nonlocal seen_ids, inserts, updates, fts_rows, changed_ids, pending
            con.execute("BEGIN IMMEDIATE")
            try:
                if not con.execute("SELECT 1 FROM roots WHERE id=?", (r["id"],)).fetchone():
                    raise _RootGone()
                next_id = dbm.next_file_id(con)
                rows = []
                for vals in inserts:
                    fid = next_id
                    next_id += 1
                    rows.append((fid,) + vals)
                    fts_rows.append((fid, vals[0], dbm.path_words(vals[11])))
                    new_rows.append((fid, vals[3], vals[4], vals[0]))
                if rows:
                    con.executemany("""INSERT INTO files(id, name, ext, kind, size, mtime, date, year, month,
                        date_src, area, project, folder, cloud, camera, width, height, seen, root_id, rel)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", rows)
                    dbm.note_file_id(con, next_id - 1)
                if updates:
                    con.executemany("""UPDATE files SET name=?, ext=?, kind=?, size=?, mtime=?, date=?, year=?,
                        month=?, date_src=?,
                        area=CASE WHEN area_by='user' THEN area ELSE ? END,
                        project=CASE WHEN area_by='user' THEN project ELSE ? END,
                        area_by=CASE WHEN area_by='user' THEN 'user' ELSE 'rule' END,
                        folder=?, cloud=?, camera=?, width=?, height=?, seen=?, qhash=NULL, dup=0,
                        text_state=0, ocr_state=0, clip_state=0, clip_err=NULL WHERE id=?""", updates)
                for i in range(0, len(changed_ids), 500):
                    chunk = changed_ids[i:i + 500]
                    q = ",".join("?" * len(chunk))
                    con.execute(f"DELETE FROM fts_words WHERE rowid IN ({q})", chunk)
                    con.execute(f"DELETE FROM fts_tri WHERE rowid IN ({q})", chunk)
                    con.execute(f"DELETE FROM clip WHERE file_id IN ({q})", chunk)
                    con.execute(f"DELETE FROM tags WHERE src='ai' AND file_id IN ({q})", chunk)
                if fts_rows:
                    con.executemany("INSERT INTO fts_words(rowid, name, path, body) VALUES (?,?,?,'')", fts_rows)
                    con.executemany("INSERT INTO fts_tri(rowid, name, path) VALUES (?,?,?)", fts_rows)
                for i in range(0, len(seen_ids), 500):
                    chunk = seen_ids[i:i + 500]
                    con.execute(f"UPDATE files SET seen=? WHERE id IN ({','.join('?' * len(chunk))})",
                                [stamp] + chunk)
                con.execute("COMMIT")
            except BaseException:
                con.execute("ROLLBACK")
                raise
            stale_thumbs.extend(changed_ids)
            seen_ids, inserts, updates, fts_rows, changed_ids = [], [], [], [], []
            pending = 0

        try:
            for path, parts, st in _walk(root_path, skip, skip_paths, failed):
                name = parts[-1]
                kind = rules.kind_label(name)
                if rkind == "code":
                    if kind not in rules.code_kinds:
                        continue
                    if kind == "Photos" and st.st_size < rules.code_min_image:
                        continue  # icons and UI assets inside code
                rel = "/".join(parts)
                done += 1
                pending += 1
                old = known.pop(rel, None)
                if old and old[1] == st.st_size and abs((old[2] or 0) - st.st_mtime) < 1 \
                        and bool(old[3]) == is_cloud_stat(st):  # a cloud file made local counts as changed
                    seen_ids.append(old[0])
                    stats["unchanged"] += 1
                else:
                    cloud = int(is_cloud_stat(st))
                    area, project = rules.classify(parts, name, kind, rkind, drive_root)
                    date, dsrc, cam, w, h = best_date(path, name, kind, st.st_mtime, bool(cloud), tz)
                    folder = "/".join(parts[:-1])
                    vals = (name, os.path.splitext(name)[1].lower(), kind, st.st_size, st.st_mtime, date,
                            int(date[:4]), int(date[5:7]), dsrc, area, project, folder, cloud, cam, w, h, stamp)
                    if old:
                        updates.append(vals + (old[0],))
                        changed_ids.append(old[0])
                        fts_rows.append((old[0], name, dbm.path_words(folder)))
                        stats["changed"] += 1
                    else:
                        inserts.append(vals + (r["id"], rel))
                        stats["new"] += 1
                if done % PROGRESS_EVERY == 0:
                    progress(done, None, step)
                    if cancel():
                        cancelled = True
                        break
                if pending >= BATCH:
                    flush()
            flush()
        except _RootGone:
            log.info("scan: root %s was removed while it was scanned", r["id"])
            stats["roots_removed_during_scan"] += 1
            continue
        if stale_thumbs:
            drop_thumbs(cfg, stale_thumbs)
        if cancelled:
            break  # an unfinished walk can't tell which files are gone
        if failed:
            stats["unreadable_folders"] += len(failed)
            log.info("scan: %d folder(s) of root %s could not be read; their files are kept", len(failed), r["id"])
        if "" in failed or not os.path.isdir(lp(root_path)):
            # the root itself could not be listed (or vanished during the walk): keep everything, mark offline
            if not os.path.isdir(lp(root_path)):
                con.execute("UPDATE roots SET online=0 WHERE id=?", (r["id"],))
                stats["offline_roots"] += 1
            continue
        kept = {rel: v for rel, v in known.items() if failed and _under(rel, failed)}
        gone_map = {rel: v for rel, v in known.items() if rel not in kept}
        pairs = _match_moves(gone_map, new_rows)
        moved_old = {o for o, _ in pairs}
        gone = [v[0] for v in gone_map.values() if v[0] not in moved_old]
        con.execute("BEGIN IMMEDIATE")
        try:
            if not con.execute("SELECT 1 FROM roots WHERE id=?", (r["id"],)).fetchone():
                raise _RootGone()
            _apply_moves(con, pairs)
            dbm.delete_files(con, gone)
            con.execute("UPDATE roots SET last_scan=? WHERE id=?", (stamp, r["id"]))
            con.execute("COMMIT")
        except _RootGone:
            con.execute("ROLLBACK")
            stats["roots_removed_during_scan"] += 1
            continue
        except BaseException:
            con.execute("ROLLBACK")
            raise
        drop_thumbs(cfg, gone)
        stats["removed"] += len(gone)
        if pairs:
            stats["moved"] += len(pairs)
            stats["new"] -= len(pairs)
        progress(done, None, step)
    stats["files"] = done
    if not cancelled and not cancel():
        stats["duplicate_files"] = find_duplicates(con, progress, cancel)
    stats["cancelled"] = cancelled or bool(cancel())
    return dict(stats)


def reclassify(con: sqlite3.Connection, rules: Rules) -> int:
    """Run the rules again over the whole index (the user's and the AI's choices are kept)."""
    n = 0
    for r in con.execute("SELECT * FROM roots").fetchall():
        rkind = _root_kind(r, rules) if r["online"] else (r["kind"] or "folder")
        drive_root = is_drive_root(r["path"])
        rows = con.execute("SELECT id, rel, name, kind, area, project, area_by FROM files WHERE root_id=?",
                           (r["id"],)).fetchall()
        upd_area, upd_kind = [], []
        for f in rows:
            kind = rules.kind_label(f["name"])
            if kind != f["kind"]:
                upd_kind.append((kind, f["id"]))
            if f["area_by"] != "rule":
                continue
            a, p = rules.classify(f["rel"].split("/"), f["name"], kind, rkind, drive_root)
            if (a, p) != (f["area"], f["project"] or ""):
                upd_area.append((a, p, f["id"]))
        if upd_area or upd_kind:
            con.execute("BEGIN IMMEDIATE")
            con.executemany("UPDATE files SET area=?, project=? WHERE id=?", upd_area)
            con.executemany("UPDATE files SET kind=? WHERE id=?", upd_kind)
            con.execute("COMMIT")
        n += len(upd_area)
    return n


# -------------------------------------------------------------- duplicates ---
def find_duplicates(con: sqlite3.Connection, progress: Progress = None, cancel: Cancel = None) -> int:
    """Same size + same quick fingerprint (size, first/last 64 KB) = same file. dup = smallest id of the group.

    Only files on online roots that are not cloud-only placeholders are read. Returns the number of
    files that have at least one copy."""
    progress = progress or _noop_progress
    cancel = cancel or (lambda: False)
    rows = con.execute(f"""SELECT f.id, f.size, f.rel, r.path AS rp FROM files f JOIN roots r ON r.id=f.root_id
        WHERE f.qhash IS NULL AND r.online=1 AND f.cloud=0 AND f.size >= {DUP_MIN_SIZE} AND f.size IN
          (SELECT size FROM files WHERE size >= {DUP_MIN_SIZE} AND cloud=0 GROUP BY size HAVING count(*) > 1)
        ORDER BY f.size""").fetchall()
    step = "Finding duplicates"
    total = len(rows)
    progress(0, total, step)
    out: list[tuple[str, int]] = []
    for i, r in enumerate(rows, 1):
        path = os.path.join(r["rp"], r["rel"].replace("/", os.sep))
        try:
            st = os.stat(lp(path))
            if not is_cloud_stat(st):
                out.append((quick_hash(path, r["size"]), r["id"]))
        except OSError:
            pass
        if i % 200 == 0 or i == total:
            progress(i, total, step)
            if len(out) >= 500:
                con.executemany("UPDATE files SET qhash=? WHERE id=?", out)
                out = []
            if cancel():
                break
    if out:
        con.executemany("UPDATE files SET qhash=? WHERE id=?", out)
    con.execute("BEGIN IMMEDIATE")
    try:
        con.execute("UPDATE files SET dup=0 WHERE dup!=0")
        groups = con.execute("""SELECT min(id) AS g, size, qhash, count(*) AS n FROM files
            WHERE qhash IS NOT NULL GROUP BY size, qhash HAVING n > 1""").fetchall()
        con.executemany("UPDATE files SET dup=? WHERE size=? AND qhash=?",
                        [(g["g"], g["size"], g["qhash"]) for g in groups])
        con.execute("COMMIT")
    except BaseException:
        con.execute("ROLLBACK")
        raise
    return sum(g["n"] for g in groups)
