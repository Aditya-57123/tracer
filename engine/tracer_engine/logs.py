"""Engine log: <data dir>/logs/tracer-engine.log (rotating, a few MB at most).

Only events and errors go here (job started / finished / failed, unexpected API errors, index
recovery). Never file contents: messages are short and exceptions are logged by type and message.
"""
from __future__ import annotations

import logging
import logging.handlers
from pathlib import Path

LOGGER = "tracer"
MAX_BYTES = 1_000_000
BACKUPS = 3

log = logging.getLogger(LOGGER)
_handler: logging.Handler | None = None
_path: str | None = None


def log_path(data_dir) -> Path:
    return Path(data_dir) / "logs" / "tracer-engine.log"


def setup(data_dir) -> Path | None:
    """Send the "tracer" logger (and uvicorn's errors) to the rotating log file in data_dir/logs.

    Safe to call more than once; the last data dir wins. Returns the log path (None if it cannot be
    created: logging must never stop the engine)."""
    global _handler, _path
    p = log_path(data_dir)
    if _handler is not None and _path == str(p):
        return p
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        h = logging.handlers.RotatingFileHandler(p, maxBytes=MAX_BYTES, backupCount=BACKUPS, encoding="utf-8",
                                                 delay=True)
    except OSError:
        return None
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    h.setLevel(logging.INFO)
    for name in (LOGGER, "uvicorn.error"):
        lg = logging.getLogger(name)
        if _handler is not None:
            lg.removeHandler(_handler)
        lg.addHandler(h)
        if lg.level == logging.NOTSET or lg.level > logging.INFO:
            lg.setLevel(logging.INFO)
    if _handler is not None:
        try:
            _handler.close()
        except Exception:
            pass
    log.propagate = False
    _handler, _path = h, str(p)
    return p


def short(e: BaseException) -> str:
    """'TypeName: message' cut to 300 characters (for log lines and job results)."""
    return f"{type(e).__name__}: {e}"[:300]


def flush() -> None:
    if _handler is not None:
        try:
            _handler.flush()
        except Exception:
            pass


def close() -> None:
    global _handler, _path
    if _handler is not None:
        for name in (LOGGER, "uvicorn.error"):
            logging.getLogger(name).removeHandler(_handler)
        try:
            _handler.close()
        except Exception:
            pass
    _handler, _path = None, None


__all__ = ["log", "setup", "short", "flush", "close", "log_path"]
