#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def check(name, cond):
    if not cond:
        raise AssertionError(name)
    print(f"PASS {name}")


def main():
    mig = (ROOT / "prototype" / "supabase" / "migrations" / "0030_report_channel_destinations.sql").read_text()
    portal = (ROOT / "portal" / "app" / "reports" / "page.js").read_text()
    reporter = (ROOT / "prototype" / "reporter" / "daily_report.py").read_text()

    check("migration stores WhatsApp destination", "whatsapp_destination" in mig)
    check("migration stores email destination", "email_destination" in mig)
    check("migration validates both destinations", "channel = 'both' and whatsapp_destination is not null and email_destination is not null" in mig)
    check("v2 recipient RPC exists", "wl_add_recipient_v2" in mig)
    check("portal uses v2 recipient RPC", 'rpc("wl_add_recipient_v2"' in portal)
    check("portal has separate WhatsApp input", "p_whatsapp_destination" in portal)
    check("portal has separate email input", "p_email_destination" in portal)
    check("reporter reads both destinations", "whatsapp_destination, email_destination" in reporter)
    check("reporter routes WhatsApp destination", 'wa_dest if ch_name == "whatsapp"' in reporter)
    check("legacy impossible both shape is rejected", "requires separate phone and email destinations" in mig)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
