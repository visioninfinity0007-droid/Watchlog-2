"""Post-install Manage Recorders backend contracts.

No real network/cloud/hardware is used. The tests exercise the same local
registry + protected credential paths the GUI will call.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from pathlib import Path

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import credential_store as cs  # noqa: E402
import recorder_registry as rr  # noqa: E402
import setup_backend as sb  # noqa: E402
import windows_secret as ws  # noqa: E402


def _install_fake_crypto():
    def wjs(path, obj):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text("JSON:" + json.dumps(obj), encoding="utf-8")

    def rjs(path):
        text = Path(path).read_text(encoding="utf-8")
        if not text.startswith("JSON:"):
            raise ws.SecretError(f"corrupt blob at {path}")
        return json.loads(text[5:])

    cs.write_json_secret = wjs
    cs.read_json_secret = rjs
    cs.unprotect_bytes = lambda b: b


class _Env:
    def __enter__(self):
        self.saved = os.environ.get("PROGRAMDATA")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["PROGRAMDATA"] = self.tmp.name
        _install_fake_crypto()
        self.root = Path(self.tmp.name) / "WatchLog"
        self.root.mkdir(parents=True, exist_ok=True)
        self.ini = self.root / "watchlog.ini"
        return self

    def __exit__(self, *args):
        if self.saved is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = self.saved
        self.tmp.cleanup()


def _legacy(env: _Env):
    env.ini.write_text(
        "[watchlog]\n"
        "nvr_url = http://192.0.2.10\n"
        "nvr_driver = onvif\n",
        encoding="utf-8",
    )
    cs.save_nvr_credential("legacy-admin", "legacy-pw")


def _proven(url="http://192.0.2.20", vendor="Dahua", model="TEST-B"):
    return {
        "url": url,
        "vendor": vendor,
        "model": model,
        "firmware": "1.0",
        "serial": "SERIAL-B",
        "driver": "dahua-cgi",
        "verified_against_hardware": True,
        "channels": [
            {"channel": "1", "name": "Camera 1"},
            {"channel": "2", "name": "Camera 2"},
        ],
        "capabilities": None,
    }


def test_list_stages_legacy_singleton_without_exposing_secret():
    with _Env() as env:
        _legacy(env)
        rows = sb.list_managed_recorders(env.ini)
        assert len(rows) == 1
        row = rows[0]
        assert row["is_primary"] is True
        assert row["credential_state"] == "available"
        assert row["url"] == "http://192.0.2.10"
        raw = json.dumps(rows)
        assert "legacy-admin" not in raw
        assert "legacy-pw" not in raw


def test_add_second_verified_recorder_is_local_and_secret_free():
    with _Env() as env:
        _legacy(env)
        sb.list_managed_recorders(env.ini)
        out = sb.add_managed_recorder(
            env.ini,
            "192.0.2.20",
            "dock-user",
            "dock-pw",
            display_name="Loading Dock Recorder",
            verified_recorder=_proven(),
        )
        assert out["display_name"] == "Loading Dock Recorder"
        assert out["is_primary"] is False
        assert out["cloud_linked"] is False
        assert out["credential_state"] == "available"
        assert len(out["channels"]) == 2
        assert out["verified_against_hardware"] is True
        assert "dock-user" not in json.dumps(out)
        assert "dock-pw" not in json.dumps(out)

        rows = rr.recorders()
        assert len(rows) == 2
        added = rr.recorder(out["local_id"])
        assert added["url"] == "http://192.0.2.20"
        assert added["vendor"] == "Dahua"
        assert cs.load_recorder_credential(out["local_id"])["password"] == "dock-pw"


def test_manage_flow_promotes_then_disables_old_primary_without_delete():
    with _Env() as env:
        _legacy(env)
        primary = sb.list_managed_recorders(env.ini)[0]
        second = sb.add_managed_recorder(
            env.ini, "192.0.2.20", "u2", "p2",
            display_name="Recorder 2", verified_recorder=_proven(),
        )

        try:
            sb.disable_managed_recorder(primary["local_id"])
            assert False, "primary disable must fail until another recorder is promoted"
        except ValueError as exc:
            assert "choose another primary" in str(exc).lower()

        promoted = sb.make_managed_recorder_primary(second["local_id"])
        assert promoted["is_primary"] is True

        disabled = sb.disable_managed_recorder(primary["local_id"])
        assert disabled["is_configured"] is False
        assert rr.recorder(primary["local_id"]) is not None
        assert cs.load_recorder_credential(primary["local_id"])["password"] == "legacy-pw"


def test_rename_does_not_touch_credential():
    with _Env() as env:
        _legacy(env)
        row = sb.list_managed_recorders(env.ini)[0]
        before = cs.recorder_credential_path(row["local_id"]).read_bytes()
        renamed = sb.rename_managed_recorder(row["local_id"], "Front Building Recorder")
        assert renamed["display_name"] == "Front Building Recorder"
        assert cs.recorder_credential_path(row["local_id"]).read_bytes() == before


def test_replace_one_credential_does_not_change_sibling():
    with _Env() as env:
        _legacy(env)
        primary = sb.list_managed_recorders(env.ini)[0]
        second = sb.add_managed_recorder(
            env.ini, "192.0.2.20", "u2", "p2",
            display_name="Recorder 2", verified_recorder=_proven(),
        )

        sb.replace_managed_recorder_credential(
            second["local_id"], "u2-new", "p2-new"
        )
        assert cs.load_recorder_credential(second["local_id"])["username"] == "u2-new"
        assert cs.load_recorder_credential(second["local_id"])["password"] == "p2-new"
        assert cs.load_recorder_credential(primary["local_id"])["password"] == "legacy-pw"


def test_enable_fails_closed_when_its_credential_is_missing():
    with _Env() as env:
        _legacy(env)
        sb.list_managed_recorders(env.ini)
        second = sb.add_managed_recorder(
            env.ini, "192.0.2.20", "u2", "p2",
            display_name="Recorder 2", verified_recorder=_proven(),
        )
        sb.disable_managed_recorder(second["local_id"])
        cs.delete_recorder_credential(second["local_id"])
        try:
            sb.enable_managed_recorder(second["local_id"])
            assert False, "enable must not fall back to another recorder credential"
        except ws.SecretError:
            pass
        assert rr.recorder(second["local_id"])["is_configured"] is False


def test_add_rejects_proof_for_different_selected_host():
    with _Env() as env:
        _legacy(env)
        sb.list_managed_recorders(env.ini)
        try:
            sb.add_managed_recorder(
                env.ini,
                "192.0.2.99",
                "u2",
                "p2",
                verified_recorder=_proven("http://192.0.2.20"),
            )
            assert False, "verified result from another recorder address must be rejected"
        except ValueError:
            pass
        assert len(rr.recorders()) == 1


def test_verified_credential_repair_updates_only_that_recorder():
    with _Env() as env:
        _legacy(env)
        primary = sb.list_managed_recorders(env.ini)[0]
        second = sb.add_managed_recorder(
            env.ini, "192.0.2.20", "u2", "p2",
            display_name="Recorder 2", verified_recorder=_proven(),
        )

        repaired = sb.repair_managed_recorder_credential(
            second["local_id"],
            "u2-new",
            "p2-new",
            verified_recorder=_proven(
                url="http://192.0.2.20", vendor="Dahua", model="TEST-B2"
            ),
        )
        assert repaired["model"] == "TEST-B2"
        assert cs.load_recorder_credential(second["local_id"])["password"] == "p2-new"
        assert cs.load_recorder_credential(primary["local_id"])["password"] == "legacy-pw"


def test_failed_credential_verification_cannot_overwrite_existing_secret(monkeypatch):
    with _Env() as env:
        _legacy(env)
        sb.list_managed_recorders(env.ini)
        second = sb.add_managed_recorder(
            env.ini, "192.0.2.20", "u2", "known-good",
            display_name="Recorder 2", verified_recorder=_proven(),
        )

        def fail(*_args, **_kwargs):
            raise ValueError("The recorder rejected that username or password.")

        monkeypatch.setattr(sb, "test_recorder", fail)
        try:
            sb.repair_managed_recorder_credential(
                second["local_id"], "u2", "wrong-password"
            )
            assert False, "failed proof must not replace the protected credential"
        except ValueError:
            pass

        assert cs.load_recorder_credential(second["local_id"])["password"] == "known-good"
