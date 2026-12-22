"""Rules: defaults are generic, user rules merge in, classification paths, kinds, secrets; config/settings."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from tracer_engine import rules as R
from tracer_engine.config import VERSION, Config, load_settings, save_settings

REPO = Path(__file__).resolve().parents[2]


def cfg_with(tmp_path, user: dict | None = None) -> Config:
    cfg = Config(tmp_path / "data", None)
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    if user is not None:
        cfg.rules_path.write_text(json.dumps(user), encoding="utf-8")
    return cfg


def test_default_rules_are_generic_and_bundled():
    repo_default = (REPO / "rules" / "default.json").read_text(encoding="utf-8")
    bundled = (REPO / "engine" / "tracer_engine" / "rules_default.json").read_text(encoding="utf-8")
    assert json.loads(repo_default) == json.loads(bundled)
    low = repo_default.lower()
    for personal in ("helios", "zephyr", "riverside", "acme", "garden planner"):
        assert personal not in low
    d = json.loads(repo_default)
    assert d["projects"] == []
    assert {"Personal", "Office", "Projects", "Unsorted", "Keys & secrets", "Code repos"} <= set(d["areas"])
    names = {g["name"] for g in d["office_groups"]}
    assert {"Hiring & resumes", "HR & appraisal", "Finance", "Legal & contracts"} <= names


def test_personal_example_merges(tmp_path):
    example = json.loads((REPO / "rules" / "personal.example.json").read_text(encoding="utf-8"))
    rules = R.load_rules(cfg_with(tmp_path, example))
    assert rules.classify(["Work", "Helios_build_notes.pdf"], "Helios_build_notes.pdf", "Documents") == \
        ("Projects", "Helios")
    assert rules.classify(["x", "riverside visit.docx"], "riverside visit.docx", "Documents") == ("Office", "Riverside office")
    assert rules.classify(["x", "Acme letterhead.docx"], "Acme letterhead.docx", "Documents") == ("Office", "")
    assert rules.classify(["dad 70th.jpg"], "dad 70th.jpg", "Photos")[0] == "Personal"
    # defaults are still there
    assert rules.classify(["cv_john.pdf"], "cv_john.pdf", "Documents") == ("Office", "Hiring & resumes")
    # without the personal file those words mean nothing
    plain = R.load_rules(cfg_with(tmp_path / "b"))
    assert plain.classify(["Helios_build_notes.pdf"], "Helios_build_notes.pdf", "Documents") == ("Unsorted", "")


def test_merge_semantics():
    base = R.default_rules_data()
    user = {
        "projects": [{"name": "Zeta", "keywords": ["zeta app", "zt"]}],
        "office_groups": [{"name": "Finance", "disabled": True},
                          {"name": "Hiring & resumes", "match": r"\btalent\b"}],
        "areas": ["Hobbies"],
        "personal_extra": r"\bguitar\b",
        "work_onedrive_folders": {"Whiteboards": "Whiteboards"},
    }
    m = R.merge_rules(base, user)
    assert m["projects"][0]["name"] == "Zeta"
    assert "Finance" not in {g["name"] for g in m["office_groups"]}
    assert m["areas"][0] == "Hobbies" and "Unsorted" in m["areas"]
    assert "guitar" in m["personal"] and "wedding" in m["personal"]
    assert m["work_onedrive_folders"]["Microsoft Teams"] == "Teams files"
    r = R.Rules(m)
    assert r.classify(["ZetaApp design.pdf"], "ZetaApp design.pdf", "Documents") == ("Projects", "Zeta")
    assert r.classify(["zt-notes.txt"], "zt-notes.txt", "Documents") == ("Projects", "Zeta")
    assert r.classify(["talent pool.xlsx"], "talent pool.xlsx", "Documents") == ("Office", "Hiring & resumes")
    assert r.classify(["resume.pdf"], "resume.pdf", "Documents") == ("Unsorted", "")  # user's match replaced it
    assert r.classify(["invoice 22.pdf"], "invoice 22.pdf", "Documents")[0] != "Office"  # Finance disabled
    assert r.classify(["guitar chords.pdf"], "guitar chords.pdf", "Documents")[0] == "Personal"


def test_path_rules():
    r = R.load_rules()
    c = r.classify
    assert c(["_Duplicates", "a", "x.jpg"], "x.jpg", "Photos") == ("Duplicates", "")
    assert c(["Sorted", "Projects", "Beta", "Documents", "x.pdf"], "x.pdf", "Documents") == ("Projects", "Beta")
    assert c(["Projects", "Photos", "x.jpg"], "x.jpg", "Photos") == ("Projects", "")
    assert c(["Projects", "2024", "x.jpg"], "x.jpg", "Photos") == ("Projects", "")
    assert c(["Personal", "Family", "x.jpg"], "x.jpg", "Photos") == ("Personal", "")
    assert c(["Downloads", "Telegram Desktop", "v.mp4"], "v.mp4", "Videos") == ("Telegram", "")
    assert c(["Backup", "old.doc"], "old.doc", "Documents", "drive", True) == ("Old backups", "Backup")
    assert c(["Backup", "old.doc"], "old.doc", "Documents", "folder", False) == ("Unsorted", "")
    assert c(["OneDrive - Acme Ltd", "Pictures", "Screenshots", "s.png"], "s.png", "Photos") == \
        ("Office", "Screenshots")
    assert c(["OneDrive - Acme Ltd", "Recordings", "m.mp4"], "m.mp4", "Videos") == ("Office", "Meeting recordings")
    assert c(["OneDrive - Acme Ltd", "misc", "a.txt"], "a.txt", "Documents") == ("Office", "Work OneDrive")
    assert c(["myrepo", "docs", "a.pdf"], "a.pdf", "Documents", "code") == ("Code repos", "myrepo")
    assert c(["Photos", "2020", "a.jpg"], "a.jpg", "Photos", "library") == ("Photo library", "Photos")
    assert c(["deploy notes.txt"], "deploy notes.txt", "Documents") == ("Deployment", "")
    assert c(["tool.msi"], "tool.msi", "Installers") == ("Software & installers", "")
    assert c(["wedding album.pdf"], "wedding album.pdf", "Documents") == ("Personal", "")
    assert c(["logo.svg"], "logo.svg", "Design files") == ("Design & logos", "")
    assert c(["x", "id_rsa"], "id_rsa", "Keys & certificates") == ("Keys & secrets", "")
    assert c(["recovery codes github.txt"], "recovery codes github.txt", "Documents") == ("Keys & secrets", "")


def test_code_root_project_from_rules(tmp_path):
    rules = R.load_rules(cfg_with(tmp_path, {"projects": [{"name": "Gamma", "match": "gamma"}]}))
    assert rules.classify(["gamma-backend", "a.pdf"], "a.pdf", "Documents", "code") == ("Code repos", "Gamma")


def test_kind_label_and_secret():
    k = R.kind_label
    assert k("a.JPG") == "Photos" and k("a.cr2") == "Photos" and k("a.heic") == "Photos"
    assert k("a.mp4") == "Videos" and k("a.pdf") == "Documents" and k("a.docx") == "Documents"
    assert k("a.zip") == "Archives" and k("a.mp3") == "Audio" and k("a.psd") == "Design files"
    assert k("a.py") == "Code & data" and k("package.json") == "Code & data" and k("Makefile") == "Code & data"
    assert k("a.pem") == "Keys & certificates" and k(".env") == "Keys & certificates"
    assert k("a.exe") == "Installers" and k("a.dcm") == "DICOM scans" and k("a.eml") == "Web pages & emails"
    assert k("a.weird") == "Other" and k("noext") == "Other"
    for s in ("server.pem", "x.pfx", ".env", ".env.local", "my_passwords.xlsx", "AWS access keys.csv",
              "github-recovery-codes.txt", "api key.txt", "client_secret.json", "token.txt", "credentials.json"):
        assert R.is_secret(s), s
    for s in ("photo.jpg", "report.pdf", "tokenizer.json", "secretary notes.docx".replace("secretary", "minutes")):
        assert not R.is_secret(s), s


def test_bad_user_rules_file_is_ignored(tmp_path):
    cfg = cfg_with(tmp_path)
    cfg.rules_path.write_text("{not json", encoding="utf-8")
    assert R.load_rules(cfg).classify(["a.txt"], "a.txt", "Documents") == ("Unsorted", "")
    with pytest.raises(ValueError):
        R.save_user_rules(cfg, {"projects": [{"name": "X", "match": "("}]})
    R.save_user_rules(cfg, {"projects": [{"name": "X", "keywords": ["xylo"]}]})
    assert R.load_rules(cfg).classify(["xylo.txt"], "xylo.txt", "Documents") == ("Projects", "X")


def test_config_and_settings(tmp_path, monkeypatch):
    assert VERSION == "0.1.0"
    monkeypatch.setenv("TRACER_MODELS", str(tmp_path / "m"))
    cfg = Config.from_env(data_dir=tmp_path / "d")
    assert cfg.models_dir == tmp_path / "m"
    assert cfg.db_path == tmp_path / "d" / "tracer.db"
    assert cfg.thumbs_dir == tmp_path / "d" / "thumbs"
    assert cfg.settings_path.name == "settings.json" and cfg.rules_path.name == "rules.json"
    assert Config.from_env(data_dir=tmp_path / "d", models_dir=tmp_path / "x").models_dir == tmp_path / "x"
    s = load_settings(cfg)
    assert s["theme"] == "dark" and s["accent"] == "#6d8cff" and s["density"] == "comfortable"
    assert s["ai_enabled"] is True and s["ocr_enabled"] is True and s["first_run_done"] is False
    assert "node_modules" in s["skip_dirs"]
    assert s["timezone"]
    save_settings(cfg, {"theme": "paper", "timezone": "Asia/Tokyo", "skip_dirs": ["junk"]})
    s = load_settings(cfg)
    assert (s["theme"], s["timezone"], s["skip_dirs"]) == ("paper", "Asia/Tokyo", ["junk"])
    save_settings(cfg, {"timezone": "Not/AZone"})
    assert load_settings(cfg)["timezone"] != "Not/AZone"


def test_settings_skip_dirs_used_by_scanner(tmp_path):
    from conftest import write

    from tracer_engine import db, scanner

    cfg = Config(tmp_path / "data", None)
    save_settings(cfg, {"skip_dirs": ["junk"], "timezone": "UTC"})
    write(tmp_path / "r" / "junk" / "a.txt", "x")
    write(tmp_path / "r" / "node_modules" / "b.txt", "x")  # no longer in the user's skip list
    write(tmp_path / "r" / "$RECYCLE.BIN" / "c.txt", "x")  # always skipped
    con = db.connect(cfg.db_path)
    scanner.add_root(con, str(tmp_path / "r"))
    scanner.scan(con, cfg, R.load_rules(cfg))
    assert {r[0] for r in con.execute("SELECT name FROM files")} == {"b.txt"}
    con.close()


def test_db_schema(tmp_path):
    from tracer_engine import db

    con = db.connect(tmp_path / "x.db")
    assert con.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    assert con.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0] == str(db.SCHEMA_VERSION)
    cols = {r[1] for r in con.execute("PRAGMA table_info(files)")}
    for c in ("id", "root_id", "rel", "name", "ext", "kind", "size", "mtime", "date", "year", "month", "date_src",
              "area", "project", "area_by", "folder", "cloud", "qhash", "dup", "camera", "width", "height",
              "text_state", "ocr_state", "clip_state", "seen"):
        assert c in cols
    rcols = {r[1] for r in con.execute("PRAGMA table_info(roots)")}
    assert {"id", "path", "label", "volume", "kind", "online", "last_scan", "added"} <= rcols
    sql = con.execute("SELECT sql FROM sqlite_master WHERE name='fts_tri'").fetchone()[0]
    assert "trigram" in sql
    con.close()
    con = db.connect(tmp_path / "x.db")  # reopening is fine
    assert db.file_path(con, 12345) is None
    con.close()
