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


def sync_cloud_identity(base_cfg, state: dict, cloud, contexts=None) -> list[RecorderContext]:
    """Bind staged local recorder UUIDs to governed cloud recorder UUIDs.

    Caller must first prove the DB's multi-recorder contract. The mapping is
    persisted transactionally and reloaded before any recorder-aware runtime
    config is returned.
    """
    current = list(contexts if contexts is not None else load_contexts(base_cfg))
    configured = [ctx for ctx in current if getattr(ctx.config, "nvr_url", "")]
    if not configured:
        return []

    payload = [ctx.cloud_descriptor() for ctx in configured]
    mapping = cloud.call(
        "wl_sync_recorders",
        p_agent_id=state["agent_id"],
        p_agent_key=state["agent_key"],
        p_recorders=payload,
    )
    recorder_registry.apply_cloud_mapping(mapping)

    refreshed = load_contexts(base_cfg)
    expected = {ctx.local_id for ctx in configured}
    actual = {ctx.local_id for ctx in refreshed if ctx.cloud_recorder_id}
    if actual != expected:
        raise ValueError("cloud recorder mapping did not cover every configured recorder")
    return refreshed

def config_for_cloud_recorder(base_cfg, recorder_id: str | None):
    """Resolve one cloud job to exactly one local recorder Config.

    Legacy jobs without recorder_id are accepted only when the local recorder
    registry is absent/singleton. A multi-recorder registry with a missing target
    fails closed. No channel/vendor heuristic is allowed.
    """
    wanted = str(recorder_id or "").strip() or None
    base_cloud = str(getattr(base_cfg, "recorder_cloud_id", "") or "").strip() or None

    if wanted and base_cloud == wanted:
        return base_cfg

    try:
        contexts = load_contexts(base_cfg)
    except FileNotFoundError:
        contexts = []

    if wanted:
        matches = [
            ctx for ctx in contexts
            if str(ctx.cloud_recorder_id or "") == wanted
        ]
        if len(matches) != 1:
            raise ValueError("cloud recorder target is not mapped to exactly one local recorder")
        return matches[0].config

    # Pre-0148 / legacy singleton claim. Never allow it to become an implicit
    # primary-recorder fallback once more than one configured recorder exists.
    if len(contexts) > 1:
        raise ValueError("recorder_id required for multi-recorder job")
    if len(contexts) == 1:
        return contexts[0].config
    return base_cfg

