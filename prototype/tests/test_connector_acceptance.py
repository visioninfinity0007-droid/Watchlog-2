#!/usr/bin/env python3
"""Production Site Connector acceptance contracts.

Connector mode intentionally has no local WatchLog-AI requirement, but evidence-video
export is a hard readiness gate. This is separate from the legacy/source acceptance
tests so development-mode behavior remains backward compatible.
"""
from __future__ import annotations

import io
import json
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace

AGENT = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT))

import watchlog_agent as wa  # noqa: E402


class FakeDriver:
    name = "dahua-cgi"

    def __init__(self, events=1):
        self.events = events
        self.closed = False

    def list_channels(self):
        return [SimpleNamespace(channel="1", name="Gate")]

    def stream_events(self, stop):
        for _ in range(self.events):
            if stop.is_set():
                return
            yield SimpleNamespace(channel="1", event_type="motion")

    def close(self):
        self.closed = True


class FakeSpool:
    def count(self):
        return 0

    def close(self):
        pass


def _run(clip_bytes=b"DHAV" + b"\0" * 256, events=1):
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        cfg = SimpleNamespace(
            nvr_url="http://10.0.0.9",
            supabase_url="https://example.supabase.co",
            publishable_key="pk_test",
            nvr_driver="dahua-cgi",
            nvr_password="not-printed",
            state_path=root / "agent_state.json",
            spool_path=root / "spool.sqlite",
            spool_max_rows=0,
            connector_mode=True,
            connector_require_clip_acceptance=True,
            connector_accept_clip_seconds=10,
            detect=False,
        )
        driver = FakeDriver(events=events)
        kwargs = dict(
            _state={"agent_id": "agent-1", "agent_key": "key-1", "site_id": "site-1"},
            _open_driver=lambda _cfg: (
                driver,
                SimpleNamespace(vendor="Dahua", model="DH-XVR1B08-I"),
            ),
            _cloud_factory=lambda: object(),
            _heartbeat=lambda cloud, state, device: None,
            _spool_factory=lambda: FakeSpool(),
            _archive=lambda drv, channel: {
                "status": "verified",
                "detail": "archive searchable",
            },
            _clip_probe=lambda drv, channel: clip_bytes,
            _ini_text="",
            live_seconds=1,
        )
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = wa.cmd_accept(cfg, **kwargs)
        output = buf.getvalue()
        report = json.loads(output.split("ACCEPTANCE_JSON ", 1)[1].splitlines()[0])
        proof_path = root / "connector_capability_proofs.json"
        proof = json.loads(proof_path.read_text(encoding="utf-8")) if proof_path.exists() else {}
        return code, output, report, proof


def test_connector_ready_requires_real_clip_bytes():
    code, _out, report, proof = _run()
    assert code == 0
    assert report["ready"] is True
    by = {row["key"]: row for row in report["checks"]}
    assert by["clip"]["status"] == "pass"
    assert (proof.get("proofs") or {}).get("operations_evidence_clip", {}).get("ok") is True


def test_connector_blocks_when_clip_export_returns_nothing():
    code, out, report, proof = _run(clip_bytes=None)
    assert code == 2
    assert "RESULT: BLOCKED" in out
    by = {row["key"]: row for row in report["checks"]}
    assert by["clip"]["hard"] is True
    assert by["clip"]["status"] == "blocked"
    assert "operations_evidence_clip" not in (proof.get("proofs") or {})


def test_connector_acceptance_contains_no_local_ai_gate():
    _code, _out, report, _proof = _run()
    keys = [row["key"] for row in report["checks"]]
    assert keys == [
        "config", "identity", "cloud", "recorder", "cameras",
        "spool", "security", "clip", "runtime", "archive", "live",
    ]
    assert "ai" not in keys


def test_quiet_event_stream_warns_but_clip_proof_can_still_accept():
    code, _out, report, _proof = _run(events=0)
    by = {row["key"]: row for row in report["checks"]}
    assert code == 0
    assert by["live"]["status"] == "warn"
    assert by["clip"]["status"] == "pass"


if __name__ == "__main__":
    tests = [v for k, v in globals().copy().items()
             if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} Site Connector acceptance checks passed")
