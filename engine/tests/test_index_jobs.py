"""Job runner: queueing, progress, cancel, failures, settings toggles; optional real CLIP run."""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path

import pytest

from conftest import build_synthetic_world, write

from tracer_engine import ai, db, scanner
from tracer_engine.config import Config, save_settings
from tracer_engine.jobs import JobRunner


def _world_noscan(tmp_path):
    from conftest import make_files

    w = make_files(tmp_path)
    cfg = Config(tmp_path / "data", tmp_path / "no-models")
    save_settings(cfg, {"timezone": "UTC"})
    con = db.connect(cfg.db_path)
    scanner.add_root(con, str(w["home"]), "Home")
    con.close()
    return cfg, w


def test_job_all_runs_steps_in_order(tmp_path):
    cfg, w = _world_noscan(tmp_path)
    save_settings(cfg, {"ocr_enabled": False})
    jr = JobRunner(cfg)
    try:
        jid = jr.submit("all")
        j = jr.wait(jid, 120)
        assert j["state"] == "done", j
        r = j["result"]
        assert list(r) == ["scan", "text", "ai", "ocr"]
        assert r["scan"]["new"] > 10
        assert r["text"]["read"] >= 3
        assert r["ai"].get("error") == "AI model files are missing" or r["ai"].get("looked_at") == 0
        assert r["ocr"] == {"skipped": "OCR is turned off in Settings"}
        assert j["started"] and j["finished"] >= j["started"]
        listed = jr.list()
        assert listed[0]["id"] == jid
        assert set(listed[0]) >= {"id", "type", "state", "step", "done", "total", "started", "finished", "result"}
    finally:
        jr.shutdown()


def test_jobs_queue_and_cancel(tmp_path, monkeypatch):
    monkeypatch.setattr(scanner, "PROGRESS_EVERY", 2)
    cfg, w = _world_noscan(tmp_path)
    for i in range(120):
        write(w["home"] / "bulk" / f"{i // 10}" / f"f{i}.txt", "x")
    gate = threading.Event()
    steps = []

    jr = JobRunner(cfg)
    try:
        # first job: a scan we cancel while it runs
        j1 = jr.submit("scan")
        j2 = jr.submit("text")
        j3 = jr.submit("scan")
        assert jr.cancel(j3)  # cancelled while queued
        deadline = time.time() + 30
        while time.time() < deadline:
            j = next(x for x in jr.list() if x["id"] == j1)
            steps.append((j["state"], j["done"]))
            if j["state"] == "running" and j["done"] > 0:
                break
            time.sleep(0.005)
        jr.cancel(j1)
        a = jr.wait(j1, 60)
        assert a["state"] in ("cancelled", "done")
        b = jr.wait(j2, 60)
        assert b["state"] == "done"
        c = jr.get(j3)
        assert c["state"] == "cancelled"
        assert not jr.cancel(j2)  # finished jobs can't be cancelled
        assert not jr.busy()
    finally:
        jr.shutdown()
    with pytest.raises(RuntimeError):
        jr.submit("scan")


def test_progress_is_reported(tmp_path, monkeypatch):
    monkeypatch.setattr(scanner, "PROGRESS_EVERY", 5)
    cfg, w = _world_noscan(tmp_path)
    for i in range(60):
        write(w["home"] / "bulk" / f"f{i}.txt", "x")
    jr = JobRunner(cfg)
    seen = set()
    try:
        jid = jr.submit("scan")
        while True:
            j = jr.get(jid)
            if j["state"] == "running":
                seen.add((j["step"], j["done"] > 0))
            if j["state"] in ("done", "failed", "cancelled"):
                break
            time.sleep(0.001)
        assert j["state"] == "done"
        assert any(s.startswith("Scanning") for s, _ in seen) or j["done"] > 0
        assert j["done"] > 0
    finally:
        jr.shutdown()


def test_failed_job_records_error(tmp_path, monkeypatch):
    cfg, w = _world_noscan(tmp_path)
    import tracer_engine.text as text_mod

    def broken(*a, **k):
        raise RuntimeError("disk on fire")

    monkeypatch.setattr(text_mod, "run_text", broken)
    jr = JobRunner(cfg)
    try:
        j = jr.wait(jr.submit("text"), 30)
        assert j["state"] == "failed"
        assert "disk on fire" in j["result"]["error"]
        # the runner keeps working after a failure
        j = jr.wait(jr.submit("scan"), 60)
        assert j["state"] == "done"
    finally:
        jr.shutdown()
    with pytest.raises(ValueError):
        JobRunner(cfg).submit("format-disk")


def test_ai_disabled_setting(tmp_path):
    cfg, w = _world_noscan(tmp_path)
    save_settings(cfg, {"ai_enabled": False})
    jr = JobRunner(cfg)
    try:
        j = jr.wait(jr.submit("ai"), 30)
        assert j["state"] == "done" and j["result"] == {"skipped": "AI is turned off in Settings"}
    finally:
        jr.shutdown()


def test_scan_only_given_roots(tmp_path):
    cfg, w = _world_noscan(tmp_path)
    write(tmp_path / "other" / "o.txt", "o")
    con = db.connect(cfg.db_path)
    rid = scanner.add_root(con, str(tmp_path / "other"), "Other")
    con.close()
    jr = JobRunner(cfg)
    try:
        j = jr.wait(jr.submit("scan", roots=[rid]), 60)
        assert j["state"] == "done" and j["result"]["new"] == 1
    finally:
        jr.shutdown()


# --------------------------------------------------------------- real CLIP ---
def _local_models() -> Path | None:
    """The CLIP model files from a PhotoVault install, if present (model files only, no user data)."""
    base = Path(os.environ.get("LOCALAPPDATA", "")) / "PhotoVault" / "models"
    return base if ai.clip_cache(base) else None


def test_models_available_false(tmp_path):
    assert not ai.models_available(Config(tmp_path, tmp_path / "nothing"))


@pytest.mark.skipif(_local_models() is None, reason="CLIP model files not available")
def test_run_ai_with_real_model(tmp_path, con_of):
    w = build_synthetic_world(tmp_path)
    w["cfg"].models_dir = _local_models()
    assert ai.models_available(w["cfg"])
    con = con_of(w)
    # one more photo that should end up Unsorted -> maybe Personal
    res = ai.run_ai(con, w["cfg"])
    assert res["looked_at"] >= 3, res
    rows = con.execute("SELECT f.id, f.mtime, f.clip_state, c.vec FROM files f JOIN clip c ON c.file_id=f.id").fetchall()
    assert len(rows) == res["looked_at"]
    for r in rows:
        assert r["clip_state"] == 1 and len(r["vec"]) == 512 * 2
        from tracer_engine.previews import thumb_path

        assert thumb_path(w["cfg"], r["id"], r["mtime"]).exists()
    assert con.execute("SELECT count(*) FROM tags WHERE src='ai'").fetchone()[0] >= res["looked_at"]
    # code-repo photos are skipped
    hero = con.execute("SELECT clip_state FROM files WHERE name='hero.png'").fetchone()[0]
    assert hero == 0
    clip = ai.get_clip(w["cfg"].models_dir)
    q = clip.embed_texts(["a screenshot with text"])
    assert q.shape == (1, 512)
    assert ai.run_ai(con, w["cfg"]) == {"looked_at": 0}


def test_job_history_survives_restart(tmp_path):
    from tracer_engine.config import Config
    from tracer_engine.jobs import JobRunner

    cfg = Config.from_env(data_dir=tmp_path / "data")
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    r = JobRunner(cfg)
    jid = r.submit("scan")
    r.wait(jid, 120)
    r.shutdown()
    r2 = JobRunner(cfg)
    try:
        assert any(j["id"] == jid and j["state"] in ("done", "failed") for j in r2.list())
        assert r2.submit("scan") > jid
    finally:
        r2.shutdown()
