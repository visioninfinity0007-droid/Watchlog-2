#!/usr/bin/env python3
"""Contract/unit checks for recorder-native AI and on-demand incident evidence."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
AGENT = ROOT / "prototype" / "agent"
sys.path.insert(0, str(AGENT))

from dahua_archive import _parse_device_clock, _parse_items  # noqa: E402
from drivers.native_recorder import NativeDahuaDriver, NativeHikvisionDriver  # noqa: E402


def test_dahua_native_smd_and_ivs_provenance():
    driver = NativeDahuaDriver("http://127.0.0.1", "admin", "x", timeout=1)
    smart = driver._parse_line("Code=SmartMotionHuman;action=Start;index=0;data={}")
    assert smart is not None
    assert smart.event_type == "person"
    assert smart.payload["native_ai"] is True
    assert smart.payload["source"] == "recorder_native_ai"
    assert smart.payload["native_code"] == "SmartMotionHuman"
    generic = driver._parse_line("Code=VideoMotion;action=Start;index=1;data={}")
    assert generic is not None and generic.event_type == "motion"
    assert not generic.payload.get("native_ai")
    assert generic.payload["source"] == "recorder_event"
    driver.close()


def test_hikvision_native_smart_event_provenance():
    driver = NativeHikvisionDriver("http://127.0.0.1", "admin", "x", timeout=1)
    raw = b"""<?xml version='1.0'?>
    <EventNotificationAlert>
      <eventType>lineDetection</eventType><eventState>active</eventState>
      <channelID>1</channelID><dateTime>2026-09-05T10:00:00Z</dateTime>
      <activePostCount>1</activePostCount>
    </EventNotificationAlert>"""
    event = driver._parse_alert(raw)
    assert event is not None and event.event_type == "line_crossing"
    assert event.payload["native_ai"] is True
    assert event.payload["source"] == "recorder_native_ai"
    driver.close()


def test_packaged_collector_is_connectivity_only():
    src = (AGENT / "connector_event_collector.py").read_text(encoding="utf-8")
    assert "recorder-native" in src
    assert 'payload.get("native_ai")' in src
    assert 'payload.setdefault("source", "recorder_native_ai")' in src
    assert "vision.build" not in src
    assert "classify_event(" not in src


def test_dahua_clip_uses_zero_based_search_but_one_based_download():
    src = (AGENT / "dahua_archive.py").read_text(encoding="utf-8")
    compact = src.replace(" ", "")
    assert "/cgi-bin/mediaFileFind.cgi" in src
    assert '"action":"findFile"' in compact
    assert '"action":"findNextFile"' in compact
    assert "/cgi-bin/loadfile.cgi" in src
    assert '"action":"startLoad"' in compact
    assert "/cgi-bin/RPC_Loadfile" in src
    assert "FilePath" in src
    assert "int(str(channel))-1" in compact   # mediaFileFind native index
    assert "download_channel=int(str(channel))" in compact
    assert '"channel":download_channel' in compact
    assert "MAX_CLIP_BYTES=32*1024*1024" in compact
    assert "getCurrentTime" in src
    assert "find_recordings(driver, channel, start, end, max_items=1)" in src


def test_dahua_archive_response_parsers_are_strict():
    clock = _parse_device_clock("result=2026-09-12 17:01:02\r\n")
    assert (clock.year, clock.month, clock.day, clock.hour, clock.minute, clock.second) == (
        2026, 9, 12, 17, 1, 2)
    rows = _parse_items(
        "found=1\r\n"
        "items[0].Channel=0\r\n"
        "items[0].StartTime=2026-09-12 16:58:00\r\n"
        "items[0].EndTime=2026-09-12 17:03:00\r\n"
        "items[0].FilePath=/mnt/sda/record.dav\r\n"
    )
    assert len(rows) == 1
    assert rows[0]["Channel"] == "0"
    assert rows[0]["FilePath"].endswith("record.dav")


def test_clip_migrations_are_fail_closed_short_lived_and_physically_pruned():
    migrations = ROOT / "prototype" / "supabase" / "migrations"
    sql40 = (migrations / "0040_incident_footage_requests.sql").read_text(encoding="utf-8")
    sql41 = (migrations / "0041_incident_clip_fail_authz_hardening.sql").read_text(encoding="utf-8")
    lower = sql40.lower()
    for table in ("incident_clip_requests", "incident_clip_chunks"):
        assert f"alter table public.{table} enable row level security" in lower
        assert f"revoke all on table public.{table}" in lower
    for rpc in (
        "wl_request_incident_clip","wl_incident_clip_status","wl_incident_clip_chunk",
        "wl_agent_claim_clip_requests","wl_agent_upload_clip_chunk",
        "wl_agent_complete_clip","wl_agent_fail_clip",
    ):
        assert rpc in sql40
    assert "wl_require_role(array['owner','admin'])" in sql40
    assert "32 mb pilot limit" in lower and "24 hours" in lower and "60 seconds" in lower
    assert "recorder_url" not in lower and "recorder_password" not in lower
    hardened = sql41.lower()
    assert "clip request not claimed by this agent" in hardened
    assert "delete from public.incident_clip_chunks" in hardened
    assert "r.expires_at<=now()" in hardened
    assert "create extension if not exists pg_cron" in hardened
    assert "watchlog-prune-incident-clips" in hardened
    assert "cron.schedule" in hardened
    assert "wl_prune_incident_clips(24)" in hardened
    assert hardened.index("select * into v_request") < hardened.index("delete from public.incident_clip_chunks")


def test_portal_footage_download_fails_closed_on_integrity():
    # The AI-first refactor split Incidents into a review workspace (incidents/page.js) and a dedicated
    # Evidence surface at /incidents/evidence/ (which re-exports incidents/legacy.js). The fail-closed
    # footage-download integrity checks moved there and are reachable from the workspace ("Evidence
    # options"). This contract still enforces EVERY integrity property — only the file it reads changed
    # to where the download is actually implemented. No security assertion is removed.
    src = (ROOT / "portal" / "app" / "incidents" / "legacy.js").read_text(encoding="utf-8")
    assert (ROOT / "portal" / "app" / "incidents" / "evidence" / "page.js").read_text(encoding="utf-8").count("legacy") >= 1  # evidence surface uses this impl
    assert "This browser cannot verify the footage checksum" in src
    assert "blob.size!==Number(clip.bytes)" in src
    assert 'if(!clip.sha256)throw new Error("Footage checksum is missing.' in src
    assert "if(digest!==clip.sha256)" in src


def test_release_entrypoint_activates_all_production_policies():
    src = (AGENT / "release_agent.py").read_text(encoding="utf-8")
    assert "import watchlog_agent as app" in src
    assert "app.collector = connector_event_collector.collector" in src
    assert "self.detect = False" in src
    assert "self.recovery_ai_enabled = False" in src
    assert "import analytics_agent" not in src
    assert "dahua_archive.install()" in src
    assert "NativeDahuaDriver.get_clip = dahua_archive.get_clip" in src
    assert "incident_evidence.wrap_cmd_run" in src
    assert 'if explicit_setup:' in src
    assert "_setup_validation_complete" in src


if __name__ == "__main__":
    tests = [value for name, value in globals().copy().items()
             if name.startswith("test_") and callable(value)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} native-NVR/incident-evidence checks passed")
