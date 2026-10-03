"""Recorder-aware health/recovery runtime bridge contracts."""
from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import recovery  # noqa: E402
import watchlog_agent as core  # noqa: E402


class _Store:
    def __init__(self):
        self.observed = []
        self.checkpoints = []
        self.compacted = 0

    def observe(self, *args, **kwargs):
        self.observed.append((args, kwargs))
        return {"ok": True}

    def checkpoint(self, *args, **kwargs):
        self.checkpoints.append((args, kwargs))
        return {"ok": True}

    def compact(self):
        self.compacted += 1


class _Cloud:
    def __init__(self, claim=None):
        self.calls = []
        self.claim = claim or []

    def call(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if name in ("wl_agent_claim_recovery", "wl_agent_claim_recorder_recovery"):
            return list(self.claim)
        return {"ok": True}


def _cfg(recorder_id=None):
    return SimpleNamespace(recorder_cloud_id=recorder_id)


def test_health_rpc_selection_is_legacy_without_context_and_explicit_with_context():
    assert core._health_rpc(_cfg(), camera=False) == ("wl_report_health", {})
    assert core._health_rpc(_cfg(), camera=True) == ("wl_report_camera_health", {})

    rid = "11111111-1111-1111-1111-111111111111"
    assert core._health_rpc(_cfg(rid), camera=False) == (
        "wl_report_recorder_health", {"p_recorder_id": rid}
    )
    assert core._health_rpc(_cfg(rid), camera=True) == (
        "wl_report_recorder_camera_health", {"p_recorder_id": rid}
    )


def test_persist_health_stamps_recorder_identity_into_transition_and_checkpoint():
    rid = "22222222-2222-2222-2222-222222222222"
    store = _Store()
    holder = {"store": store}
    state = {"agent_id": "agent-a"}
    cfg = _cfg(rid)
    cam = {"cameras": [{
        "channel": "1",
        "health": "offline",
        "reason": "nvr_unreachable",
        "source": "probe",
    }]}
    assessment = {"nvr": {"state": "offline"}}

    core.persist_health(holder, state, cfg, cam, assessment)

    assert len(store.observed) == 1
    assert store.observed[0][0][0:2] == ("camera", "1")
    assert store.observed[0][1]["recorder_id"] == rid
    assert len(store.checkpoints) == 1
    assert store.checkpoints[0][1]["recorder_id"] == rid
    assert store.compacted == 1


def test_persist_recording_storage_stamps_same_recorder_on_camera_and_nvr_rows():
    rid = "33333333-3333-3333-3333-333333333333"
    store = _Store()
    holder = {"store": store}
    state = {"agent_id": "agent-a"}
    cfg = _cfg(rid)
    rs = {
        "recording": {"channels": [{
            "channel": "1",
            "state": "recording",
            "reason": "ok",
        }]},
        "storage": {"state": "fault", "reason": "disk_error"},
    }

    core.persist_recording_storage(holder, state, rs, cfg)

    assert len(store.observed) == 2
    camera = store.observed[0]
    storage = store.observed[1]
    assert camera[0][0:2] == ("camera_recording", "1")
    assert camera[1]["recorder_id"] == rid
    assert storage[0][0] == "nvr_storage"
    assert storage[1]["recorder_id"] == rid


def test_legacy_persistence_emits_no_recorder_identity():
    store = _Store()
    holder = {"store": store}
    state = {"agent_id": "agent-a"}

    core.persist_health(
        holder, state, _cfg(),
        {"cameras": [{"channel": "1", "health": "operational", "reason": "ok"}]},
        {"nvr": {"state": "operational"}},
    )
    core.persist_recording_storage(
        holder, state,
        {
            "recording": {"channels": [{"channel": "1", "state": "recording", "reason": "ok"}]},
            "storage": {"state": "ok", "reason": "ok"},
        },
    )

    assert all(call[1].get("recorder_id") is None for call in store.observed)
    assert store.checkpoints[0][1].get("recorder_id") is None


class _Driver:
    def historical_capability(self):
        return {"events": "supported", "segments": "unsupported"}


def test_recorder_recovery_uses_recorder_rpcs_channels_and_stamps_events(monkeypatch):
    rid = "44444444-4444-4444-4444-444444444444"
    claim = [{
        "id": "interval-a",
        "recorder_id": rid,
        "started_at": "2026-10-02T12:00:00Z",
        "ended_at": "2026-10-02T12:05:00Z",
        "channels": ["1"],
        "checkpoint": {},
    }]
    cloud = _Cloud(claim)
    events = []

    def fake_events(_driver, channel, _start, _end, *, seen, on_event):
        on_event({
            "channel": str(channel),
            "event_type": "recorder_event",
            "device_ts": "2026-10-02T12:01:00Z",
            "agent_ts": "2026-10-02T12:06:00Z",
            "payload": {"source": "recorder_archive"},
        })
        return {"status": "supported", "recovered": 1}

    monkeypatch.setattr(recovery.backfill, "backfill_events", fake_events)
    monkeypatch.setattr(
        recovery.recovery_ai,
        "backfill_intelligence",
        lambda *_a, **_k: {"status": "unsupported", "recovered": 0},
    )

    runner = recovery.RecoveryRunner(
        cloud, "agent-a", "key-a", _Driver(), events.append,
        recorder_id=rid,
    )

    outage = runner.report_outage(
        datetime(2026, 10, 2, 11, 0, tzinfo=timezone.utc),
        datetime(2026, 10, 2, 11, 5, tzinfo=timezone.utc),
        cameras=["1"],
    )
    assert outage["ok"] is True

    result = runner.run_once(limit=1)
    assert result[0]["status"] == "recovered"
    assert len(events) == 1
    assert events[0]["recorder_id"] == rid
    assert events[0]["channel"] == "1"

    names = [name for name, _ in cloud.calls]
    assert "wl_open_recorder_recovery_interval" in names
    assert "wl_agent_claim_recorder_recovery" in names
    assert "wl_complete_recorder_recovery" in names
    assert "wl_open_recovery_interval" not in names
    assert "wl_agent_claim_recovery" not in names
    assert "wl_complete_recovery" not in names

    open_call = next(kwargs for name, kwargs in cloud.calls
                     if name == "wl_open_recorder_recovery_interval")
    assert open_call["p_recorder_id"] == rid
    assert open_call["p_channels"] == ["1"]

    complete_calls = [kwargs for name, kwargs in cloud.calls
                      if name == "wl_complete_recorder_recovery"]
    assert complete_calls
    assert all(x["p_recorder_id"] == rid for x in complete_calls)


def test_legacy_recovery_keeps_legacy_rpcs_and_event_shape(monkeypatch):
    claim = [{
        "id": "interval-legacy",
        "started_at": "2026-10-02T12:00:00Z",
        "ended_at": "2026-10-02T12:05:00Z",
        "cameras": ["1"],
        "checkpoint": {},
    }]
    cloud = _Cloud(claim)
    events = []

    def fake_events(_driver, channel, _start, _end, *, seen, on_event):
        on_event({
            "channel": str(channel),
            "event_type": "recorder_event",
            "device_ts": "2026-10-02T12:01:00Z",
            "agent_ts": "2026-10-02T12:06:00Z",
            "payload": {},
        })
        return {"status": "supported", "recovered": 1}

    monkeypatch.setattr(recovery.backfill, "backfill_events", fake_events)
    monkeypatch.setattr(
        recovery.recovery_ai,
        "backfill_intelligence",
        lambda *_a, **_k: {"status": "unsupported", "recovered": 0},
    )

    runner = recovery.RecoveryRunner(
        cloud, "agent-a", "key-a", _Driver(), events.append
    )
    runner.report_outage(
        datetime(2026, 10, 2, 11, 0, tzinfo=timezone.utc),
        datetime(2026, 10, 2, 11, 5, tzinfo=timezone.utc),
        cameras=["1"],
    )
    runner.run_once(limit=1)

    assert len(events) == 1
    assert "recorder_id" not in events[0]

    names = [name for name, _ in cloud.calls]
    assert "wl_open_recovery_interval" in names
    assert "wl_agent_claim_recovery" in names
    assert "wl_complete_recovery" in names
    assert "wl_open_recorder_recovery_interval" not in names
