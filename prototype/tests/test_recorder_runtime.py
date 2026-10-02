"""RecorderContext isolation contracts.

No threads/drivers are started here. These tests prove the configuration and
credential isolation that the later collector/health/recovery fan-out will rely on.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from pathlib import Path
from types import SimpleNamespace

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import credential_store as cs  # noqa: E402
import recorder_registry as rr  # noqa: E402
import recorder_runtime as rt  # noqa: E402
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


class _Env:
    def __enter__(self):
        self.saved = os.environ.get("PROGRAMDATA")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["PROGRAMDATA"] = self.tmp.name
        _install_fake_crypto()
        return Path(self.tmp.name) / "WatchLog"

    def __exit__(self, *args):
        if self.saved is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = self.saved
        self.tmp.cleanup()


def _base():
    return SimpleNamespace(
        nvr_url="legacy-url",
        nvr_driver="legacy-driver",
        nvr_username="legacy-user",
        nvr_password="legacy-password",
        heartbeat_seconds=60,
        recovery_enabled=True,
    )


def _seed_two():
    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    cs.save_recorder_credential(a, "user-a", "pw-a")
    cs.save_recorder_credential(b, "user-b", "pw-b")
    rr.save_registry({
        "schema": rr.REGISTRY_SCHEMA,
        "recorders": [
            {
                "local_id": a,
                "cloud_recorder_id": "11111111-1111-1111-1111-111111111111",
                "display_name": "Recorder A",
                "url": "http://192.0.2.10",
                "driver": "onvif",
                "vendor": "Hikvision",
                "model": "A",
                "is_primary": True,
                "is_configured": True,
            },
            {
                "local_id": b,
                "cloud_recorder_id": "22222222-2222-2222-2222-222222222222",
                "display_name": "Recorder B",
                "url": "http://192.0.2.20",
                "driver": "dahua-cgi",
                "vendor": "Dahua",
                "model": "B",
                "is_primary": False,
                "is_configured": True,
            },
        ],
    })
    return a, b


def test_contexts_bind_independent_credentials_and_urls():
    with _Env():
        a, b = _seed_two()
        base = _base()
        contexts = rt.load_contexts(base)
        assert [c.local_id for c in contexts] == [a, b]

        ca, cb = contexts
        assert ca.config.nvr_url == "http://192.0.2.10"
        assert ca.config.nvr_username == "user-a"
        assert ca.config.nvr_password == "pw-a"
        assert ca.config.nvr_driver == "onvif"

        assert cb.config.nvr_url == "http://192.0.2.20"
        assert cb.config.nvr_username == "user-b"
        assert cb.config.nvr_password == "pw-b"
        assert cb.config.nvr_driver == "dahua-cgi"

        # Shared/global config remains inherited without mutating the original.
        assert ca.config.heartbeat_seconds == 60
        assert cb.config.heartbeat_seconds == 60
        assert base.nvr_url == "legacy-url"
        assert base.nvr_username == "legacy-user"


def test_context_holders_are_isolated():
    with _Env():
        _seed_two()
        ca, cb = rt.load_contexts(_base())
        ca.holder["recorder_live_at"] = 123
        assert "recorder_live_at" not in cb.holder
        assert ca.holder["recorder_local_id"] != cb.holder["recorder_local_id"]


def test_cloud_descriptor_contains_no_secret_or_local_address():
    with _Env():
        _seed_two()
        ca, cb = rt.load_contexts(_base())
        for ctx in (ca, cb):
            payload = ctx.cloud_descriptor()
            raw = json.dumps(payload)
            assert "password" not in raw.lower()
            assert "username" not in raw.lower()
            assert "192.0.2." not in raw
            assert payload["local_key"] == ctx.local_id
            assert payload["display_name"] == ctx.display_name


def test_corrupt_one_context_fails_whole_registry_load_closed():
    with _Env():
        _, b = _seed_two()
        cs.recorder_credential_path(b).write_text("CORRUPT", encoding="utf-8")
        try:
            rt.load_contexts(_base())
            assert False, "registry load must fail rather than omit/fallback Recorder B"
        except ws.SecretError:
            pass


def test_reload_credential_is_recorder_specific():
    with _Env():
        a, b = _seed_two()
        ca, cb = rt.load_contexts(_base())
        cs.save_recorder_credential(a, "user-a2", "pw-a2")
        ca.reload_credential()
        assert ca.config.nvr_username == "user-a2"
        assert ca.config.nvr_password == "pw-a2"
        assert cb.config.nvr_username == "user-b"
        assert cb.config.nvr_password == "pw-b"
        assert ca.credential_generation() != "absent"


def test_exactly_one_primary_required_for_contexts():
    with _Env():
        a, b = str(uuid.uuid4()), str(uuid.uuid4())
        cs.save_recorder_credential(a, "a", "a")
        cs.save_recorder_credential(b, "b", "b")
        # Save a valid registry first then edit it manually into a corrupt/no-primary
        # state so load_contexts itself is still defensive if registry validation is bypassed.
        rr.save_registry({
            "schema": rr.REGISTRY_SCHEMA,
            "recorders": [{
                "local_id": a, "display_name": "A", "url": "", "driver": "auto",
                "is_primary": True, "is_configured": True,
            }],
        })
        raw = {
            "schema": rr.REGISTRY_SCHEMA,
            "recorders": [
                {"local_id": a, "display_name": "A", "url": "", "driver": "auto",
                 "is_primary": False, "is_configured": True},
                {"local_id": b, "display_name": "B", "url": "", "driver": "auto",
                 "is_primary": False, "is_configured": True},
            ],
        }
        rr.registry_path().write_text(json.dumps(raw), encoding="utf-8")
        try:
            rt.load_contexts(_base())
            assert False, "no-primary registry must fail"
        except ValueError:
            pass


def test_sync_cloud_identity_persists_mapping_and_reloads_context():
    with _Env():
        local_id = str(uuid.uuid4())
        cloud_id = "33333333-3333-3333-3333-333333333333"
        cs.save_recorder_credential(local_id, "operator", "pw")
        rr.save_registry({
            "schema": rr.REGISTRY_SCHEMA,
            "recorders": [{
                "local_id": local_id,
                "cloud_recorder_id": None,
                "display_name": "Primary Recorder",
                "url": "http://192.0.2.30",
                "driver": "onvif",
                "vendor": "Hikvision",
                "model": "TEST",
                "is_primary": True,
                "is_configured": True,
            }],
        })
        base = _base()
        contexts = rt.load_contexts(base)
        calls = []

        class Cloud:
            def call(self, name, **kwargs):
                calls.append((name, kwargs))
                assert name == "wl_sync_recorders"
                payload = kwargs["p_recorders"]
                assert len(payload) == 1
                assert payload[0]["local_key"] == local_id
                raw = json.dumps(payload)
                assert "operator" not in raw and "pw" not in raw
                return {local_id: cloud_id}

        refreshed = rt.sync_cloud_identity(
            base,
            {"agent_id": "agent", "agent_key": "key"},
            Cloud(),
            contexts=contexts,
        )

        assert len(calls) == 1
        assert len(refreshed) == 1
        assert refreshed[0].cloud_recorder_id == cloud_id
        assert refreshed[0].config.recorder_cloud_id == cloud_id
        assert rr.primary_recorder()["cloud_recorder_id"] == cloud_id
