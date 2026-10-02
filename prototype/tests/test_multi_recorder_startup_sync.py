"""Singleton recorder-aware startup cutover contracts."""
from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import recorder_runtime as rt  # noqa: E402
import watchlog_agent as core  # noqa: E402


LOCAL = "11111111-1111-1111-1111-111111111111"
CLOUD = "22222222-2222-2222-2222-222222222222"

FEATURES = sorted(core._MULTI_RECORDER_REQUIRED_FEATURES)


def _cfg(tmp_path):
    return SimpleNamespace(
        _ini_path=tmp_path / "watchlog.ini",
        nvr_url="http://192.0.2.10",
        nvr_driver="onvif",
        nvr_username="operator",
        nvr_password="pw",
    )


def _ctx(cfg, cloud_id=None, local_id=LOCAL, primary=True):
    bound = SimpleNamespace(**vars(cfg))
    bound.recorder_local_id = local_id
    bound.recorder_cloud_id = cloud_id
    bound.recorder_display_name = "Primary Recorder"
    return rt.RecorderContext(
        local_id=local_id,
        cloud_recorder_id=cloud_id,
        display_name="Primary Recorder",
        config=bound,
        is_primary=primary,
    )


class Cloud:
    def __init__(self, *, before=0, after=1, camera_mapping=None,
                 handshake_error=None, capability_error=None):
        self.before = before
        self.after = after
        self.camera_mapping = camera_mapping or {"1": "33333333-3333-3333-3333-333333333333"}
        self.handshake_error = handshake_error
        self.capability_error = capability_error
        self.calls = []
        self.handshakes = 0

    def call(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if name == "wl_multi_recorder_agent_contract":
            self.handshakes += 1
            if self.handshake_error:
                raise self.handshake_error
            return {
                "ok": True,
                "version": 1,
                "configured_recorders": self.before if self.handshakes == 1 else self.after,
                "features": FEATURES,
            }
        if name == "wl_sync_recorder_cameras":
            return dict(self.camera_mapping)
        if name == "wl_sync_recorder_capabilities":
            if self.capability_error:
                raise self.capability_error
            return {"ok": True}
        raise AssertionError(f"unexpected cloud call {name}")


def _patch_singleton(monkeypatch, tmp_path, *, existing=False, load_error=None):
    cfg = _cfg(tmp_path)
    path = tmp_path / "recorders.json"
    if existing:
        path.write_text("{}", encoding="utf-8")

    monkeypatch.setattr(core.recorder_registry, "registry_path", lambda: path)
    monkeypatch.setattr(core.recorder_registry, "migrate_legacy_singleton", lambda _p: None)

    if load_error:
        def bad_registry():
            raise load_error
        monkeypatch.setattr(core.recorder_registry, "load_registry", bad_registry)
    else:
        monkeypatch.setattr(core.recorder_registry, "load_registry", lambda: {
            "schema": "watchlog.recorders.v1",
            "recorders": [{
                "local_id": LOCAL,
                "display_name": "Primary Recorder",
                "url": cfg.nvr_url,
                "driver": cfg.nvr_driver,
                "is_primary": True,
                "is_configured": True,
            }],
        })
    return cfg


def test_successful_contract_cutover_returns_recorder_context(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    cloud_ctx = _ctx(cfg, cloud_id=CLOUD)

    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])
    seen = {}

    def sync(base_cfg, state, cloud, contexts=None):
        seen["contexts"] = contexts
        return [cloud_ctx]

    monkeypatch.setattr(core.recorder_runtime, "sync_cloud_identity", sync)

    cloud = Cloud()
    channels = [{"channel": "1", "name": "Front"}]
    caps = {"channels": [{"channel": "1", "motion": "supported"}]}
    result = core._try_single_recorder_context_cutover(
        cfg,
        {"agent_id": "agent", "agent_key": "key"},
        cloud,
        SimpleNamespace(vendor="Hikvision", model="TEST", firmware="1"),
        channels,
        caps,
    )

    runtime_cfg, mapped = result
    assert runtime_cfg.recorder_cloud_id == CLOUD
    assert mapped[0]["camera_id"] == "33333333-3333-3333-3333-333333333333"
    assert mapped[0]["channel"] == "1"
    assert seen["contexts"][0].vendor == "Hikvision"

    names = [name for name, _kwargs in cloud.calls]
    assert names == [
        "wl_multi_recorder_agent_contract",
        "wl_multi_recorder_agent_contract",
        "wl_sync_recorder_cameras",
        "wl_sync_recorder_capabilities",
    ]
    camera_call = cloud.calls[2][1]
    assert camera_call["p_recorder_id"] == CLOUD
    cap_call = cloud.calls[3][1]
    assert cap_call["p_recorder_id"] == CLOUD


def test_old_or_unavailable_cloud_contract_keeps_legacy(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])
    monkeypatch.setattr(
        core.recorder_runtime,
        "sync_cloud_identity",
        lambda *_a, **_k: pytest.fail("must not sync recorder identity without contract"),
    )

    cloud = Cloud(handshake_error=RuntimeError("RPC unavailable"))
    assert core._try_single_recorder_context_cutover(
        cfg, {"agent_id": "agent", "agent_key": "key"},
        cloud, None, [{"channel": "1"}], None,
    ) is None


def test_incomplete_contract_keeps_legacy(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])

    class Incomplete(Cloud):
        def call(self, name, **kwargs):
            if name == "wl_multi_recorder_agent_contract":
                return {
                    "ok": True,
                    "version": 1,
                    "configured_recorders": 0,
                    "features": ["recorders"],
                }
            return super().call(name, **kwargs)

    assert core._try_single_recorder_context_cutover(
        cfg, {"agent_id": "agent", "agent_key": "key"},
        Incomplete(), None, [{"channel": "1"}], None,
    ) is None


def test_multiple_local_recorders_stop_instead_of_ignoring_one(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    second = "44444444-4444-4444-4444-444444444444"
    monkeypatch.setattr(core.recorder_registry, "load_registry", lambda: {
        "schema": "watchlog.recorders.v1",
        "recorders": [
            {
                "local_id": LOCAL, "display_name": "A", "url": cfg.nvr_url,
                "driver": "onvif", "is_primary": True, "is_configured": True,
            },
            {
                "local_id": second, "display_name": "B", "url": "http://192.0.2.11",
                "driver": "onvif", "is_primary": False, "is_configured": True,
            },
        ],
    })
    with pytest.raises(SystemExit, match="multiple configured recorders exist locally"):
        core._try_single_recorder_context_cutover(
            cfg, {"agent_id": "agent", "agent_key": "key"},
            Cloud(), None, [{"channel": "1"}], None,
        )


def test_cloud_multi_recorder_site_stops_before_identity_sync(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])
    monkeypatch.setattr(
        core.recorder_runtime,
        "sync_cloud_identity",
        lambda *_a, **_k: pytest.fail("must not run partial local set against cloud multi-recorder site"),
    )

    with pytest.raises(SystemExit, match="cloud site already has multiple configured recorders"):
        core._try_single_recorder_context_cutover(
            cfg, {"agent_id": "agent", "agent_key": "key"},
            Cloud(before=2), None, [{"channel": "1"}], None,
        )


def test_cloud_count_must_be_exactly_one_after_sync(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    cloud_ctx = _ctx(cfg, cloud_id=CLOUD)
    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])
    monkeypatch.setattr(
        core.recorder_runtime, "sync_cloud_identity",
        lambda *_a, **_k: [cloud_ctx],
    )

    with pytest.raises(SystemExit, match="no longer singleton after sync"):
        core._try_single_recorder_context_cutover(
            cfg, {"agent_id": "agent", "agent_key": "key"},
            Cloud(before=0, after=2), None, [{"channel": "1"}], None,
        )


def test_incomplete_explicit_camera_mapping_falls_back_legacy(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    cloud_ctx = _ctx(cfg, cloud_id=CLOUD)
    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])
    monkeypatch.setattr(
        core.recorder_runtime, "sync_cloud_identity",
        lambda *_a, **_k: [cloud_ctx],
    )

    out = core._try_single_recorder_context_cutover(
        cfg, {"agent_id": "agent", "agent_key": "key"},
        Cloud(camera_mapping={}),
        None,
        [{"channel": "1", "name": "Front"}],
        {"channels": [{"channel": "1"}]},
    )
    assert out is None


def test_corrupt_existing_registry_fails_closed(monkeypatch, tmp_path):
    cfg = _patch_singleton(
        monkeypatch, tmp_path, existing=True, load_error=ValueError("corrupt")
    )
    with pytest.raises(SystemExit, match="registry cannot be read safely"):
        core._try_single_recorder_context_cutover(
            cfg, {"agent_id": "agent", "agent_key": "key"},
            Cloud(), None, [{"channel": "1"}], None,
        )


def test_new_registry_staging_failure_can_keep_proven_singleton(monkeypatch, tmp_path):
    cfg = _cfg(tmp_path)
    path = tmp_path / "recorders.json"
    monkeypatch.setattr(core.recorder_registry, "registry_path", lambda: path)

    def fail(_p):
        raise OSError("disk denied")

    monkeypatch.setattr(core.recorder_registry, "migrate_legacy_singleton", fail)
    assert core._try_single_recorder_context_cutover(
        cfg, {"agent_id": "agent", "agent_key": "key"},
        Cloud(), None, [{"channel": "1"}], None,
    ) is None


def test_no_camera_inventory_defers_cutover_before_cloud_contract(monkeypatch, tmp_path):
    cfg = _patch_singleton(monkeypatch, tmp_path)
    local = _ctx(cfg)
    monkeypatch.setattr(core.recorder_runtime, "load_contexts", lambda _cfg: [local])
    cloud = Cloud()

    out = core._try_single_recorder_context_cutover(
        cfg,
        {"agent_id": "agent", "agent_key": "key"},
        cloud,
        None,
        [],
        None,
    )

    assert out is None
    assert cloud.calls == []
