"""Multi-recorder local registry + per-recorder credential compatibility tests.

This is the pre-runtime-cutover layer:
- one legacy singleton can be copied into recorders.json + one DPAPI blob;
- the singleton remains authoritative for 5.0.27 until RecorderContext runtime lands;
- no credential material enters recorders.json;
- registry/credential corruption fails closed;
- migration is idempotent and cleans up partial NEW state without touching the
  existing singleton on failure.
"""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

import pytest

AGENT = Path(__file__).resolve().parent.parent / "agent"
import sys
sys.path.insert(0, str(AGENT))

import credential_store as cs  # noqa: E402
import recorder_registry as rr  # noqa: E402
import windows_secret as ws  # noqa: E402


def _install_fake_crypto():
    def wjs(path, obj):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text("JSON:" + json.dumps(obj), encoding="utf-8")

    def rjs(path):
        text = Path(path).read_text(encoding="utf-8")
        if not text.startswith("JSON:"):
            raise ws.SecretError(f"corrupt DPAPI blob at {path}")
        return json.loads(text[5:])

    cs.write_json_secret = wjs
    cs.read_json_secret = rjs


class _Env:
    def __enter__(self):
        self.saved = os.environ.get("PROGRAMDATA")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["PROGRAMDATA"] = self.tmp.name
        _install_fake_crypto()
        self.wl = Path(self.tmp.name) / "WatchLog"
        self.wl.mkdir(parents=True, exist_ok=True)
        return self.wl

    def __exit__(self, *_):
        if self.saved is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = self.saved
        self.tmp.cleanup()


def _seed_singleton(wl: Path):
    ini = wl / "watchlog.ini"
    ini.write_text(
        "[watchlog]\n"
        "nvr_url = http://192.168.1.20\n"
        "nvr_username = operator\n"
        "nvr_driver = onvif\n"
        "camera_profiles_json = "
        + json.dumps([{"channel": "1", "name": "Gate", "monitored": True}])
        + "\n",
        encoding="utf-8",
    )
    cs.save_nvr_credential("operator", "safe-password")
    return ini


def test_singleton_copy_creates_registry_and_per_recorder_secret():
    with _Env() as wl:
        ini = _seed_singleton(wl)
        old_blob = cs.nvr_credential_path().read_bytes()

        changed, reg = rr.migrate_singleton_if_needed(ini)

        assert changed is True
        assert reg["schema"] == rr.SCHEMA
        assert reg["migration_state"] == "singleton-mirror"
        assert len(reg["recorders"]) == 1
        row = reg["recorders"][0]
        assert row["is_primary"] is True
        assert row["url"] == "http://192.168.1.20"
        assert row["driver"] == "onvif"
        assert row["camera_profiles"][0]["channel"] == "1"

        # Existing 5.0.27 source remains untouched until runtime cutover.
        assert cs.nvr_credential_path().read_bytes() == old_blob
        assert cs.load_nvr_credential_readonly()["password"] == "safe-password"

        copied = cs.load_recorder_credential_readonly(row["local_id"])
        assert copied["username"] == "operator"
        assert copied["password"] == "safe-password"

        raw = rr.registry_path().read_text(encoding="utf-8").lower()
        assert "safe-password" not in raw
        assert "operator" not in raw
        assert '"password"' not in raw
        assert '"username"' not in raw


def test_migration_is_idempotent_and_keeps_stable_local_identity():
    with _Env() as wl:
        ini = _seed_singleton(wl)
        first_changed, first = rr.migrate_singleton_if_needed(ini)
        second_changed, second = rr.migrate_singleton_if_needed(ini)

        assert first_changed is True
        assert second_changed is False
        assert first == second
        assert first["recorders"][0]["local_id"] == second["recorders"][0]["local_id"]
        assert len(list(cs.recorder_credentials_dir().glob("*.dpapi"))) == 1


def test_corrupt_registry_fails_closed_instead_of_recreating_identity():
    with _Env() as wl:
        ini = _seed_singleton(wl)
        rr.migrate_singleton_if_needed(ini)
        rr.registry_path().write_text("{broken", encoding="utf-8")

        with pytest.raises(rr.RegistryError):
            rr.migrate_singleton_if_needed(ini)

        # Singleton is still valid; no downgrade/delete/identity churn.
        assert cs.load_nvr_credential_readonly()["password"] == "safe-password"


def test_corrupt_per_recorder_secret_fails_closed_and_keeps_singleton():
    with _Env() as wl:
        ini = _seed_singleton(wl)
        _, reg = rr.migrate_singleton_if_needed(ini)
        rid = reg["recorders"][0]["local_id"]
        cs.recorder_credential_path(rid).write_text("BROKEN", encoding="utf-8")

        with pytest.raises(rr.RegistryError):
            rr.migrate_singleton_if_needed(ini)

        assert cs.load_nvr_credential_readonly()["password"] == "safe-password"


def test_registry_validation_rejects_secrets_duplicates_and_bad_primary_count():
    rid = "11111111-1111-4111-8111-111111111111"
    base = {
        "schema": rr.SCHEMA,
        "recorders": [{
            "local_id": rid,
            "url": "http://192.0.2.1",
            "is_primary": True,
            "camera_profiles": [],
        }],
    }
    assert rr.validate_registry(json.loads(json.dumps(base)))["recorders"][0]["local_id"] == rid

    leaked = json.loads(json.dumps(base))
    leaked["recorders"][0]["password"] = "should-never-be-here"
    with pytest.raises(rr.RegistryError):
        rr.validate_registry(leaked)

    duplicate = json.loads(json.dumps(base))
    duplicate["recorders"].append(dict(duplicate["recorders"][0]))
    with pytest.raises(rr.RegistryError):
        rr.validate_registry(duplicate)

    no_primary = json.loads(json.dumps(base))
    no_primary["recorders"][0]["is_primary"] = False
    with pytest.raises(rr.RegistryError):
        rr.validate_registry(no_primary)


def test_invalid_recorder_id_cannot_escape_secret_directory():
    with _Env():
        with pytest.raises(ws.SecretError):
            cs.recorder_credential_path("../../escape")


def test_failed_registry_publish_removes_only_new_copy(monkeypatch):
    with _Env() as wl:
        ini = _seed_singleton(wl)
        old_blob = cs.nvr_credential_path().read_bytes()

        def fail_publish(_payload):
            raise rr.RegistryError("simulated registry publish failure")

        monkeypatch.setattr(rr, "_write_registry", fail_publish)
        with pytest.raises(rr.RegistryError):
            rr.migrate_singleton_if_needed(ini)

        assert cs.nvr_credential_path().read_bytes() == old_blob
        assert cs.load_nvr_credential_readonly()["password"] == "safe-password"
        assert not rr.registry_path().exists()
        assert list(cs.recorder_credentials_dir().glob("*.dpapi")) == []


def test_no_singleton_config_is_noop():
    with _Env() as wl:
        ini = wl / "watchlog.ini"
        ini.write_text("[watchlog]\nsupabase_url = https://example.supabase.co\n", encoding="utf-8")
        changed, reg = rr.migrate_singleton_if_needed(ini)
        assert changed is False
        assert reg is None
        assert not rr.registry_path().exists()
