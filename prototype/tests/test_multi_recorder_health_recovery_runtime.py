"""Recorder-aware health + archive-recovery runtime contracts."""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import backfill  # noqa: E402
import recovery  # noqa: E402
import watchlog_agent as core  # noqa: E402


RID = "11111111-1111-1111-1111-111111111111"
CID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
T0 = datetime(2026, 10, 2, 12, 0, tzinfo=timezone.utc)


class FakeStore:
    def __init__(self):
        self.observations = []
        self.checkpoints = []
        self.compacted = 0

    def observe(self, *args, **kwargs):
        self.observations.append((args, kwargs))
        return {"ok": True}

    def checkpoint(self, *args, **kwargs):
        self.checkpoints.append((args, kwargs))
        return {"ok": True}

    def compact(self):
        self.compacted += 1


def test_persist_health_stamps_recorder_on_transitions_and_checkpoint():
    store = FakeStore()
    holder = {"store": store}
    cfg = SimpleNamespace(recorder_cloud_id=RID)
    state = {"agent_id": "agent"}
    cam = {
        "cameras": [{
            "channel": "1",
            "health": "operational",
            "reason": "ok",
            "source": "probe",
        }]
    }
    assessment = {"nvr": {"state": "operational"}}

    core.persist_health(holder, state, cfg, cam, assessment)

    assert len(store.observations) == 1
    assert store.observations[0][1]["recorder_id"] == RID
    assert len(store.checkpoints) == 1
    assert store.checkpoints[0][1]["recorder_id"] == RID
    assert store.compacted == 1


def test_persist_health_legacy_path_emits_no_recorder_identity():
    store = FakeStore()
    core.persist_health(
        {"store": store},
        {"agent_id": "agent"},
        SimpleNamespace(recorder_cloud_id=None),
        {"cameras": [{
            "channel": "1",
            "health": "unknown",
            "reason": "unknown",
            "source": "probe",
        }]},
        {"nvr": {"state": "unknown"}},
    )
    assert store.observations[0][1]["recorder_id"] is None
    assert store.checkpoints[0][1]["recorder_id"] is None


def test_persist_recording_storage_is_recorder_scoped():
    store = FakeStore()
    core.persist_recording_storage(
        {"store": store},
        {"agent_id": "agent"},
        {
            "recording": {
                "channels": [{
                    "channel": "1",
                    "state": "recording",
                    "reason": "ok",
                }]
            },
            "storage": {"state": "ok", "reason": "ok"},
        },
        recorder_id=RID,
    )

    assert len(store.observations) == 2
    assert all(kwargs["recorder_id"] == RID for _args, kwargs in store.observations)
    assert {args[0] for args, _kwargs in store.observations} == {
        "camera_recording", "nvr_storage"
    }


class FakeCloud:
    def __init__(self, intervals=None):
        self.intervals = list(intervals or [])
        self.calls = []

    def call(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if name == "wl_agent_claim_recorder_recovery":
            out, self.intervals = self.intervals, []
            return out
        if name == "wl_agent_claim_recovery":
            out, self.intervals = self.intervals, []
            return out
        return {"ok": True}


def _interval():
    return {
        "id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        "recorder_id": RID,
        "started_at": T0.isoformat(),
        "ended_at": (T0 + timedelta(hours=1)).isoformat(),
        "cameras": [CID],
        "checkpoint": {},
    }


def _driver():
    return backfill.ReferenceArchiveDriver([{
        "ts": (T0 + timedelta(minutes=10)).isoformat(),
        "type": "motion",
        "device_event_id": "evt-1",
    }], page_size=10)


def test_recovery_runner_uses_recorder_rpcs_maps_camera_uuid_and_stamps_events():
    cloud = FakeCloud([_interval()])
    events = []
    runner = recovery.RecoveryRunner(
        cloud,
        "agent",
        "key",
        _driver(),
        events.append,
        chunk_seconds=3600,
        recorder_id=RID,
        camera_channels={CID: "7"},
        log=lambda *_a: None,
    )

    out = runner.run_once(limit=1)

    assert out[0]["status"] == "recovered"
    assert len(events) == 1
    assert events[0]["channel"] == "7"
    assert events[0]["recorder_id"] == RID

    names = [name for name, _kwargs in cloud.calls]
    assert names[0] == "wl_agent_claim_recorder_recovery"
    assert "wl_complete_recorder_recovery" in names
    assert "wl_agent_claim_recovery" not in names
    assert "wl_complete_recovery" not in names
    for name, kwargs in cloud.calls:
        if "recorder_recovery" in name:
            assert kwargs["p_recorder_id"] == RID


def test_report_outage_uses_recorder_specific_open_rpc():
    cloud = FakeCloud()
    runner = recovery.RecoveryRunner(
        cloud, "agent", "key", _driver(), lambda _e: None,
        recorder_id=RID, camera_channels={CID: "1"}, log=lambda *_a: None,
    )
    runner.report_outage(T0, T0 + timedelta(minutes=5), cameras=[CID])
    name, kwargs = cloud.calls[-1]
    assert name == "wl_open_recorder_recovery_interval"
    assert kwargs["p_recorder_id"] == RID
    assert kwargs["p_cameras"] == [CID]


def test_recovery_fails_closed_when_camera_uuid_has_no_local_channel_mapping():
    cloud = FakeCloud([_interval()])
    runner = recovery.RecoveryRunner(
        cloud, "agent", "key", _driver(), lambda _e: None,
        recorder_id=RID,
        camera_channels={"cccccccc-cccc-cccc-cccc-cccccccccccc": "2"},
        log=lambda *_a: None,
    )
    with pytest.raises(RuntimeError, match="unmapped camera UUID"):
        runner.run_once(limit=1)


def test_recovery_rejects_claim_for_another_recorder():
    iv = _interval()
    iv["recorder_id"] = "22222222-2222-2222-2222-222222222222"
    cloud = FakeCloud([iv])
    runner = recovery.RecoveryRunner(
        cloud, "agent", "key", _driver(), lambda _e: None,
        recorder_id=RID, camera_channels={CID: "1"}, log=lambda *_a: None,
    )
    with pytest.raises(RuntimeError, match="another recorder"):
        runner.run_once(limit=1)


def test_legacy_recovery_protocol_remains_unchanged():
    iv = _interval()
    iv.pop("recorder_id")
    iv["cameras"] = ["1"]
    cloud = FakeCloud([iv])
    events = []
    runner = recovery.RecoveryRunner(
        cloud, "agent", "key", _driver(), events.append,
        chunk_seconds=3600, log=lambda *_a: None,
    )
    runner.run_once(limit=1)
    names = [name for name, _kwargs in cloud.calls]
    assert names[0] == "wl_agent_claim_recovery"
    assert "wl_complete_recovery" in names
    assert "recorder_id" not in events[0]


def test_invalid_recorder_id_is_structural_poison():
    assert "invalid_recorder_id" in core._PERMANENT_REJECTIONS


def test_runtime_wiring_contains_recorder_specific_health_rpcs_and_camera_mapping():
    health_src = __import__("inspect").getsource(core.health_cycle)
    main_src = __import__("inspect").getsource(core.main)
    recovery_src = __import__("inspect").getsource(core.recovery_worker)

    assert "wl_report_recorder_health" in health_src
    assert "wl_report_recorder_camera_health" in health_src
    assert 'camera["camera_id"]' in main_src
    assert "wl_open_recorder_recovery_interval" in recovery_src
    assert "camera_channels=camera_channels" in recovery_src
