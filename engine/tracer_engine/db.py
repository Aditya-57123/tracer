"""SQLite index: schema, migrations, connect()."""
from __future__ import annotations

import os
import sqlite3
import time
from pathlib import Path

from .logs import log

SCHEMA_VERSION = 2

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS roots(
  id INTEGER PRIMARY KEY, path TEXT NOT NULL, label TEXT NOT NULL, volume TEXT,
  kind TEXT NOT NULL DEFAULT 'folder', online INTEGER DEFAULT 1, last_scan REAL, added REAL);
CREATE TABLE IF NOT EXISTS files(
  id INTEGER PRIMARY KEY, root_id INTEGER NOT NULL, rel TEXT NOT NULL, name TEXT NOT NULL,
  ext TEXT, kind TEXT, size INTEGER, mtime REAL,
  date TEXT, year INTEGER, month INTEGER, date_src TEXT,
  area TEXT, project TEXT DEFAULT '', area_by TEXT DEFAULT 'rule', folder TEXT,
  cloud INTEGER DEFAULT 0, qhash TEXT, dup INTEGER DEFAULT 0, camera TEXT, width INTEGER, height INTEGER,
  text_state INTEGER DEFAULT 0, ocr_state INTEGER DEFAULT 0, clip_state INTEGER DEFAULT 0, clip_err TEXT,
  seen REAL, UNIQUE(root_id, rel));
CREATE VIRTUAL TABLE IF NOT EXISTS fts_words USING fts5(name, path, body,
  tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE IF NOT EXISTS fts_tri USING fts5(name, path, tokenize='trigram');
CREATE TABLE IF NOT EXISTS tags(file_id INTEGER NOT NULL, tag TEXT NOT NULL, src TEXT NOT NULL,
  PRIMARY KEY(file_id, tag));
CREATE TABLE IF NOT EXISTS clip(file_id INTEGER PRIMARY KEY, vec BLOB NOT NULL);
"""

# Indexes are created after the column migrations (an index may use a column older indexes lack).
INDEXES = """
DROP INDEX IF EXISTS f_area;
DROP INDEX IF EXISTS f_proj;
DROP INDEX IF EXISTS f_kind;
DROP INDEX IF EXISTS f_ext;
DROP INDEX IF EXISTS f_date;
CREATE INDEX IF NOT EXISTS fx_area ON files(area, project, kind, root_id, size);
CREATE INDEX IF NOT EXISTS fx_proj ON files(project, kind, root_id, size);
CREATE INDEX IF NOT EXISTS fx_kind ON files(kind, cloud, root_id, size, area, ext);
CREATE INDEX IF NOT EXISTS fx_ext ON files(ext, kind, cloud, root_id, size, text_state);
CREATE INDEX IF NOT EXISTS fx_date ON files(year, month, area, kind, root_id, size);
CREATE INDEX IF NOT EXISTS fx_tree ON files(root_id, area, project, folder, kind, size);
CREATE INDEX IF NOT EXISTS f_day ON files(date);
CREATE INDEX IF NOT EXISTS f_mtime ON files(mtime);
CREATE INDEX IF NOT EXISTS f_size ON files(size);
CREATE INDEX IF NOT EXISTS f_dup ON files(dup);
CREATE INDEX IF NOT EXISTS f_qhash ON files(qhash) WHERE qhash IS NOT NULL;
CREATE INDEX IF NOT EXISTS f_root ON files(root_id, folder);
CREATE INDEX IF NOT EXISTS f_name ON files(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS t_tag ON tags(tag);
"""
# Covering indexes (the facet / map / timeline / stats queries read only the index, never the rows).
# The narrow f_area / f_proj / f_kind / f_ext / f_date of schema 1 are prefixes of these and are dropped.
MMAP = 1 << 30  # memory-mapped reads: shared OS page cache across connections, much faster big scans


# Columns added after version 1 go here as (table, column, decl), so older indexes upgrade in place.
COLUMNS: list[tuple[str, str, str]] = [
    ("files", "ocr_state", "INTEGER DEFAULT 0"),
    ("files", "clip_err", "TEXT"),
    ("roots", "added", "REAL"),
    ("roots", "kind", "TEXT NOT NULL DEFAULT 'folder'"),
    ("roots", "online", "INTEGER DEFAULT 1"),
    ("roots", "last_scan", "REAL"),
    ("roots", "volume", "TEXT"),
    ("files", "text_state", "INTEGER DEFAULT 0"),
    ("files", "clip_state", "INTEGER DEFAULT 0"),
    ("files", "area_by", "TEXT DEFAULT 'rule'"),
    ("files", "project", "TEXT DEFAULT ''"),
    ("files", "folder", "TEXT"),
    ("files", "cloud", "INTEGER DEFAULT 0"),
    ("files", "qhash", "TEXT"),
    ("files", "dup", "INTEGER DEFAULT 0"),
    ("files", "camera", "TEXT"),
    ("files", "width", "INTEGER"),
    ("files", "height", "INTEGER"),
    ("files", "seen", "REAL"),
    ("files", "date_src", "TEXT"),
]


def _migrate(con: sqlite3.Connection) -> None:
    for table, col, decl in COLUMNS:
        have = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
        if col not in have:
            con.execute(f"ALTER TABLE {table} ADD COLUMN {col} {decl}")
    row = con.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
    try:
        old = int(row[0]) if row else 0
    except (TypeError, ValueError):
        old = 0
    if old > SCHEMA_VERSION:
        log.warning("index schema %s is newer than this engine (%s); opening it anyway", old, SCHEMA_VERSION)
    elif old != SCHEMA_VERSION:
        con.execute("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))


_CORRUPT = ("not a database", "malformed", "file is encrypted", "disk image")


def _is_corrupt(e: BaseException) -> bool:
    return isinstance(e, sqlite3.DatabaseError) and any(w in str(e).lower() for w in _CORRUPT)


def _open(path: Path) -> sqlite3.Connection:
    con = sqlite3.connect(str(path), timeout=60, check_same_thread=False, isolation_level=None)
    try:
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA synchronous=NORMAL")
        con.execute("PRAGMA busy_timeout=60000")
        con.execute("PRAGMA temp_store=MEMORY")
        con.execute("PRAGMA cache_size=-65536")
        con.execute(f"PRAGMA mmap_size={MMAP}")
        con.executescript(SCHEMA)
        _migrate(con)
        con.executescript(INDEXES)
        return con
    except BaseException:
        con.close()
        raise


def _move_aside(path: Path) -> Path:
    """Rename a damaged index (and its -wal / -shm files) to tracer.db.corrupt-<time>."""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = path.with_name(f"{path.name}.corrupt-{stamp}")
    n = 1
    while dest.exists():
        n += 1
        dest = path.with_name(f"{path.name}.corrupt-{stamp}-{n}")
    os.replace(path, dest)
    for suffix in ("-wal", "-shm"):
        side = path.with_name(path.name + suffix)
        if side.exists():
            try:
                os.replace(side, dest.with_name(dest.name + suffix))
            except OSError:
                pass
    return dest


def connect(path: str | os.PathLike, recover: bool = False) -> sqlite3.Connection:
    """Open (and create / upgrade) the index. Autocommit; use BEGIN/COMMIT for batches.

    With recover=True (engine start-up) a damaged index file is renamed aside and a fresh one is
    created, so the app starts (and rescans) instead of failing on every start."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        return _open(path)
    except sqlite3.DatabaseError as e:
        if not (recover and _is_corrupt(e) and path.exists()):
            raise
        dest = _move_aside(path)
        log.error("the index could not be opened (%s); it was moved to %s and a new one was created",
                  str(e)[:200], dest.name)
        return _open(path)


# ---------------------------------------------------------------- file ids ---
def next_file_id(con: sqlite3.Connection) -> int:
    """First free file id. Ids are never reused (cached thumbnails and the UI refer to them)."""
    top = con.execute("SELECT coalesce(max(id), 0) FROM files").fetchone()[0]
    row = con.execute("SELECT value FROM meta WHERE key='max_file_id'").fetchone()
    try:
        hw = int(row[0]) if row else 0
    except (TypeError, ValueError):
        hw = 0
    return max(int(top), hw) + 1


def note_file_id(con: sqlite3.Connection, fid: int) -> None:
    """Remember the highest file id ever used (call inside the writing transaction)."""
    con.execute("INSERT INTO meta(key, value) VALUES ('max_file_id', ?) ON CONFLICT(key) DO UPDATE SET "
                "value = CAST(max(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)", (str(int(fid)),))


def cleanup_orphans(con: sqlite3.Connection) -> int:
    """Forget rows that lost their parent (a root removed while a job was writing). Returns files removed."""
    ids = [r[0] for r in con.execute("SELECT id FROM files WHERE root_id NOT IN (SELECT id FROM roots)")]
    con.execute("BEGIN IMMEDIATE")
    try:
        if ids:
            delete_files(con, ids)
        con.execute("DELETE FROM tags WHERE file_id NOT IN (SELECT id FROM files)")
        con.execute("DELETE FROM clip WHERE file_id NOT IN (SELECT id FROM files)")
        con.execute("DELETE FROM fts_words WHERE rowid NOT IN (SELECT id FROM files)")
        con.execute("DELETE FROM fts_tri WHERE rowid NOT IN (SELECT id FROM files)")
        con.execute("COMMIT")
    except BaseException:
        con.execute("ROLLBACK")
        raise
    return len(ids)


def file_path(con: sqlite3.Connection, fid: int) -> str | None:
    """Absolute path of an indexed file (None if unknown)."""
    r = con.execute("SELECT roots.path AS rp, files.rel AS rel FROM files JOIN roots ON roots.id=files.root_id "
                    "WHERE files.id=?", (fid,)).fetchone()
    return os.path.join(r["rp"], r["rel"].replace("/", os.sep)) if r else None


def path_words(folder: str) -> str:
    """The folder path as stored in the fts `path` column."""
    return (folder or "").replace("/", " / ")


def fts_put(con: sqlite3.Connection, fid: int, name: str, folder: str, body: str = "") -> None:
    """Insert or replace one file's rows in both full-text tables."""
    pw = path_words(folder)
    con.execute("DELETE FROM fts_words WHERE rowid=?", (fid,))
    con.execute("DELETE FROM fts_tri WHERE rowid=?", (fid,))
    con.execute("INSERT INTO fts_words(rowid, name, path, body) VALUES (?,?,?,?)", (fid, name, pw, body))
    con.execute("INSERT INTO fts_tri(rowid, name, path) VALUES (?,?,?)", (fid, name, pw))


def delete_files(con: sqlite3.Connection, ids: list[int]) -> None:
    """Forget files in every table (index rows only: the files on disk are never touched)."""
    if ids:
        note_file_id(con, max(ids))
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        q = ",".join("?" * len(chunk))
        con.execute(f"DELETE FROM files WHERE id IN ({q})", chunk)
        con.execute(f"DELETE FROM fts_words WHERE rowid IN ({q})", chunk)
        con.execute(f"DELETE FROM fts_tri WHERE rowid IN ({q})", chunk)
        con.execute(f"DELETE FROM tags WHERE file_id IN ({q})", chunk)
        con.execute(f"DELETE FROM clip WHERE file_id IN ({q})", chunk)
