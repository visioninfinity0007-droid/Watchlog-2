"""Multi-recorder cloud binding and preflight.

This module deliberately stops before starting any worker thread. Its job is to:
1. bind every configured local recorder UUID to one cloud recorder UUID;
2. persist that mapping fail-closed;
3. probe each recorder independently;
4. sync that recorder's own cameras and capabilities explicitly.

Only after this completes may the later runtime fan-out start collector/health/recovery
workers. That prevents a thread from producing recorder-scoped events before its
cloud recorder identity exists.
"""
from __future__ import annotations

from dataclasses import dataclass

import recorder_registry
import recorder_runtime


@dataclass
class PreparedRecorder:
    context: recorder_runtime.RecorderContext
    device: object | None
    channels: list[dict]
    capabilities: dict | None
    camera_mapping: dict | None
    error: str | None = None


def bind_cloud_identities(cloud, state: dict,
                          contexts: list[recorder_runtime.RecorderContext]) -> dict:
    """Bind every configured local recorder to its cloud UUID before workers start."""
    if not contexts:
        return {}

    payload = [ctx.cloud_descriptor() for ctx in contexts]
    mapping = cloud.call(
        "wl_sync_recorders",
        p_agent_id=state["agent_id"],
        p_agent_key=state["agent_key"],
        p_recorders=payload,
    )
    if not isinstance(mapping, dict):
        raise RuntimeError("recorder sync returned no identity mapping")

    expected = {ctx.local_id for ctx in contexts}
    returned = {str(k) for k in mapping}
    if returned != expected:
        raise RuntimeError("recorder sync mapping did not exactly match configured recorders")

    recorder_registry.apply_cloud_mapping(mapping)

    for ctx in contexts:
        cloud_id = str(mapping[ctx.local_id])
        ctx.cloud_recorder_id = cloud_id
        ctx.config.recorder_cloud_id = cloud_id
        ctx.holder["recorder_cloud_id"] = cloud_id
    return mapping


def _device_fact(device, name):
    value = getattr(device, name, None) if device is not None else None
    return str(value).strip() if value not in (None, "") else None


def probe_and_sync_recorder(cloud, state: dict,
                            ctx: recorder_runtime.RecorderContext,
                            open_driver_fn) -> PreparedRecorder:
    """Probe + explicitly sync one recorder. Failure is recorder-local."""
    if not ctx.cloud_recorder_id:
        raise RuntimeError("recorder cloud identity is not bound")

    driver = None
    try:
        driver, device = open_driver_fn(ctx.config)
        channels = [
            {"channel": str(ch.channel), "name": getattr(ch, "name", None)}
            for ch in driver.list_channels()
        ]
        try:
            capabilities = driver.capabilities()
        except Exception:
            capabilities = None

        recorder_registry.update_observed_identity(
            ctx.local_id,
            vendor=_device_fact(device, "vendor"),
            model=_device_fact(device, "model"),
            firmware=_device_fact(device, "firmware"),
            driver=getattr(driver, "name", None),
            identity_fingerprint=(
                f"serial:{_device_fact(device, 'serial')}"
                if _device_fact(device, "serial") else None
            ),
        )

        camera_mapping = cloud.call(
            "wl_sync_recorder_cameras",
            p_agent_id=state["agent_id"],
            p_agent_key=state["agent_key"],
            p_recorder_id=ctx.cloud_recorder_id,
            p_cameras=channels,
        )
        if not isinstance(camera_mapping, dict):
            raise RuntimeError("recorder camera sync returned no mapping")

        if capabilities and capabilities.get("channels"):
            cloud.call(
                "wl_sync_recorder_capabilities",
                p_agent_id=state["agent_id"],
                p_agent_key=state["agent_key"],
                p_recorder_id=ctx.cloud_recorder_id,
                p_capabilities=capabilities,
            )

        ctx.vendor = _device_fact(device, "vendor") or ctx.vendor
        ctx.model = _device_fact(device, "model") or ctx.model
        ctx.firmware = _device_fact(device, "firmware") or ctx.firmware
        return PreparedRecorder(
            context=ctx,
            device=device,
            channels=channels,
            capabilities=capabilities,
            camera_mapping=camera_mapping,
        )
    except Exception as exc:
        return PreparedRecorder(
            context=ctx,
            device=None,
            channels=[],
            capabilities=None,
            camera_mapping=None,
            error=f"{type(exc).__name__}: {str(exc).splitlines()[0][:160]}",
        )
    finally:
        if driver is not None:
            try:
                driver.close()
            except Exception:
                pass


def prepare_recorders(base_cfg, state: dict, cloud, open_driver_fn) -> list[PreparedRecorder]:
    """Bind all identities first, then independently probe/sync each recorder."""
    contexts = recorder_runtime.load_contexts(base_cfg)
    if not contexts:
        return []

    bind_cloud_identities(cloud, state, contexts)
    return [
        probe_and_sync_recorder(cloud, state, ctx, open_driver_fn)
        for ctx in contexts
    ]
