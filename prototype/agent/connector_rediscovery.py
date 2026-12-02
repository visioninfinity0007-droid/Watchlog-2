"""Conservative same-recorder rediscovery for the production Site Connector.

The configured recorder URL is authoritative while it works. A recovery candidate
must be an exact, locally approved private endpoint for this recorder, and must
prove the saved serial. Discovery alone is not authorization to send credentials.
Registry-bound callers may obtain a verified candidate but must use a separately
coordinated registry update; this module must not rewrite their singleton INI.
"""
from __future__ import annotations

import configparser
import json
import ipaddress
import os
import time
from pathlib import Path
from urllib.parse import urlsplit

from drivers import DriverError, build
from drivers.base import NvrAuthFailed


REDISCOVERY_AFTER_FAILURES = 3
REDISCOVERY_MIN_SECONDS = 300
MAX_AUTH_CANDIDATES = 4


def identity_path(cfg) -> Path:
    return cfg.state_path.parent / "recorder_identity.json"


def load_identity(cfg) -> dict:
    try:
        data = json.loads(identity_path(cfg).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def save_identity(cfg, info, base_url: str) -> None:
    """Persist non-secret recorder identity for later DHCP recovery."""
    data = {
        "vendor": str(getattr(info, "vendor", "") or ""),
        "model": str(getattr(info, "model", "") or ""),
        "serial": str(getattr(info, "serial", "") or ""),
        "driver": str(getattr(info, "driver", "") or cfg.nvr_driver or ""),
        "url": str(base_url or cfg.nvr_url or ""),
        "updated_at": int(time.time()),
    }
    path = identity_path(cfg)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, path)
    except Exception:  # noqa: BLE001
        pass


def same_device(expected: dict, info) -> bool:
    """A changed endpoint must prove the saved serial; model alone is never identity."""
    ev = str(expected.get("vendor") or "").strip().lower()
    es = str(expected.get("serial") or "").strip().lower()
    av = str(getattr(info, "vendor", "") or "").strip().lower()
    observed = str(getattr(info, "serial", "") or "").strip().lower()
    return bool(es and observed == es and (not ev or ev == av))


_PRIVATE_NETWORKS = tuple(ipaddress.ip_network(n) for n in
                          ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def approved_endpoints(cfg, urls) -> tuple[str, ...]:
    """Validate the entire explicit endpoint list before contacting any host.

    Approval must be recorded outside this module by Setup/site administration;
    this routine does not discover or assume approval from a port signature.
    """
    if not isinstance(urls, (tuple, list)) or len(urls) > MAX_AUTH_CANDIDATES:
        raise ValueError("bounded explicit recorder recovery endpoints required")
    result = []
    previous = urlsplit(str(getattr(cfg, "nvr_url", "") or ""))
    for raw in urls:
        if not isinstance(raw, str):
            raise ValueError("invalid approved recorder endpoint")
        try:
            u = urlsplit(raw)
            host = ipaddress.ip_address(u.hostname or "")
            port = u.port
        except ValueError as exc:
            raise ValueError("invalid approved recorder endpoint") from exc
        if (u.scheme not in ("http", "https") or u.username is not None or u.password is not None
                or u.path not in ("", "/") or u.query or u.fragment
                or not any(host in n for n in _PRIVATE_NETWORKS)
                or (port is not None and not 1 <= port <= 65535)
                or (previous.scheme == "https" and u.scheme != "https")):
            raise ValueError("recovery requires an approved private recorder endpoint without credentials")
        canonical = f"{u.scheme}://{host}" + (f":{port}" if port not in (None, 443 if u.scheme == "https" else 80) else "")
        if canonical not in result:
            result.append(canonical)
    return tuple(result)


def _close(driver) -> None:
    if driver is not None:
        try:
            driver.close()
        except Exception:
            pass


def probe_approved_recorder(cfg, expected: dict, approved_urls, log=lambda _m: None):
    """Return (url, driver, info) for one serial-verified approved endpoint.

    No network discovery, credential mutation, identity rewrite or registry write.
    The caller owns the returned open session and must still coordinate adoption.
    """
    try:
        endpoints = approved_endpoints(cfg, approved_urls)
    except ValueError:
        log("recorder recovery refused: invalid approved endpoint list")
        return None
    saved_serial = str(expected.get("serial") or "").strip()
    pin = str(getattr(cfg, "recorder_identity_fingerprint", "") or "").strip()
    if (not saved_serial or (getattr(cfg, "recorder_local_id", None) and
                             (not pin.lower().startswith("serial:") or
                              pin[7:].strip().lower() != saved_serial.lower()))
            or getattr(cfg, "credential_error", None)):
        log("recorder recovery refused: saved identity or credential not verified")
        return None
    if not endpoints:
        log("recorder recovery skipped: no approved alternate endpoint")
        return None
    driver_name = str(expected.get("driver") or getattr(cfg, "nvr_driver", "") or "").strip().lower()
    if driver_name not in ("dahua-cgi", "hikvision-isapi", "onvif"):
        log("recorder recovery refused: no explicit supported driver")
        return None
    matches = []
    for url in endpoints:
        driver = None
        try:
            driver = build(driver_name, url, cfg.nvr_username, cfg.nvr_password, 5)
            driver.restrict_recovery_endpoint(url)
            info = driver.probe()
            if same_device(expected, info):
                matches.append((url, driver, info))
                driver = None
        except DriverError as exc:
            if isinstance(exc, NvrAuthFailed) or any(
                    code in str(exc).lower() for code in ("http 401", "http 403", "invalid username or password",
                                                         "rejected the username or password", "sender not authorized")):
                for _, candidate, _ in matches:
                    _close(candidate)
                log("recorder recovery stopped after authentication refusal")
                return None
        except Exception:
            pass
        finally:
            _close(driver)
    if len(matches) != 1:
        for _, driver, _ in matches:
            _close(driver)
        log("recorder recovery refused: no unique serial-verified approved endpoint")
        return None
    return matches[0]


def _persist_public_url(cfg, url: str) -> None:
    """Persist only the public recorder URL; recorder credentials remain in DPAPI."""
    cfg.nvr_url = url.rstrip("/")
    path = getattr(cfg, "_ini_path", None)
    if not path:
        return
    path = Path(path)
    try:
        ini = configparser.ConfigParser()
        if path.exists():
            ini.read(path, encoding="utf-8-sig")
        if not ini.has_section("watchlog"):
            ini.add_section("watchlog")
        ini["watchlog"]["nvr_url"] = cfg.nvr_url
        tmp = path.with_suffix(path.suffix + ".tmp")
        with tmp.open("w", encoding="utf-8", newline="\n") as handle:
            ini.write(handle)
        os.replace(tmp, path)
    except Exception:  # noqa: BLE001
        # In-memory recovery still restores service; persistence can be repaired later.
        pass


def rediscover_same_recorder(cfg, log=lambda _m: None, *, approved_urls=()):
    """Legacy singleton adapter; automatic registry relocation is not authorized here."""
    if getattr(cfg, "recorder_local_id", None):
        log("recorder recovery requires coordinated registry update")
        return None
    result = probe_approved_recorder(cfg, load_identity(cfg), approved_urls, log)
    if result is None:
        return None
    url, driver, info = result
    _persist_public_url(cfg, url)
    save_identity(cfg, info, url)
    log("recorder recovery: saved serial proven at approved endpoint")
    return driver, info


def persist_verified_registry_recovery(cfg, *, site_id, approved_urls, log=lambda _m: None, before_commit=None):
    """Explicit approved recovery preparation for a stopped/quiesced recorder.

    Verify against the current stamped registry and credential generation, then
    commit only the URL and strict transport policy under the shared write guard.
    The caller must coordinate stopping/restarting the installed agent. This
    function does not start workers, mutate a running config, or change logins.
    """
    import recorder_registry as rr
    import credential_store as cs

    local_id = getattr(cfg, "recorder_local_id", None)
    before = rr.load_registry()
    row = next((r for r in before["recorders"] if r["local_id"] == local_id), None)
    if (not site_id or before.get("site_id") != site_id or row is None
            or not row["is_configured"] or not row["cloud_recorder_id"]
            or row["cloud_recorder_id"] != getattr(cfg, "recorder_cloud_id", None)
            or row["url"].rstrip("/") != str(cfg.nvr_url).rstrip("/")
            or row["driver"] != cfg.nvr_driver
            or row["identity_fingerprint"] != getattr(cfg, "recorder_identity_fingerprint", None)
            or not rr._serial(row["identity_fingerprint"])):
        raise rr.RegistryChanged("recorder recovery configuration is not current and bound")
    generation = cs.recorder_credential_generation(local_id)
    if generation in ("absent","unknown") or generation != getattr(cfg,"credential_generation_seen",None):
        raise rr.RegistryChanged("recorder recovery credential generation is not current")
    credentials = cs.load_recorder_credential(local_id)
    if credentials.get("username") != cfg.nvr_username or credentials.get("password") != cfg.nvr_password:
        raise rr.RegistryChanged("recorder recovery credential is not current")
    endpoints = approved_endpoints(cfg, approved_urls)
    # Do not contact an address reserved by another row, even a disabled one.
    for url in endpoints:
        rr._reject_duplicate(before["recorders"], url, row["identity_fingerprint"], ignore_local_id=local_id)
        if rr._endpoint(url) == rr._endpoint(row["url"]):
            raise ValueError("alternate recorder endpoint must differ from current endpoint")
    result = probe_approved_recorder(cfg, {"serial":rr._serial(row["identity_fingerprint"]),
                                         "vendor":row["vendor"],"driver":row["driver"]},endpoints,log)
    if result is None:
        return None
    url, driver, info = result
    try:
        with rr.registry_write_guard():
            if before_commit is not None and before_commit() is not True:
                raise rr.RegistryChanged("recorder maintenance state changed; recovery refused")
            if rr.load_registry() != before or cs.recorder_credential_generation(local_id) != generation:
                raise rr.RegistryChanged("recorder recovery preimage changed; verify again")
            changed = {**before, "recorders":[dict(r, url=url, strict_recovery_transport=True)
                       if r["local_id"] == local_id else r for r in before["recorders"]]}
            saved = rr.save_registry(changed, expected=before)
            return next(r for r in saved["recorders"] if r["local_id"] == local_id)
    finally:
        _close(driver)
