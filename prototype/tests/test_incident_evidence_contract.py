#!/usr/bin/env python3
"""Static/runtime contract for incident clips + recorder-native AI."""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
AGENT = ROOT / "prototype" / "agent"
sys.path.insert(0, str(AGENT))


def main() -> int:
    migration = (ROOT / "prototype/supabase/migrations/0040_incident_evidence.sql").read_text(encoding="utf-8")
    hardening = (ROOT / "prototype/supabase/migrations/0041_incident_evidence_hardening.sql").read_text(encoding="utf-8")
    portal = (ROOT / "portal/app/incidents/page.js").read_text(encoding="utf-8")
    analytics_page = (ROOT / "portal/app/analytics/page.js").read_text(encoding="utf-8")
    evidence = (AGENT / "incident_evidence.py").read_text(encoding="utf-8")
    native = (AGENT / "native_collector.py").read_text(encoding="utf-8")
    dahua = (AGENT / "drivers/dahua_field.py").read_text(encoding="utf-8")
    release = (AGENT / "release_agent.py").read_text(encoding="utf-8")
    build = (AGENT / "build_exe.ps1").read_text(encoding="utf-8")
    edge = (ROOT / "prototype/supabase/functions/incident-clip-upload/index.ts").read_text(encoding="utf-8")

    # Database/storage: private, tenant-scoped, request-only, bounded.
    assert "incident_clip_requests" in migration
    assert "'incident-clips', 'incident-clips', false" in migration
    assert "wl_request_incident_clip" in migration
    assert "wl_claim_incident_clip" in migration
    assert "wl_auth_agent" in migration
    assert "account_status='active'" in migration
    assert "50000000" in migration
    assert "pre_seconds + post_seconds <= 120" in migration
    for forbidden in ("nvr_password", "recorder_password", "rtsp_url", "stream_url"):
        assert forbidden not in migration.lower(), f"secret/stream field leaked into cloud schema: {forbidden}"

    # Storage read policy goes through a definer helper because the metadata
    # table intentionally grants authenticated users no direct table access.
    assert "wl_can_read_incident_clip_object" in hardening
    assert "security definer" in hardening.lower()
    assert "storage.foldername(name)" in hardening
    assert "wl_my_tenant()" in hardening
    assert "attempt_count=0" in hardening

    # Portal makes footage an explicit operator action and uses private signed playback.
    assert "Retrieve footage" in portal
    assert "wl_request_incident_clip" in portal
    assert "wl_incident_clip_status" in portal
    assert '.storage.from("incident-clips").createSignedUrl' in portal
    assert "No continuous cloud video" in portal
    assert "Detection source" in portal
    assert "evidence_source" in portal

    # Analytics makes recorder-native processing visible without claiming identity recognition.
    assert "Recorder-native AI" in analytics_page
    assert 'processing==="recorder_native"' in analytics_page
    assert "does not perform facial identity recognition" in analytics_page

    # Agent only claims on-demand work; the upload uses a short-lived signed URL.
    assert "wl_claim_incident_clip" in evidence
    assert "driver.get_clip" in evidence
    assert "requests.put" in evidence
    assert "signed_url" in evidence
    assert "continuous video upload is disabled" in evidence
    assert "imageio_ffmpeg" in evidence and "imageio-ffmpeg" in build

    # Edge function does custom agent-secret validation without exposing service credentials.
    assert "wl_incident_clip_upload_context" in edge
    assert "createSignedUploadUrl" in edge
    assert "wl_complete_incident_clip" in edge
    assert "SUPABASE_SERVICE_ROLE_KEY" in edge
    assert "agent_key" in edge

    # Native Dahua SMD/IVS events bypass redundant local classification; generic
    # motion still uses WatchLog's on-site detector.
    assert 'classification_source"] = "recorder_ai"' in dahua
    for code in ("SmartMotionHuman", "SmartMotionVehicle", "CrossLineDetection", "CrossRegionDetection"):
        assert code in dahua
    assert 'classification_source") == "recorder_ai"' in native
    assert 'classification_source"] = "watchlog_local_ai"' in native
    assert "local detector not re-run" in native
    assert "native_collector.collector" in release

    # Playback is bounded and uses the Dahua recorded-window CGI, never the
    # 37777 binary SDK port or continuous RTSP.
    assert "/cgi-bin/loadfile.cgi" in dahua
    assert "startTimeRealUTC" in dahua and "endTimeRealUTC" in dahua
    assert "subtype=1" in dahua and "subtype=0" in dahua
    assert "MAX_CLIP_BYTES = 50_000_000" in dahua
    assert "37777" not in dahua
    assert "rtsp://" not in dahua.lower()

    # Small runtime proof: native smart event is tagged; generic motion is not.
    from drivers.dahua_field import DahuaFieldDriver
    driver = DahuaFieldDriver("http://127.0.0.1", "user", "pass", 1)
    smart = driver._parse_line("Code=SmartMotionHuman;action=Start;index=0;data={}")
    assert smart is not None and smart.event_type == "person"
    assert smart.payload.get("classification_source") == "recorder_ai"
    assert smart.payload.get("native_ai") is True
    motion = driver._parse_line("Code=VideoMotion;action=Start;index=1;data={}")
    assert motion is not None and motion.event_type == "motion"
    assert motion.payload.get("classification_source") != "recorder_ai"

    # Substream first, main-stream fallback, without touching a network.
    calls = []
    def fake_window(channel, start, end, subtype):
        calls.append(subtype)
        return b"video" if subtype == 0 else None
    driver._download_window = fake_window
    now = datetime.now(timezone.utc)
    assert driver.get_clip("1", now, now + timedelta(seconds=30)) == b"video"
    assert calls == [1, 0]
    driver.close()

    print("OK: incident evidence + recorder-native AI contract passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
