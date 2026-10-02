"""Local multi-recorder registry for WatchLog Agent.

This layer is intentionally compatibility-only: it prepares a stable local
recorder identity and one encrypted credential per recorder without switching
the running 5.0.27 singleton runtime yet.

Non-secret registry:
    %ProgramData%\WatchLog\recorders.json

Encrypted credentials:
    %ProgramData%\WatchLog\Secrets\recorders\<local-recorder-uuid>.dpapi

The legacy singleton watchlog.ini + nvr_credential.dpapi remain intact during
this phase. They are retired only when the recorder-aware runtime has its own
transactional upgrade/rollback gate.
"""
from __future__ import annotations

import configparser
import json
import os
import uuid
from pathlib import Path

import credential_store
from windows_secret import SecretError

SCHEMA = "watchlog-recorders-v1"
_FORBIDDEN_KEYS = {
    "password", "nvr_password", "username", "nvr_username",
    "agent_key", "api_key", "token", "secret",
}


class RegistryError(RuntimeError):
    pass


def registry_path() -> Path:
    return credential_store.data_dir() / "recorders.json"


def _write_registry(payload: dict) -> None:
    path = registry_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    try:
        tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        # Parse the exact temp bytes before publication.
        parsed = json.loads(tmp.read_text(encoding="utf-8"))
        validate_registry(parsed)
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _valid_uuid(value: object) -> str:
    try:
        return str(uuid.UUID(str(value or "").strip()))
    except (ValueError, AttributeError, TypeError) as exc:
        raise RegistryError("recorder local_id must be a UUID") from exc


def _contains_forbidden_key(value: object) -> bool:
    if isinstance(value, dict):
        for key, child in value.items():
            if str(key).lower() in _FORBIDDEN_KEYS:
                return True
            if _contains_forbidden_key(child):
                return True
    elif isinstance(value, list):
        return any(_contains_forbidden_key(child) for child in value)
    return False


def validate_registry(payload: object) -> dict:
    if not isinstance(payload, dict) or payload.get("schema") != SCHEMA:
        raise RegistryError("unsupported or missing recorder registry schema")
    rows = payload.get("recorders")
    if not isinstance(rows, list):
        raise RegistryError("recorder registry must contain a recorders array")
    if _contains_forbidden_key(payload):
        raise RegistryError("recorder registry contains credential/secret material")

    ids: set[str] = set()
    primary_count = 0
    for row in rows:
        if not isinstance(row, dict):
            raise RegistryError("invalid recorder registry entry")
        rid = _valid_uuid(row.get("local_id"))
        if rid in ids:
            raise RegistryError("duplicate recorder local_id")
        ids.add(rid)
        if not str(row.get("url") or "").strip():
            raise RegistryError("recorder url required")
        if bool(row.get("is_primary")):
            primary_count += 1
        profiles = row.get("camera_profiles", [])
        if not isinstance(profiles, list):
            raise RegistryError("camera_profiles must be an array")
    if rows and primary_count != 1:
        raise RegistryError("recorder registry requires exactly one primary recorder")
    return payload


def load_registry() -> dict | None:
    path = registry_path()
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RegistryError("recorder registry is unreadable") from exc
    return validate_registry(payload)


def primary_recorder(payload: dict | None = None) -> dict | None:
    registry = payload if payload is not None else load_registry()
    if not registry:
        return None
    for row in registry["recorders"]:
        if row.get("is_primary"):
            return row
    return None


def verify_registry_credentials(payload: dict | None = None) -> None:
    registry = payload if payload is not None else load_registry()
    if not registry:
        return
    for row in registry["recorders"]:
        local_id = _valid_uuid(row.get("local_id"))
        try:
            cred = credential_store.load_recorder_credential_readonly(local_id)
        except SecretError as exc:
            raise RegistryError(f"recorder credential unreadable for {local_id}") from exc
        if not cred or not cred.get("username") or not cred.get("password"):
            raise RegistryError(f"recorder credential missing for {local_id}")


def _singleton_public_config(config_path: Path) -> dict | None:
    if not config_path.exists():
        return None
    ini = configparser.ConfigParser()
    try:
        ini.read(config_path, encoding="utf-8-sig")
    except configparser.Error as exc:
        raise RegistryError("watchlog.ini cannot be read for recorder migration") from exc
    if not ini.has_section("watchlog"):
        return None
    section = ini["watchlog"]
    url = str(section.get("nvr_url", "") or "").strip().rstrip("/")
    if not url:
        return None
    try:
        profiles = json.loads(section.get("camera_profiles_json", "[]") or "[]")
    except ValueError as exc:
        raise RegistryError("camera_profiles_json is invalid") from exc
    if not isinstance(profiles, list):
        raise RegistryError("camera_profiles_json must be an array")
    return {
        "url": url,
        "driver": str(section.get("nvr_driver", "auto") or "auto").strip().lower(),
        "camera_profiles": profiles,
    }


def migrate_singleton_if_needed(config_path: Path) -> tuple[bool, dict | None]:
    """Prepare the per-recorder registry from the legacy singleton config.

    This is deliberately a COPY phase:
      1. prove/read the authoritative singleton credential,
      2. create + verify a per-recorder encrypted copy,
      3. atomically publish + verify recorders.json,
      4. KEEP the singleton files intact for 5.0.27 compatibility.

    A later recorder-aware runtime cutover may retire the singleton only after
    its own rollback-safe validation.
    """
    existing = load_registry()
    if existing is not None:
        verify_registry_credentials(existing)
        return False, existing

    public = _singleton_public_config(config_path)
    if public is None:
        return False, None

    try:
        singleton = credential_store.load_nvr_credential(config_path)
    except SecretError as exc:
        raise RegistryError("legacy recorder credential cannot be migrated") from exc
    if not singleton or not singleton.get("username") or not singleton.get("password"):
        raise RegistryError("legacy recorder credential is missing")

    local_id = str(uuid.uuid4())
    new_path = credential_store.recorder_credential_path(local_id)
    published_registry = False
    try:
        credential_store.save_recorder_credential(
            local_id, singleton["username"], singleton["password"]
        )
        copied = credential_store.load_recorder_credential_readonly(local_id)
        if (
            not copied
            or copied.get("username") != singleton.get("username")
            or copied.get("password") != singleton.get("password")
        ):
            raise RegistryError("per-recorder credential verification failed")

        payload = {
            "schema": SCHEMA,
            "migration_state": "singleton-mirror",
            "recorders": [{
                "local_id": local_id,
                "cloud_recorder_id": None,
                "display_name": "Primary Recorder",
                "url": public["url"],
                "driver": public["driver"],
                "is_primary": True,
                "is_configured": True,
                "camera_profiles": public["camera_profiles"],
            }],
        }
        _write_registry(payload)
        published_registry = True
        verified = load_registry()
        verify_registry_credentials(verified)
        return True, verified
    except BaseException:
        # Before recorders.json is committed this new credential is disposable;
        # never touch the authoritative singleton credential/config.
        if not published_registry:
            try:
                new_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise
