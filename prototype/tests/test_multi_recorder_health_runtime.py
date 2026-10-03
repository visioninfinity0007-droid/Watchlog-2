"""Recorder-aware health/recovery runtime contracts.

These tests do not start multiple workers. They prove that once a RecorderContext
is supplied, every health/recovery write carries exactly that recorder identity
while singleton behavior remains available.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from datetime import datetime, timezone, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import backfill  # noqa: E402
import credential_store as cs  # noqa: E402
import recorder_registry as rr  # noqa: E402
import recorder_runtime as rt  # noqa: E402
import recovery  # noqa: E402
import watchlog_agent as core  # noqa: E402
import windows_secret as ws  # noqa: E402


RID = "11111111-1111-1111-1111-111111111111"


def _install_fake_crypto():
    def wjs(path, obj):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text("JSON:" + json.dumps(obj), encoding="utf-8")

    def rjs(path):
        text = Path(path).read_text(encoding="utf-8")
        if not text.startswith("JSON:"):
            raise ws.SecretError("corrupt")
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


def _base_cfg(base_dir: Path):
    return SimpleNamespace(
        nvr_url="legacy",
        nvr_driver="auto",
        nvr_username="legacy",
        nvr_password="legacy",
        heartbeat_seconds=60,
        recovery_enabled=True,
        last_live_path=base_dir / "last_live.json",
        health_store_path=base_dir / "health.sqlite",
    )


def test_recorder_context_gets_independent_last_live_path():
    with _Env() as wl:
        wl.mkdir(parents=True, exist_ok=True)
        local_id = str(uuid.uuid4())
        cs.save_recorder_credential(local_id, "user", "pw")
        rr.save_registry({
            "schema": rr.REGISTRY_SCHEMA,
            "recorders": [{
                "local_id": local_id,
                "cloud_recorder_id": RID,
                "display_name": "Recorder A",
                "url": "http://192.0.2.10",
                "driver": "onvif",
                "is_primary": True,
                "is_configured": True,
            }],
        })
        base = _base_cfg(wl)
        ctx = rt.load_contexts(base)[0]
        assert ctx.config.last_live_path != base.last_live_path
        assert local_id in ctx.config.last_live_path.name
        assert ctx.config.last_live_path.parent == base.last_live_path.parent


def test_health_persistence_carries_recorder_identity():
    with _Env() as wl:
        cfg = _base_cfg(wl)
        cfg.recorder_cloud_id = RID
        state = {"agent_id": "agent-a"}
        holder = {}

        cam = {
            "cameras": [{
                "channel": "1",
                "health": "offline",
                "reason": "nvr_unreachable",
                "source": "probe",
            }]
        }
        assessment = {"nvr": {"state": "offline"}}
        core.persist_health(holder, state, cfg, cam, assessment)

        rs = {
            "recording": {
                "channels": [{
                    "channel": "1",
                    "state": "not_recording",
                    "reason": "not_recording",
                }]
            },
            "storage": {"state": "fault", "reason": "disk_error"},
        }
        core.persist_recording_storage(holder, state, cfg, rs)

        batch = holder["store"].export_batch(20)
        assert batch["transitions"]
        assert batch["checkpoints"]
        assert all(x["recorder_id"] == RID for x in batch["transitions"])
        assert all(x["recorder_id"] == RID for x in batch["checkpoints"])
        holder["store"].close()


class _Cloud:
    def __init__(self):
        self.calls = []
        self.interval = {
            "id": "iv-a",
            "recorder_id": RID,
            "started_at": "2026-10-02T10:00:00+00:00",
            "ended_at": "2026-10-02T10:05:00+00:00",
            "cameras": ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"],
            "channels": ["1"],
            "checkpoint": {},
        }

    def call(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if name == "wl_agent_claim_recorder_recovery":
            return [dict(self.interval)]
        if name == "wl_complete_recorder_recovery":
            return {"ok": True}
        if name == "wl_open_recorder_recovery_interval":
            return {"ok": True, "id": "opened"}
        if name in ("wl_agent_claim_recovery", "wl_complete_recovery",
                    "wl_open_recovery_interval"):
            raise AssertionError(f"legacy recovery RPC used unexpectedly: {name}")
        return {}


def test_recovery_runner_uses_recorder_rpcs_and_stamps_events():
    cloud = _Cloud()
    events = []
    archive = backfill.ReferenceArchiveDriver([{
        "ts": "2026-10-02T10:01:00+00:00",
        "type": "person",
        "device_event_id": "evt-1",
    }], page_size=10)

    runner = recovery.RecoveryRunner(
        cloud, "agent-a", "key-a", archive, events.append,
        recorder_id=RID,
        chunk_seconds=3600,
        log=lambda *_: None,
    )

    opened = runner.report_outage(
        datetime(2026, 10, 2, 9, 0, tzinfo=timezone.utc),
        datetime(2026, 10, 2, 9, 10, tzinfo=timezone.utc),
        cameras=["1"],
    )
    assert opened["ok"] is True

    out = runner.run_once(limit=1)
    assert out[0]["status"] == "recovered"
    assert events and all(e["recorder_id"] == RID for e in events)

    names = [name for name, _ in cloud.calls]
    assert "wl_open_recorder_recovery_interval" in names
    assert "wl_agent_claim_recorder_recovery" in names
    assert "wl_complete_recorder_recovery" in names
    assert "wl_open_recovery_interval" not in names
    assert "wl_agent_claim_recovery" not in names
    assert "wl_complete_recovery" not in names

    for name, kwargs in cloud.calls:
        if "recorder_recovery" in name:
            assert kwargs["p_recorder_id"] == RID
        if name == "wl_open_recorder_recovery_interval":
            assert kwargs["p_channels"] == ["1"]
            assert "p_cameras" not in kwargs


def test_singleton_recovery_runner_keeps_legacy_rpcs():
    class LegacyCloud:
        def __init__(self):
            self.calls = []

        def call(self, name, **kwargs):
            self.calls.append((name, kwargs))
            if name == "wl_agent_claim_recovery":
                return []
            if name == "wl_open_recovery_interval":
                return {"ok": True}
            return {"ok": True}

    cloud = LegacyCloud()
    runner = recovery.RecoveryRunner(
        cloud, "agent", "key", backfill.ReferenceArchiveDriver([]),
        lambda _e: None,
        log=lambda *_: None,
    )
    runner.report_outage(
        datetime(2026, 10, 2, 9, 0, tzinfo=timezone.utc),
        datetime(2026, 10, 2, 9, 10, tzinfo=timezone.utc),
    )
    runner.run_once()
    assert [x[0] for x in cloud.calls] == [
        "wl_open_recovery_interval",
        "wl_agent_claim_recovery",
    ]
    assert cloud.calls[0][1]["p_cameras"] == []
    assert "p_channels" not in cloud.calls[0][1]


def test_health_cycle_uses_recorder_specific_live_rpcs(monkeypatch, tmp_path):
    import camera_health
    import nvr_health
    import recording_health

    class Driver:
        def close(self):
            pass

    driver = Driver()
    assessment = {
        "nvr": {"state": "operational", "reachable": True, "auth_ok": True, "reason": "ok"},
        "channels": {"reported": [{"channel": "1", "enabled": True}], "enumerated": True},
    }
    cam = {
        "cameras": [{
            "channel": "1", "health": "operational", "reason": "ok", "source": "probe"
        }]
    }
    rec_store = {
        "recording": {"channels": [{
            "channel": "1", "state": "recording", "reason": "ok"
        }]},
        "storage": {"state": "ok", "reason": "ok"},
    }

    class Monitor:
        def __init__(self, *_a, **_k):
            pass

        def run_cycle(self, _assessment, _probe):
            return cam

    class Cloud:
        def __init__(self):
            self.calls = []

        def call(self, name, **kwargs):
            self.calls.append((name, kwargs))
            if name == "wl_report_recorder_health":
                return {"present": 1, "missing": 0, "disabled": 0, "unknown": 0}
            if name == "wl_report_recorder_camera_health":
                return {"operational": 1, "degraded": 0, "offline": 0, "unknown": 0}
            return {}

    monkeypatch.setattr(core, "build", lambda *_a, **_k: driver)
    monkeypatch.setattr(nvr_health, "assess_nvr_health", lambda _d: assessment)
    monkeypatch.setattr(camera_health, "CameraHealthMonitor", Monitor)
    monkeypatch.setattr(camera_health, "make_probe_fn", lambda _d: (lambda _c: None))
    monkeypatch.setattr(recording_health, "assess_recording_storage",
                        lambda *_a, **_k: rec_store)
    monkeypatch.setattr(core, "reconcile_health", lambda *_a, **_k: None)

    cfg = SimpleNamespace(
        nvr_driver="fake",
        nvr_url="http://192.0.2.10",
        nvr_username="u",
        nvr_password="p",
        health_batch=4,
        health_concurrency=1,
        health_store_path=tmp_path / "health.sqlite",
        recorder_cloud_id=RID,
    )
    state = {"agent_id": "agent-a", "agent_key": "key-a"}
    holder = {}
    cloud = Cloud()

    core.health_cycle(cloud, state, cfg, holder)

    names = [name for name, _ in cloud.calls]
    assert "wl_report_recorder_health" in names
    assert "wl_report_recorder_camera_health" in names
    assert "wl_report_health" not in names
    assert "wl_report_camera_health" not in names
    for name, kwargs in cloud.calls:
        assert kwargs["p_recorder_id"] == RID

    holder["store"].close()
