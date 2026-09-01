#!/usr/bin/env python3
"""Offline contract gate for M3 report channel preferences.

A 'both' preference must never reuse a phone number as an email address. The
portal supplies two explicit destinations and migration 0030 stores them as
two normal per-channel routes, which the existing sender already handles.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG = (ROOT / "prototype/supabase/migrations/0030_report_channel_destinations.sql").read_text()
UI = (ROOT / "portal/app/reports/page.js").read_text()
REPORTER = (ROOT / "prototype/reporter/daily_report.py").read_text()

CASES = []


def case(name):
    def deco(fn):
        CASES.append((name, fn))
        return fn
    return deco


@case("corrected RPC accepts separate WhatsApp and email destinations")
def t_rpc_shape():
    assert "wl_add_recipient_v2" in MIG
    assert "p_whatsapp_destination" in MIG
    assert "p_email_destination" in MIG
    return "two explicit destination arguments"


@case("both preference becomes one WhatsApp row and one email row")
def t_atomic_routes():
    block = re.search(r"create or replace function public\.wl_add_recipient_v2.*?end \$\$;", MIG, re.S | re.I)
    assert block, "v2 function body not found"
    body = block.group(0).lower()
    assert "'whatsapp', v_wa" in body
    assert "'email', v_email" in body
    assert "p_channel in ('whatsapp', 'both')" in body
    assert "p_channel in ('email', 'both')" in body
    return "both inserts two normal channel routes"


@case("legacy impossible both rows are normalized safely")
def t_legacy():
    assert re.search(r"set\s+channel\s*=\s*'whatsapp'.*?where\s+channel\s*=\s*'both'", MIG, re.S | re.I)
    return "legacy rows preserve the route that could actually deliver"


@case("portal collects a phone and an email for both")
def t_ui():
    assert "whatsapp_destination" in UI
    assert "email_destination" in UI
    assert 'sb.rpc("wl_add_recipient_v2"' in UI
    assert 'form.channel === "both"' in UI
    return "UI sends both fields to corrected RPC"


@case("reporter remains channel + destination idempotent")
def t_reporter():
    assert "channel, destination" in REPORTER
    assert "report_deliveries" in REPORTER
    assert "and channel = %s and destination = %s" in REPORTER
    return "existing sender consumes the two rows independently"


def run() -> int:
    print("Report channel contract gate")
    print("=" * 64)
    passed = failed = 0
    for name, fn in CASES:
        try:
            detail = fn()
            print(f"  PASS  {name}\n          {detail}")
            passed += 1
        except Exception as exc:  # noqa: BLE001
            print(f"  FAIL  {name}\n          {exc}")
            failed += 1
    print("=" * 64)
    print(f"  {passed} passed, {failed} failed")
    return 1 if failed else 0


def test_report_channel_contract():
    assert run() == 0


if __name__ == "__main__":
    sys.exit(run())
