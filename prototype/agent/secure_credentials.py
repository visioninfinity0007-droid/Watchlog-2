"""Windows-local secret storage for the WatchLog Site Agent.

Recorder credentials must remain onsite, but they also must not sit in plaintext
inside ``watchlog.ini``. Windows releases use machine-scoped DPAPI so the
interactive elevated setup process and the SYSTEM background task can both
unwrap the same credential on this PC. The protected blob is useless when
copied to another machine.

Environment-provided passwords remain supported and are never persisted by
this module. Existing plaintext INI files are migrated on the next Windows
configuration read.
"""
from __future__ import annotations

import base64
import configparser
import ctypes
import os
from ctypes import wintypes
from pathlib import Path

PROTECTED_KEY = "nvr_password_dpapi"
LEGACY_KEY = "nvr_password"
CRYPTPROTECT_LOCAL_MACHINE = 0x4


class CredentialError(RuntimeError):
    pass


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD),
                ("pbData", ctypes.POINTER(ctypes.c_byte))]


def _blob(data: bytes):
    if not data:
        return _DATA_BLOB(0, None), None
    buf = ctypes.create_string_buffer(data)
    return _DATA_BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_byte))), buf


def _crypt32():
    if os.name != "nt":
        raise CredentialError("Windows DPAPI is only available on Windows")
    return ctypes.windll.crypt32, ctypes.windll.kernel32


def protect(secret: str) -> str:
    """Return a base64 machine-scoped DPAPI blob for *secret*."""
    if not secret:
        return ""
    crypt32, kernel32 = _crypt32()
    raw, keepalive = _blob(secret.encode("utf-8"))
    del keepalive  # the blob keeps the buffer referenced for this call
    out = _DATA_BLOB()
    ok = crypt32.CryptProtectData(
        ctypes.byref(raw), "WatchLog recorder credential", None, None, None,
        CRYPTPROTECT_LOCAL_MACHINE, ctypes.byref(out))
    if not ok:
        raise CredentialError(f"CryptProtectData failed ({kernel32.GetLastError()})")
    try:
        payload = ctypes.string_at(out.pbData, out.cbData)
        return base64.b64encode(payload).decode("ascii")
    finally:
        if out.pbData:
            kernel32.LocalFree(out.pbData)


def unprotect(encoded: str) -> str:
    """Unwrap a base64 machine-scoped DPAPI blob on the same Windows PC."""
    if not encoded:
        return ""
    crypt32, kernel32 = _crypt32()
    try:
        protected = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise CredentialError("invalid protected recorder credential") from exc
    raw, keepalive = _blob(protected)
    del keepalive
    out = _DATA_BLOB()
    ok = crypt32.CryptUnprotectData(
        ctypes.byref(raw), None, None, None, None, 0, ctypes.byref(out))
    if not ok:
        raise CredentialError(f"CryptUnprotectData failed ({kernel32.GetLastError()})")
    try:
        return ctypes.string_at(out.pbData, out.cbData).decode("utf-8")
    except UnicodeDecodeError as exc:
        raise CredentialError("protected recorder credential is unreadable") from exc
    finally:
        if out.pbData:
            kernel32.LocalFree(out.pbData)


def password_from_section(section: dict[str, str], ini_path: Path | None = None) -> str:
    """Read the recorder password and migrate legacy plaintext on Windows."""
    env_password = os.environ.get("WATCHLOG_NVR_PASSWORD")
    if env_password:
        return env_password
    protected = section.get(PROTECTED_KEY, "").strip()
    if protected:
        return unprotect(protected)
    legacy = section.get(LEGACY_KEY, "")
    if legacy and os.name == "nt" and ini_path:
        migrate_legacy_password(ini_path, legacy)
    return legacy


def _load(path: Path) -> configparser.ConfigParser:
    ini = configparser.ConfigParser()
    if path.exists():
        ini.read(path, encoding="utf-8-sig")
    if not ini.has_section("watchlog"):
        ini.add_section("watchlog")
    return ini


def _atomic_write(path: Path, ini: configparser.ConfigParser) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8", newline="\n") as handle:
        ini.write(handle)
    tmp.replace(path)


def migrate_legacy_password(path: Path, password: str) -> None:
    """Replace a plaintext password in an existing INI with a DPAPI blob."""
    if os.name != "nt" or not password:
        return
    ini = _load(path)
    section = ini["watchlog"]
    section[PROTECTED_KEY] = protect(password)
    section.pop(LEGACY_KEY, None)
    _atomic_write(path, ini)


def write_watchlog_config(path: Path, values: dict) -> None:
    """Write a proven setup configuration without persisting plaintext secrets."""
    ini = configparser.ConfigParser()
    ini.add_section("watchlog")
    section = ini["watchlog"]
    for key, value in values.items():
        if key == LEGACY_KEY:
            continue
        if value is not None:
            section[key] = str(value)
    password = str(values.get(LEGACY_KEY) or "")
    if password:
        if os.name != "nt":
            # Source/dev environments are not customer releases. Keep the
            # legacy field there so existing Linux/macOS tests remain usable.
            section[LEGACY_KEY] = password
        else:
            section[PROTECTED_KEY] = protect(password)
    _atomic_write(path, ini)
