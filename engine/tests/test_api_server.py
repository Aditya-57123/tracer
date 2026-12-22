"""server.py: prints TRACER_READY once listening, answers with the token, exits when stdin closes."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ENGINE = Path(__file__).resolve().parent.parent


def _start(tmp_path, *extra):
    env = {**os.environ, "PYTHONUNBUFFERED": "1", "TRACER_MODELS": str(tmp_path / "no-models")}
    return subprocess.Popen(
        [sys.executable, "-m", "tracer_engine.server", "--port", "0", "--token", "srv-tok",
         "--data-dir", str(tmp_path / "data"), "--models-dir", str(tmp_path / "no-models"), *extra],
        cwd=str(ENGINE), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def _ready(p) -> dict:
    line = p.stdout.readline().decode().strip()
    assert line.startswith("TRACER_READY "), (line, p.stderr.read().decode() if p.poll() is not None else "")
    info = json.loads(line[len("TRACER_READY "):])
    assert set(info) == {"port", "version"} and info["port"] > 0
    return info


def _get(port, path, token="srv-tok"):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"X-Tracer-Token": token})
    with urllib.request.urlopen(req, timeout=10) as r:
        return r.status, json.loads(r.read())


def test_ready_line_serves_and_exits_on_stdin_eof(tmp_path):
    p = _start(tmp_path)
    try:
        info = _ready(p)
        status, body = _get(info["port"], "/api/health")
        assert status == 200 and body == {"ok": True, "version": info["version"]}
        try:
            _get(info["port"], "/api/health", token="wrong")
            raise AssertionError("wrong token accepted")
        except urllib.error.HTTPError as e:
            assert e.code == 401
        assert (tmp_path / "data" / "tracer.db").exists()
        p.stdin.close()  # the app quit
        assert p.wait(timeout=20) == 0
        assert p.stdout.read().decode().strip() == ""  # exactly one line on stdout
    finally:
        if p.poll() is None:
            p.kill()


def test_no_stdin_watch_keeps_running(tmp_path):
    p = _start(tmp_path, "--no-stdin-watch")
    try:
        info = _ready(p)
        p.stdin.close()
        time.sleep(1.5)
        assert p.poll() is None
        assert _get(info["port"], "/api/health")[0] == 200
    finally:
        p.kill()
        p.wait(timeout=10)


def test_refuses_non_local_host(tmp_path):
    r = subprocess.run([sys.executable, "-m", "tracer_engine.server", "--host", "0.0.0.0", "--token", "x",
                        "--data-dir", str(tmp_path / "data")], cwd=str(ENGINE), capture_output=True, timeout=60)
    assert r.returncode == 2 and b"TRACER_READY" not in r.stdout
