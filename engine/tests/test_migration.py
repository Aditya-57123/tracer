"""Data from the app's old names (Pika, Atlas) carries over to Tracer."""
from tracer_engine.config import Config


def _old_index(base):
    old = base / "Atlas"
    (old / "thumbs").mkdir(parents=True)
    (old / "thumbs" / "1.jpg").write_bytes(b"x")
    for sfx in ("", "-wal", "-shm"):
        (old / f"atlas.db{sfx}").write_bytes(b"db" + sfx.encode())
    (old / "settings.json").write_text('{"theme": "paper"}')
    return old


def test_old_folder_moves_and_db_is_renamed(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    old = _old_index(tmp_path)
    cfg = Config.from_env()
    new = tmp_path / "Tracer"
    assert cfg.data_dir == new
    assert cfg.db_path.read_bytes() == b"db"
    assert (new / "tracer.db-wal").read_bytes() == b"db-wal"
    assert (new / "tracer.db-shm").read_bytes() == b"db-shm"
    assert (new / "thumbs" / "1.jpg").exists()
    assert (new / "settings.json").read_text() == '{"theme": "paper"}'
    assert not old.exists()


def test_merges_when_shell_already_made_the_logs_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    old = _old_index(tmp_path)
    (old / "logs").mkdir()
    (old / "logs" / "engine.log").write_text("old")
    (tmp_path / "Tracer" / "logs").mkdir(parents=True)
    cfg = Config.from_env()
    assert cfg.db_path.read_bytes() == b"db"
    assert (tmp_path / "Tracer" / "thumbs" / "1.jpg").exists()
    assert (old / "logs" / "engine.log").exists()  # kept behind, not overwritten


def test_existing_tracer_index_wins(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    _old_index(tmp_path)
    new = tmp_path / "Tracer"
    new.mkdir()
    (new / "tracer.db").write_bytes(b"new")
    cfg = Config.from_env()
    assert cfg.db_path.read_bytes() == b"new"
    assert (tmp_path / "Atlas" / "atlas.db").exists()


def test_explicit_data_dir_is_left_alone(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    _old_index(tmp_path)
    cfg = Config.from_env(data_dir=tmp_path / "custom")
    assert cfg.data_dir == tmp_path / "custom"
    assert (tmp_path / "Atlas" / "atlas.db").exists()


def test_pika_folder_is_migrated_and_preferred_over_atlas(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    _old_index(tmp_path)  # an older Atlas index
    pika = tmp_path / "Pika"
    (pika / "thumbs").mkdir(parents=True)
    for sfx in ("", "-wal", "-shm"):
        (pika / f"pika.db{sfx}").write_bytes(b"pika" + sfx.encode())
    cfg = Config.from_env()
    assert cfg.db_path == tmp_path / "Tracer" / "tracer.db"
    assert cfg.db_path.read_bytes() == b"pika"
    assert (tmp_path / "Tracer" / "tracer.db-wal").read_bytes() == b"pika-wal"
    assert not pika.exists()
    assert (tmp_path / "Atlas" / "atlas.db").exists()  # the older index is left alone
