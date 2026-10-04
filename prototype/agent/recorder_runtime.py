"""Recorder-scoped runtime configuration.

This module introduces the unit of isolation for multi-recorder execution without
changing the current Agent orchestration yet.

Each RecorderContext owns:
- one stable local recorder UUID;
- optional cloud recorder UUID;
- one decrypted credential;
- one recorder-specific Config copy;
- one independent runtime holder/state dictionary.

No recorder secret is copied into recorders.json or cloud payloads.
"""
from __future__ import annotations

import copy
import threading
from dataclasses import dataclass, field

import credential_store
import recorder_registry


@dataclass
class RecorderContext:
    local_id: str
    cloud_recorder_id: str | None
    display_name: str
    config: object
    vendor: str | None = None
    model: str | None = None
    firmware: str | None = None
    identity_fingerprint: str | None = None
    is_primary: bool = False
    holder: dict = field(default_factory=dict)

    def cloud_descriptor(self) -> dict:
        """Non-secret identity payload for wl_sync_recorders."""
        return {
            "local_key": self.local_id,
            "display_name": self.display_name,
            "vendor": self.vendor,
            "model": self.model,
            "driver": str(getattr(self.config, "nvr_driver", "") or ""),
            "firmware": self.firmware,
            "identity_fingerprint": self.identity_fingerprint,
            "is_primary": bool(self.is_primary),
            "is_configured": True,
        }

    def credential_generation(self) -> str:
        return credential_store.recorder_credential_generation(self.local_id)

    def reload_credential(self) -> None:
        cred = credential_store.load_recorder_credential(self.local_id)
        self.config.nvr_username = cred.get("username") or ""
        self.config.nvr_password = cred.get("password") or ""


def _bound_config(base_cfg, row: dict):
    """Copy the common Agent config, then override recorder-local fields only."""
    bound = copy.copy(base_cfg)
    cred = credential_store.load_recorder_credential(row["local_id"])
    bound.nvr_url = str(row.get("url") or "").rstrip("/")
    bound.nvr_driver = str(row.get("driver") or "auto").strip().lower() or "auto"
    bound.nvr_username = cred.get("username") or ""
    bound.nvr_password = cred.get("password") or ""
    bound.recorder_local_id = row["local_id"]
    bound.recorder_cloud_id = row.get("cloud_recorder_id")
    bound.recorder_display_name = row.get("display_name") or "Recorder"
    # Preserve the existing singleton durable paths for the primary recorder so an
    # upgrade does not abandon pending health evidence or the last-live outage clock.
    # Secondary recorders get isolated files to avoid cross-recorder SQLite/clock collisions.
    if hasattr(base_cfg, "last_live_path"):
        base_last = base_cfg.last_live_path
        if row.get("is_primary"):
            bound.last_live_path = base_last
        else:
            bound.last_live_path = base_last.with_name(
                f"{base_last.stem}.{row['local_id']}{base_last.suffix}"
            )
    if hasattr(base_cfg, "health_store_path"):
        base_health = base_cfg.health_store_path
        if row.get("is_primary"):
            bound.health_store_path = base_health
        else:
            bound.health_store_path = base_health.with_name(
                f"{base_health.stem}.{row['local_id']}{base_health.suffix}"
            )
    return bound


def load_contexts(base_cfg) -> list[RecorderContext]:
    """Load all configured recorders from recorders.json.

    The registry must already have been staged by Setup/upgrade code. Missing or
    corrupt per-recorder credentials fail closed; this function never falls back
    to the old singleton credential for one recorder while using the registry for
    another.
    """
    rows = [
        row for row in recorder_registry.recorders()
        if row.get("is_configured")
    ]
    if not rows:
        return []

    contexts: list[RecorderContext] = []
    seen_cloud: set[str] = set()
    for row in rows:
        cloud_id = row.get("cloud_recorder_id")
        if cloud_id:
            if cloud_id in seen_cloud:
                raise ValueError("duplicate cloud recorder id in local registry")
            seen_cloud.add(cloud_id)

        bound = _bound_config(base_cfg, row)
        contexts.append(RecorderContext(
            local_id=row["local_id"],
            cloud_recorder_id=cloud_id,
            display_name=row["display_name"],
            config=bound,
            vendor=row.get("vendor"),
            model=row.get("model"),
            firmware=row.get("firmware"),
            identity_fingerprint=row.get("identity_fingerprint"),
            is_primary=bool(row.get("is_primary")),
            holder={
                "recorder_local_id": row["local_id"],
                "recorder_cloud_id": cloud_id,
                "recorder_display_name": row["display_name"],
            },
        ))

    primaries = [ctx for ctx in contexts if ctx.is_primary]
    if len(primaries) != 1:
        raise ValueError("configured recorder contexts require exactly one primary")
    return contexts


def stage_and_load_legacy(base_cfg, config_path) -> list[RecorderContext]:
    """Compatibility helper used during upgrade development.

    Stage the singleton into the new registry, then load recorder contexts. The
    old singleton remains untouched until runtime cutover is separately proven.
    """
    recorder_registry.migrate_legacy_singleton(config_path)
    return load_contexts(base_cfg)


@dataclass
class RecorderCloudSyncResult:
    context: RecorderContext
    device: object | None
    channels: list[dict]
    camera_ids: dict
    error: str | None = None


def sync_cloud_identities(cloud, state: dict, contexts: list[RecorderContext]) -> list[RecorderContext]:
    """Create/adopt cloud recorder identities, then persist them locally.

    All configured contexts are sent in one deterministic RPC. A partial or
    malformed server mapping aborts the whole publish.
    """
    if not contexts:
        return []
    payload = [ctx.cloud_descriptor() for ctx in contexts]
    mapping = cloud.call(
        "wl_sync_recorders",
        p_agent_id=state["agent_id"],
        p_agent_key=state["agent_key"],
        p_recorders=payload,
    )
    recorder_registry.apply_cloud_ids(mapping)

    by_local = {ctx.local_id: ctx for ctx in contexts}
    for local_id, cloud_id in mapping.items():
        ctx = by_local[local_id]
        ctx.cloud_recorder_id = str(cloud_id)
        ctx.config.recorder_cloud_id = str(cloud_id)
        ctx.holder["recorder_cloud_id"] = str(cloud_id)
    return contexts


def sync_context_cameras(core, cloud, state: dict, ctx: RecorderContext) -> RecorderCloudSyncResult:
    """Enumerate + sync one recorder's cameras without affecting any sibling.

    Recorder connectivity/auth failures are returned on this recorder only.
    """
    if not ctx.cloud_recorder_id:
        raise ValueError("recorder cloud identity is required before camera sync")

    driver = None
    try:
        driver, info = core.open_driver(ctx.config)
        channels = list(driver.list_channels() or [])
        camera_ids = cloud.call(
            "wl_sync_recorder_cameras",
            p_agent_id=state["agent_id"],
            p_agent_key=state["agent_key"],
            p_recorder_id=ctx.cloud_recorder_id,
            p_cameras=channels,
        ) or {}

        ctx.vendor = getattr(info, "vendor", None) or ctx.vendor
        ctx.model = getattr(info, "model", None) or ctx.model
        ctx.firmware = getattr(info, "firmware", None) or ctx.firmware
        driver_name = getattr(driver, "name", None) or getattr(ctx.config, "nvr_driver", None)
        recorder_registry.update_recorder_facts(
            ctx.local_id,
            vendor=ctx.vendor,
            model=ctx.model,
            firmware=ctx.firmware,
            driver=driver_name,
        )
        ctx.holder["camera_ids"] = dict(camera_ids)
        ctx.holder["channels"] = list(channels)
        return RecorderCloudSyncResult(ctx, info, channels, dict(camera_ids), None)
    except Exception as exc:  # recorder-local failure; sibling recorders continue
        return RecorderCloudSyncResult(
            ctx, None, [], {}, f"{type(exc).__name__}: {str(exc).splitlines()[0][:200]}"
        )
    finally:
        if driver is not None:
            try:
                driver.close()
            except Exception:
                pass


def prepare_cloud_contexts(core, base_cfg, cloud, state: dict) -> list[RecorderCloudSyncResult]:
    """Load configured recorders, sync cloud identities, then enumerate each independently."""
    contexts = load_contexts(base_cfg)
    if not contexts:
        return []
    sync_cloud_identities(cloud, state, contexts)
    return [sync_context_cameras(core, cloud, state, ctx) for ctx in contexts]


@dataclass
class RecorderWorkerSet:
    context: RecorderContext
    channels: list[dict]
    collector: threading.Thread
    health: threading.Thread
    recovery: threading.Thread
    resume_event: threading.Event


class MultiRecorderWorkerGroup:
    """Fan out ONLY recorder-scoped workers.

    Site-level responsibilities remain outside this group and must stay singular:
    event upload, heartbeat, analytics lease/worker, archive orchestration,
    Site Control, remote update and process lifecycle.
    """

    def __init__(self, core, state: dict, cloud, spool,
                 prepared: list[RecorderCloudSyncResult],
                 stop: threading.Event | None = None,
                 thread_factory=threading.Thread):
        self.core = core
        self.state = state
        self.cloud = cloud
        self.spool = spool
        self.prepared = list(prepared)
        self.stop = stop or threading.Event()
        self.thread_factory = thread_factory
        self.workers: list[RecorderWorkerSet] = []

    def build(self) -> list[RecorderWorkerSet]:
        if self.workers:
            return self.workers

        seen: set[str] = set()
        for result in self.prepared:
            ctx = result.context
            if not ctx.cloud_recorder_id:
                raise ValueError(f"recorder {ctx.local_id} has no cloud identity")
            if ctx.cloud_recorder_id in seen:
                raise ValueError("duplicate recorder context in worker group")
            seen.add(ctx.cloud_recorder_id)

            resume_evt = threading.Event()
            suffix = ctx.local_id[:8]
            collector = self.thread_factory(
                target=self.core.collector,
                args=(ctx.config, self.spool, self.stop, ctx.holder),
                daemon=True,
                name=f"collector-{suffix}",
            )
            health = self.thread_factory(
                target=self.core.health_worker,
                args=(ctx.config, self.state, self.cloud, ctx.holder,
                      self.stop, resume_evt),
                daemon=True,
                name=f"health-{suffix}",
            )
            recovery = self.thread_factory(
                target=self.core.recovery_worker,
                args=(ctx.config, self.state, self.cloud, self.stop,
                      self.spool, result.channels, ctx.holder),
                daemon=True,
                name=f"recovery-{suffix}",
            )
            self.workers.append(RecorderWorkerSet(
                context=ctx,
                channels=list(result.channels),
                collector=collector,
                health=health,
                recovery=recovery,
                resume_event=resume_evt,
            ))
        return self.workers

    def start(self) -> list[RecorderWorkerSet]:
        workers = self.build()
        # Start collectors first so live evidence can flow immediately; health and
        # recovery follow independently per recorder.
        for item in workers:
            item.collector.start()
        for item in workers:
            item.health.start()
            item.recovery.start()
        return workers

    def signal_resume(self) -> None:
        for item in self.build():
            item.resume_event.set()

    def stop_all(self) -> None:
        self.stop.set()
        self.signal_resume()

    def join(self, timeout: float = 5.0) -> None:
        for item in self.build():
            item.collector.join(timeout=timeout)
            item.health.join(timeout=timeout)
            item.recovery.join(timeout=timeout)
            store = item.context.holder.get("store")
            if store is not None:
                try:
                    store.close()
                except Exception:
                    pass

    def recorder_liveness(self, now_monotonic: float, max_age: float = 150.0) -> dict[str, bool]:
        out: dict[str, bool] = {}
        for item in self.build():
            seen = float(item.context.holder.get("recorder_live_at") or 0.0)
            out[item.context.cloud_recorder_id or item.context.local_id] = bool(
                seen and now_monotonic - seen < max_age
            )
        return out
