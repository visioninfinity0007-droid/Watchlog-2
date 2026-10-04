"""Local multi-recorder registry.

This module stores NON-SECRET recorder configuration only. Recorder credentials
remain in per-recorder DPAPI blobs managed by credential_store.

The first rollout is deliberately staged:
- legacy single-recorder config/credential stays authoritative for the 5.0.27 runtime;
- migrate_legacy_singleton() copies + verifies that state into recorders.json and a
  per-recorder credential blob;
- no legacy file is retired until a later runtime cutover explicitly proves the
  Agent can run from the registry.

That keeps Repair/Upgrade fail-safe while multi-recorder runtime is developed.
"""
from __future__ import annotations

import configparser
import json
import os
import uuid
from pathlib import Path

import credential_store
from windows_secret import SecretError

REGISTRY_SCHEMA = "watchlog.recorders.v1"


def data_dir() -> Path:
    return Path(os.environ.get("PROGRAMDATA", r"C:\ProgramData")) / "WatchLog"


def registry_path() -> Path:
    return data_dir() / "recorders.json"


def _validate_record(rec: dict) -> dict:
    local_id = str(rec.get("local_id") or "").strip()
    if not local_id:
        raise ValueError("recorder local_id is required")
    try:
        uuid.UUID(local_id)
    except ValueError as exc:
        raise ValueError("recorder local_id must be a UUID") from exc

    display_name = str(rec.get("display_name") or "").strip()
    if not display_name:
        raise ValueError("recorder display_name is required")

    cloud_recorder_id = None
    if rec.get("cloud_recorder_id"):
        cloud_recorder_id = str(rec.get("cloud_recorder_id")).strip()
        try:
            uuid.UUID(cloud_recorder_id)
        except ValueError as exc:
            raise ValueError("cloud_recorder_id must be a UUID") from exc

    out = {
        "local_id": local_id,
        "cloud_recorder_id": cloud_recorder_id,
        "display_name": display_name,
        "url": str(rec.get("url") or "").strip(),
        "driver": str(rec.get("driver") or "auto").strip().lower() or "auto",
        "vendor": (str(rec.get("vendor")).strip() if rec.get("vendor") else None),
        "model": (str(rec.get("model")).strip() if rec.get("model") else None),
        "firmware": (str(rec.get("firmware")).strip() if rec.get("firmware") else None),
        "identity_fingerprint": (str(rec.get("identity_fingerprint")).strip()
                                 if rec.get("identity_fingerprint") else None),
        "is_primary": bool(rec.get("is_primary", False)),
        "is_configured": bool(rec.get("is_configured", True)),
    }
    return out


def validate_registry(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("recorder registry must be an object")
    if payload.get("schema") != REGISTRY_SCHEMA:
        raise ValueError("unsupported recorder registry schema")

    rows = payload.get("recorders")
    if not isinstance(rows, list):
        raise ValueError("recorder registry recorders must be an array")

    normalized = [_validate_record(row) for row in rows]
    ids = [row["local_id"] for row in normalized]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate recorder local_id")

    configured_primaries = [
        row for row in normalized if row["is_primary"] and row["is_configured"]
    ]
    if len(configured_primaries) > 1:
        raise ValueError("at most one configured recorder may be primary")
    if normalized and not configured_primaries:
        raise ValueError("a non-empty recorder registry needs one configured primary")

    return {"schema": REGISTRY_SCHEMA, "recorders": normalized}


def load_registry() -> dict:
    path = registry_path()
    if not path.exists():
        return {"schema": REGISTRY_SCHEMA, "recorders": []}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"could not read recorder registry: {exc}") from exc
    return validate_registry(raw)


def save_registry(payload: dict) -> dict:
    normalized = validate_registry(payload)
    path = registry_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(normalized, separators=(",", ":")), encoding="utf-8")
    # Prove the exact staged bytes parse and satisfy the schema before publish.
    validate_registry(json.loads(tmp.read_text(encoding="utf-8")))
    tmp.replace(path)
    return normalized


def recorders() -> list[dict]:
    return list(load_registry()["recorders"])


def recorder(local_id: str) -> dict | None:
    wanted = str(local_id)
    for row in recorders():
        if row["local_id"] == wanted:
            return row
    return None


def primary_recorder() -> dict | None:
    for row in recorders():
        if row["is_primary"] and row["is_configured"]:
            return row
    return None


def _read_legacy_public(config_path: Path) -> dict:
    section: dict[str, str] = {}
    if config_path.exists():
        ini = configparser.ConfigParser()
        ini.read(config_path, encoding="utf-8-sig")
        if ini.has_section("watchlog"):
            section = dict(ini.items("watchlog"))
    return section


def migrate_legacy_singleton(config_path: Path) -> dict | None:
    """Stage the current singleton recorder into the multi-recorder store.

    This is intentionally COPY-ONLY during the compatibility phase. The legacy
    singleton credential and watchlog.ini recorder keys are retained so 5.0.27
    continues to run unchanged. A later runtime-cutover migration may retire the
    legacy form only after the new runtime proves it can boot from this registry.

    Returns the primary recorder row, or None when no legacy recorder exists.
    """
    existing = load_registry()
    if existing["recorders"]:
        primary = primary_recorder()
        if primary:
            # Fail closed if the registry says a credential exists but it cannot
            # be decrypted. Never fall back to the legacy singleton silently.
            credential_store.load_recorder_credential(primary["local_id"])
        return primary

    section = _read_legacy_public(config_path)
    url = str(section.get("nvr_url") or "").strip()
    driver = str(section.get("nvr_driver") or "auto").strip().lower() or "auto"

    # Ensure any older plaintext/old-DPAPI form has first reached the existing
    # authoritative singleton DPAPI blob.
    singleton = credential_store.load_nvr_credential(config_path)
    if not url and singleton is None:
        return None
    if singleton is None:
        raise SecretError("legacy recorder exists without a protected credential")

    local_id = str(uuid.uuid4())
    credential_store.save_recorder_credential(
        local_id,
        singleton.get("username") or "admin",
        singleton.get("password") or "",
    )
    check = credential_store.load_recorder_credential(local_id)
    if (check.get("username") != (singleton.get("username") or "admin")
            or check.get("password") != (singleton.get("password") or "")):
        raise SecretError("per-recorder credential verification failed")

    row = {
        "local_id": local_id,
        "cloud_recorder_id": None,
        "display_name": "Primary Recorder",
        "url": url,
        "driver": driver,
        "vendor": None,
        "model": None,
        "firmware": None,
        "identity_fingerprint": None,
        "is_primary": True,
        "is_configured": True,
    }
    save_registry({"schema": REGISTRY_SCHEMA, "recorders": [row]})

    # Re-read both artifacts after publish. If either is unreadable, surface a
    # repair-required failure. Legacy remains untouched so rollback is possible.
    loaded = primary_recorder()
    if loaded is None or loaded["local_id"] != local_id:
        raise ValueError("recorder registry publish verification failed")
    credential_store.load_recorder_credential(local_id)
    return loaded


def add_recorder(*, display_name: str, url: str, driver: str,
                 username: str, password: str, is_primary: bool = False,
                 vendor: str | None = None, model: str | None = None,
                 firmware: str | None = None,
                 identity_fingerprint: str | None = None) -> dict:
    """Add a recorder locally without changing/removing existing history.

    Cloud recorder_id remains unset until the recorder-aware RPC sync assigns it.
    """
    current = load_registry()
    if any(r["url"] and r["url"] == str(url).strip() for r in current["recorders"]):
        raise ValueError("a recorder with this local address already exists")

    if is_primary:
        for row in current["recorders"]:
            if row["is_primary"] and row["is_configured"]:
                raise ValueError("a configured primary recorder already exists")

    local_id = str(uuid.uuid4())
    credential_store.save_recorder_credential(local_id, username, password)
    credential_store.load_recorder_credential(local_id)  # prove before registry publish

    row = {
        "local_id": local_id,
        "cloud_recorder_id": None,
        "display_name": display_name,
        "url": str(url).strip(),
        "driver": str(driver or "auto").strip().lower() or "auto",
        "vendor": vendor,
        "model": model,
        "firmware": firmware,
        "identity_fingerprint": identity_fingerprint,
        "is_primary": is_primary,
        "is_configured": True,
    }

    next_rows = list(current["recorders"]) + [row]
    try:
        save_registry({"schema": REGISTRY_SCHEMA, "recorders": next_rows})
    except Exception:
        # Registry did not publish, so do not leave a credential that has no
        # non-secret identity record.
        try:
            credential_store.delete_recorder_credential(local_id)
        except OSError:
            pass
        raise
    return recorder(local_id) or row


def _replace_record(local_id: str, updater) -> dict:
    current = load_registry()
    wanted = str(local_id)
    found = False
    rows = []
    for row in current["recorders"]:
        if row["local_id"] == wanted:
            found = True
            next_row = dict(row)
            updater(next_row)
            rows.append(next_row)
        else:
            rows.append(dict(row))
    if not found:
        raise ValueError("recorder not found")
    saved = save_registry({"schema": REGISTRY_SCHEMA, "recorders": rows})
    for row in saved["recorders"]:
        if row["local_id"] == wanted:
            return row
    raise ValueError("recorder update did not persist")


def rename_recorder(local_id: str, display_name: str) -> dict:
    name = str(display_name or "").strip()
    if not name:
        raise ValueError("recorder display_name is required")
    return _replace_record(local_id, lambda row: row.__setitem__("display_name", name))


def set_cloud_recorder_id(local_id: str, cloud_recorder_id: str | None) -> dict:
    """Attach/detach the deterministic cloud recorder UUID after wl_sync_recorders.

    Credentials and local identity never change here.
    """
    value = None
    if cloud_recorder_id:
        value = str(cloud_recorder_id).strip()
        try:
            uuid.UUID(value)
        except ValueError as exc:
            raise ValueError("cloud_recorder_id must be a UUID") from exc

    current = load_registry()
    if value and any(
        r["local_id"] != str(local_id)
        and r.get("cloud_recorder_id") == value
        for r in current["recorders"]
    ):
        raise ValueError("cloud recorder id already belongs to another local recorder")
    return _replace_record(
        local_id,
        lambda row: row.__setitem__("cloud_recorder_id", value),
    )


def make_primary(local_id: str) -> dict:
    """Move primary designation without deleting/disabling any recorder."""
    current = load_registry()
    wanted = str(local_id)
    if not any(
        r["local_id"] == wanted and r["is_configured"]
        for r in current["recorders"]
    ):
        raise ValueError("configured recorder not found")

    rows = []
    for row in current["recorders"]:
        next_row = dict(row)
        next_row["is_primary"] = next_row["local_id"] == wanted
        rows.append(next_row)
    save_registry({"schema": REGISTRY_SCHEMA, "recorders": rows})
    return recorder(wanted)


def disable_recorder(local_id: str) -> dict:
    """Disable future runtime use while preserving registry/history and credential.

    The configured primary cannot be disabled until another configured recorder
    has been made primary. Ordinary setup flows intentionally have no hard delete.
    """
    row = recorder(local_id)
    if row is None:
        raise ValueError("recorder not found")
    if not row["is_configured"]:
        return row
    if row["is_primary"]:
        raise ValueError("choose another primary recorder before disabling this recorder")
    return _replace_record(
        local_id,
        lambda item: item.__setitem__("is_configured", False),
    )


def enable_recorder(local_id: str) -> dict:
    row = recorder(local_id)
    if row is None:
        raise ValueError("recorder not found")
    return _replace_record(
        local_id,
        lambda item: item.__setitem__("is_configured", True),
    )


def update_recorder_identity(
    local_id: str,
    *,
    url: str | None = None,
    driver: str | None = None,
    vendor: str | None = None,
    model: str | None = None,
    firmware: str | None = None,
    identity_fingerprint: str | None = None,
) -> dict:
    """Refresh non-secret observed recorder facts after a successful local proof."""
    def apply(row: dict) -> None:
        if url is not None:
            row["url"] = str(url).strip()
        if driver is not None:
            row["driver"] = str(driver or "auto").strip().lower() or "auto"
        if vendor is not None:
            row["vendor"] = str(vendor).strip() or None
        if model is not None:
            row["model"] = str(model).strip() or None
        if firmware is not None:
            row["firmware"] = str(firmware).strip() or None
        if identity_fingerprint is not None:
            row["identity_fingerprint"] = str(identity_fingerprint).strip() or None

    current = load_registry()
    wanted_url = str(url).strip() if url is not None else None
    if wanted_url and any(
        r["local_id"] != str(local_id)
        and r.get("url")
        and r["url"] == wanted_url
        for r in current["recorders"]
    ):
        raise ValueError("a recorder with this local address already exists")
    return _replace_record(local_id, apply)
