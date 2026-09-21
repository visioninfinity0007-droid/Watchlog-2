#!/usr/bin/env python3
"""Connectivity-first same-recorder rediscovery contracts."""
from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "agent"))

import connector_rediscovery as cr  # noqa: E402


def _cfg(tmp: Path):
    ini = tmp / "watchlog.ini"
    ini.write_text("[watchlog]\nnvr_url = http://192.168.1.10\nnvr_driver = dahua-cgi\n",
                   encoding="utf-8")
    return SimpleNamespace(
        state_path=tmp / "agent_state.json",
        _ini_path=ini,
        nvr_url="http://192.168.1.10",
        nvr_driver="dahua-cgi",
        nvr_username="admin",
        nvr_password="secret",
    )


def test_same_device_prefers_serial():
    expected = {"vendor": "Dahua", "model": "DH-XVR1B08-I", "serial": "ABC123"}
    assert cr.same_device(expected, SimpleNamespace(vendor="Dahua", model="OTHER", serial="ABC123"))
    assert not cr.same_device(expected, SimpleNamespace(vendor="Dahua", model="DH-XVR1B08-I", serial="WRONG"))


def test_model_fallback_requires_vendor_and_exact_model():
    expected = {"vendor": "Dahua", "model": "DH-XVR1B08-I", "serial": ""}
    assert cr.same_device(expected, SimpleNamespace(vendor="Dahua", model="DH-XVR1B08-I", serial=""))
    assert not cr.same_device(expected, SimpleNamespace(vendor="Hikvision", model="DH-XVR1B08-I", serial=""))
    assert not cr.same_device(expected, SimpleNamespace(vendor="Dahua", model="DH-XVR1B04-I", serial=""))


def test_identity_file_contains_no_credentials():
    with tempfile.TemporaryDirectory() as td:
        cfg = _cfg(Path(td))
        info = SimpleNamespace(vendor="Dahua", model="DH-XVR1B08-I",
                               serial="SN1", driver="dahua-cgi")
        cr.save_identity(cfg, info, "http://192.168.1.108")
        raw = cr.identity_path(cfg).read_text(encoding="utf-8")
        data = json.loads(raw)
        assert data["serial"] == "SN1"
        assert "secret" not in raw
        assert "password" not in raw.lower()
        assert "username" not in raw.lower()


def test_persist_url_changes_only_public_nvr_address():
    with tempfile.TemporaryDirectory() as td:
        cfg = _cfg(Path(td))
        cr._persist_public_url(cfg, "http://192.168.1.108")
        text = cfg._ini_path.read_text(encoding="utf-8")
        assert "nvr_url = http://192.168.1.108" in text
        assert "secret" not in text
        assert cfg.nvr_url == "http://192.168.1.108"


def test_dahua_candidate_uses_native_port_without_onvif():
    expected = {"vendor": "Dahua"}
    with patch.object(cr.discover, "fingerprint") as fp:
        assert cr._vendor_candidate(expected, "192.168.1.108", [80, 554, 37777])
        fp.assert_not_called()


if __name__ == "__main__":
    tests = [v for k, v in globals().copy().items()
             if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} connector rediscovery checks passed")
