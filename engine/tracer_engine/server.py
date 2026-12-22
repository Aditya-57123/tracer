"""Entry point: `tracer-engine --port 0 --token T [--data-dir D] [--models-dir M]`.

Prints exactly one line to stdout when it is listening:  TRACER_READY {"port": 51234, "version": "0.1.0"}
and exits when stdin closes (the app quit), unless --no-stdin-watch is given or stdin is a terminal.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import socket
import stat
import sys
import threading
import time


def _stdin_is_pipe() -> bool:
    try:
        if sys.stdin is None or sys.stdin.isatty():
            return False
        return stat.S_ISFIFO(os.fstat(sys.stdin.fileno()).st_mode)
    except (OSError, ValueError, AttributeError):
        return False


def _watch_stdin(server, jobs) -> None:
    """When the parent closes our stdin, stop the server (and hard-exit if it does not stop)."""
    try:
        while True:
            chunk = sys.stdin.buffer.read1(4096) if hasattr(sys.stdin.buffer, "read1") else sys.stdin.buffer.read(1)
            if not chunk:
                break
    except Exception:
        pass
    server.should_exit = True
    time.sleep(5)
    try:
        if jobs is not None:
            jobs.shutdown(timeout=2)
    finally:
        try:
            from .logs import close, log

            log.info("engine stopped (the app closed)")
            close()
        finally:
            os._exit(0)


def _check_writable(d) -> None:
    """Raise OSError when files can't be created in the data folder (read-only, no permission...)."""
    from pathlib import Path

    p = Path(d) / f".write-test-{os.getpid()}"
    with open(p, "w", encoding="utf-8") as f:
        f.write("ok")
    os.remove(p)


def parse_args(argv=None):
    ap = argparse.ArgumentParser(prog="tracer-engine", description="Tracer engine (listens on this computer only)")
    ap.add_argument("--port", type=int, default=0, help="port to listen on (0 = any free port)")
    ap.add_argument("--token", default=None, help="secret every request must carry (default: random)")
    ap.add_argument("--data-dir", default=None, help=r"index, thumbnails and settings (default %%LOCALAPPDATA%%\Tracer)")
    ap.add_argument("--models-dir", default=None, help="folder with the CLIP models")
    ap.add_argument("--host", default="127.0.0.1", help="must be 127.0.0.1 or localhost")
    ap.add_argument("--no-stdin-watch", action="store_true", help="keep running when stdin closes")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    if args.host not in ("127.0.0.1", "localhost"):
        print("tracer-engine: --host must be 127.0.0.1 or localhost", file=sys.stderr)
        return 2
    host = "127.0.0.1"

    import uvicorn

    from . import config
    from .api import create_app
    from .jobs import JobRunner

    from . import logs

    try:
        cfg = config.Config.from_env(data_dir=args.data_dir, models_dir=args.models_dir)
        _check_writable(cfg.data_dir)
    except OSError as e:
        print(f"tracer-engine: cannot use the data folder {args.data_dir or '(default)'}: "
              f"{e.strerror or e}", file=sys.stderr, flush=True)
        return 1
    logs.setup(cfg.data_dir)
    token = args.token or secrets.token_urlsafe(24)
    if not args.token:
        print(f"tracer-engine: no --token given; using {token}", file=sys.stderr, flush=True)

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        sock.bind((host, args.port))
    except OSError as e:
        print(f"tracer-engine: cannot listen on {host}:{args.port}: {e}", file=sys.stderr, flush=True)
        return 1
    sock.listen(128)
    port = sock.getsockname()[1]

    try:
        jobs = JobRunner(cfg)
        app = create_app(cfg, token, jobs)
    except Exception as e:
        logs.log.error("engine could not start: %s", logs.short(e), exc_info=True)
        print(f"tracer-engine: cannot open the index in {cfg.data_dir}: {logs.short(e)}", file=sys.stderr, flush=True)
        sock.close()
        return 1
    logs.log.info("engine %s listening on 127.0.0.1:%s", config.VERSION, port)
    ucfg = uvicorn.Config(app, log_level="warning", access_log=False, lifespan="on", server_header=False,
                          date_header=False)
    server = uvicorn.Server(ucfg)

    def announce():
        while not server.started:
            if server.should_exit:
                return
            time.sleep(0.02)
        sys.stdout.write("TRACER_READY " + json.dumps({"port": port, "version": config.VERSION}) + "\n")
        sys.stdout.flush()

    threading.Thread(target=announce, name="tracer-ready", daemon=True).start()
    if not args.no_stdin_watch and _stdin_is_pipe():
        threading.Thread(target=_watch_stdin, args=(server, jobs), name="tracer-stdin", daemon=True).start()
    try:
        server.run(sockets=[sock])
    except KeyboardInterrupt:
        pass
    finally:
        try:
            jobs.shutdown(timeout=5)
        finally:
            try:
                sock.close()
            except OSError:
                pass
            logs.log.info("engine stopped")
            logs.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
