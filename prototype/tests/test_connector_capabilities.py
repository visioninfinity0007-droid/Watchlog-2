#!/usr/bin/env python3
"""Runtime capability truth contracts for the production Site Connector."""
from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

AGENT = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT))

import connector_capabilities as cc  # noqa: E402


def _cfg(root: Path):
    cfg = SimpleNamespace(state_path=root / "agent_state.json")
    identity = root / "recorder_identity.json"
    identity.write_text(json.dumps({
        "vendor": "Dahua", "model": "DH-XVR1B08-I",
        "serial": "SN-ONE", "driver": "dahua-cgi",
        "url": "http://192.168.1.108"
    }), encoding="utf-8")
    return cfg


def test_base_connector_does_not_claim_clip_or_local_analytics_runtime():
    with tempfile.TemporaryDirectory() as td:
        caps = set(cc.runtime_capabilities(_cfg(Path(td))))
        assert caps == {
            "site_control_runtime",
            "operations_evidence_still",
            "recorder_probe_v2",
        }
        assert "operations_evidence_clip" not in caps
        assert "operations_runtime" not in caps
        assert "operations_extended_primitives" not in caps
        assert "multi_agent_fencing" not in caps
        assert "archive_processing" not in caps


def test_successful_local_proof_enables_clip_capability():
    with tempfile.TemporaryDirectory() as td:
        cfg = _cfg(Path(td))
        cc.mark_proof(cfg, "operations_evidence_clip", {"driver": "dahua-cgi", "bytes": 4096})
        assert cc.has_proof(cfg, "operations_evidence_clip")
        assert "operations_evidence_clip" in cc.runtime_capabilities(cfg)


def test_replacing_recorder_revokes_old_clip_proof():
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        cfg = _cfg(root)
        cc.mark_proof(cfg, "operations_evidence_clip", {"driver": "dahua-cgi", "bytes": 4096})
        assert cc.has_proof(cfg, "operations_evidence_clip")
        (root / "recorder_identity.json").write_text(json.dumps({
            "vendor": "Dahua", "model": "DH-XVR1B08-I",
            "serial": "SN-TWO", "driver": "dahua-cgi",
            "url": "http://192.168.1.109"
        }), encoding="utf-8")
        assert not cc.has_proof(cfg, "operations_evidence_clip")
        assert "operations_evidence_clip" not in cc.runtime_capabilities(cfg)


def test_proof_file_contains_no_credentials_or_urls():
    with tempfile.TemporaryDirectory() as td:
        cfg = _cfg(Path(td))
        cc.mark_proof(cfg, "operations_evidence_clip", {"driver": "dahua-cgi", "bytes": 4096})
        raw = cc.proof_path(cfg).read_text(encoding="utf-8")
        lower = raw.lower()
        assert "password" not in lower
        assert "username" not in lower
        assert "agent_key" not in lower
        assert "http://" not in lower and "https://" not in lower


def test_report_once_sends_exact_truthful_set():
    class Cloud:
        def __init__(self):
            self.calls = []

        def call(self, fn, **kwargs):
            self.calls.append((fn, kwargs))
            return {"ok": True}

    with tempfile.TemporaryDirectory() as td:
        cfg = _cfg(Path(td))
        cloud = Cloud()
        state = {"agent_id": "a1", "agent_key": "k1"}
        sent = cc.report_once(cloud, state, cfg)
        assert len(cloud.calls) == 1
        fn, kwargs = cloud.calls[0]
        assert fn == "wl_agent_report_capabilities"
        assert kwargs["p_agent_id"] == "a1"
        assert kwargs["p_agent_key"] == "k1"
        assert kwargs["p_capabilities"] == sent
        assert "operations_evidence_clip" not in sent


if __name__ == "__main__":
    tests = [v for k, v in globals().copy().items()
             if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} Site Connector capability checks passed")
