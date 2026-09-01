#!/usr/bin/env python3
"""WatchLog daily report generator and delivery runner.

A run always creates the authoritative daily report snapshot and branded PDF
before delivery. Channel delivery is optional and idempotent. This means the
customer's report library remains complete even when email or WhatsApp is not
configured, paused, or temporarily unavailable.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path

import requests

try:
    ROOT = Path(__file__).resolve().parents[2]
except IndexError:
    ROOT = Path(__file__).resolve().parent
TIMEOUT = 30

try:
    from email_template import render_html, subject as html_subject
    from documents import materialize_daily_report, materialize_pending
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from email_template import render_html, subject as html_subject
    from documents import materialize_daily_report, materialize_pending


def load_env() -> dict:
    env: dict = {}
    f = ROOT / ".env"
    if f.exists():
        for k, v in re.findall(r"^([A-Za-z0-9_]+)\s*=\s*(.*)$", f.read_text(errors="replace"), re.M):
            env.setdefault(k, v.strip().strip('"').strip("'"))
    env.update({k: v for k, v in os.environ.items()
                if k.startswith(("SUPABASE_", "EVOLUTION_", "SENDGRID_", "WATCHLOG_", "REPORT_"))})
    return env


ENV = load_env()


def dsn() -> str:
    g = lambda k: ENV.get(k, "")
    return (f"postgresql://{g('SUPABASE_DB_USER')}:{g('SUPABASE_DB_PASSWORD')}"
            f"@{g('SUPABASE_DB_HOST')}:{g('SUPABASE_DB_PORT')}/{g('SUPABASE_DB_NAME')}")


DAY = "%A %-d %B" if os.name != "nt" else "%A %d %B"
FRIENDLY = {
    "motion": "motion", "person": "person", "vehicle": "vehicle",
    "intrusion": "intrusion", "line_crossing": "line crossing",
    "tamper": "tamper", "video_loss": "video loss",
    "disk_error": "disk error", "offline": "camera offline",
}
FAULTS = {"tamper", "video_loss", "disk_error", "offline"}


def plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one}" if n == 1 else f"{n} {many or one + 's'}"


def compose(report: dict) -> str:
    site = report.get("site") or "Site"
    total = int(report.get("total_events") or 0)
    when = report.get("date")
    try:
        pretty = datetime.strptime(str(when), "%Y-%m-%d").strftime(DAY).lstrip("0")
    except Exception:
        pretty = str(when)

    lines = [f"*WatchLog* | {site}", pretty, ""]
    if total == 0:
        lines.append("Nothing to report. No events.")
        return "\n".join(lines)

    after = int(report.get("after_hours_events") or 0)
    head = plural(total, "event")
    if after:
        head += f", {after} after hours"
    lines.append(head + ".")

    by_cam = report.get("by_camera") or []
    if by_cam:
        top = by_cam[0]
        lines.append(f"Busiest camera: {top.get('camera')} ({top.get('count')}).")
        if len(by_cam) > 1:
            rest = ", ".join(f"{c.get('camera')} {c.get('count')}" for c in by_cam[1:5])
            lines.append(f"Also: {rest}.")

    by_type = report.get("by_type") or {}
    incidents = {k: v for k, v in by_type.items() if k not in FAULTS}
    if incidents:
        parts = ", ".join(f"{FRIENDLY.get(k, k)} {v}"
                          for k, v in sorted(incidents.items(), key=lambda kv: -kv[1]))
        lines += ["", f"By type: {parts}."]

    faults = report.get("faults") or {}
    if faults:
        parts = ", ".join(f"{FRIENDLY.get(k, k)} {v}" for k, v in faults.items())
        lines += ["", f"Needs attention: {parts}."]

    first, last = report.get("first_event_at"), report.get("last_event_at")
    if first and last:
        tz = report.get("timezone") or "UTC"
        lines += ["", f"First {_hhmm(first, tz)}, last {_hhmm(last, tz)}."]

    a = report.get("analytics") or {}
    if int(a.get("measurements") or 0) > 0:
        lines += ["", "Site intelligence"]
        if int(a.get("visitor_in") or 0) or int(a.get("visitor_out") or 0):
            lines.append(f"Visitor flow: {int(a.get('visitor_in') or 0)} in, {int(a.get('visitor_out') or 0)} out.")
        if int(a.get("vehicles_in") or 0) or int(a.get("vehicles_out") or 0):
            lines.append(f"Vehicle flow: {int(a.get('vehicles_in') or 0)} in, {int(a.get('vehicles_out') or 0)} out.")
        if int(a.get("checkout_peak") or 0):
            lines.append(f"Checkout activity: peak {int(a.get('checkout_peak') or 0)} people in the configured zone.")
        if int(a.get("zone_entries") or 0):
            lines.append(f"Zone activity: {int(a.get('zone_entries') or 0)} configured zone entries.")
        if int(a.get("after_hours") or 0):
            lines.append(f"After-hours monitoring: {int(a.get('after_hours') or 0)} activities outside schedule.")
    return "\n".join(lines)


def _hhmm(ts: str, tz: str) -> str:
    try:
        from zoneinfo import ZoneInfo
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        return dt.astimezone(ZoneInfo(tz)).strftime("%H:%M")
    except Exception:
        return str(ts)[11:16]


class WhatsApp:
    name = "whatsapp"

    def __init__(self):
        self.url = (ENV.get("EVOLUTION_API_URL") or "").rstrip("/")
        self.key = ENV.get("EVOLUTION_API_KEY") or ""
        self.instance = ENV.get("WATCHLOG_WHATSAPP_INSTANCE") or ENV.get("EVOLUTION_INSTANCE_NAME") or ""

    @property
    def configured(self) -> bool:
        return bool(self.url and self.key and self.instance)

    def why_not(self) -> str:
        missing = [n for n, v in (("EVOLUTION_API_URL", self.url),
                                  ("EVOLUTION_API_KEY", self.key),
                                  ("instance name", self.instance)) if not v]
        return "not configured: " + ", ".join(missing)

    def check(self) -> tuple:
        try:
            r = requests.get(f"{self.url}/instance/fetchInstances", headers={"apikey": self.key}, timeout=TIMEOUT)
            data = r.json()
        except Exception as e:
            return False, f"{type(e).__name__}: {str(e)[:100]}"
        items = data if isinstance(data, list) else (data.get("instances") or [])
        for it in items:
            inst = it.get("instance", it) if isinstance(it, dict) else {}
            name = inst.get("instanceName") or inst.get("name") or it.get("name")
            state = inst.get("state") or inst.get("connectionStatus") or it.get("connectionStatus")
            if name == self.instance:
                return state == "open", f"instance '{name}' is '{state}'"
        return False, f"instance '{self.instance}' not found on this server"

    def send(self, destination: str, text: str, **_kw) -> tuple:
        number = re.sub(r"[^0-9]", "", destination)
        try:
            r = requests.post(
                f"{self.url}/message/sendText/{self.instance}",
                headers={"apikey": self.key, "Content-Type": "application/json"},
                data=json.dumps({"number": number, "text": text}), timeout=TIMEOUT)
        except Exception as e:
            return False, None, f"{type(e).__name__}: {str(e)[:160]}"
        if r.status_code not in (200, 201):
            return False, None, f"HTTP {r.status_code}: {r.text[:160]}"
        try:
            mid = (r.json().get("key") or {}).get("id")
        except Exception:
            mid = None
        return True, mid, None


class Email:
    name = "email"

    def __init__(self):
        self.key = ENV.get("SENDGRID_API_KEY") or ""
        self.sender = ENV.get("SENDGRID_FROM") or "reports@watchlog.example"

    @property
    def configured(self) -> bool:
        return bool(self.key)

    def why_not(self) -> str:
        return "not configured: SENDGRID_API_KEY is not set"

    def check(self) -> tuple:
        return self.configured, ("ready" if self.configured else self.why_not())

    def send(self, destination: str, text: str, **kw) -> tuple:
        subject = kw.get("subject") or text.splitlines()[0].replace("*", "")
        html = kw.get("html")
        content = [{"type": "text/plain", "value": text.replace("*", "")}]
        if html:
            content.append({"type": "text/html", "value": html})
        body = {"personalizations": [{"to": [{"email": destination}]}],
                "from": {"email": self.sender, "name": "WatchLog"},
                "subject": subject, "content": content}
        try:
            r = requests.post("https://api.sendgrid.com/v3/mail/send",
                              headers={"Authorization": f"Bearer {self.key}", "Content-Type": "application/json"},
                              data=json.dumps(body), timeout=TIMEOUT)
        except Exception as e:
            return False, None, f"{type(e).__name__}: {str(e)[:160]}"
        if r.status_code not in (200, 202):
            return False, None, f"HTTP {r.status_code}: {r.text[:160]}"
        return True, r.headers.get("X-Message-Id"), None


def run(send: bool, only_site: str | None, on: str | None) -> int:
    try:
        import psycopg
    except ImportError:
        print("FATAL: pip install psycopg[binary]")
        return 2

    channels = {c.name: c for c in (WhatsApp(), Email())}
    for c in channels.values():
        ok, why = c.check() if c.configured else (False, c.why_not())
        print(f"  {c.name:9} {'ready' if ok else 'UNAVAILABLE'} - {why}")
    print()

    sent = skipped = failed = archived = 0
    with psycopg.connect(dsn(), connect_timeout=30, sslmode="require") as conn:
        sites = conn.execute(
            "select id, tenant_id, name, timezone from sites" + (" where id = %s" if only_site else "") + " order by name",
            (only_site,) if only_site else ()).fetchall()

        for site_id, tenant_id, name, tz in sites:
            day = on or conn.execute("select ((now() at time zone %s)::date - 1)::text", (tz,)).fetchone()[0]
            report = conn.execute("select wl_daily_report(%s, %s::date)", (site_id, day)).fetchone()[0]
            text = compose(report)
            portal_url = ENV.get("WATCHLOG_PORTAL_URL") or ""
            html = render_html(report, portal_url or "#")
            subj = html_subject(report)
            total = int(report.get("total_events") or 0)

            try:
                materialize_daily_report(conn, tenant_id, site_id, day, tz, report)
                conn.commit(); archived += 1
            except Exception as e:
                conn.rollback()
                print(f"    document archive FAILED - {type(e).__name__}: {str(e)[:240]}")
                failed += 1
                continue

            people = conn.execute(
                """select id, channel, whatsapp_destination, email_destination, destination, name
                     from report_recipients
                    where tenant_id = %s and enabled
                      and (site_id is null or site_id = %s)""",
                (tenant_id, site_id)).fetchall()

            enabled = conn.execute("select wl_reporting_enabled(%s)", (tenant_id,)).fetchone()[0]
            print(f"  === {name} - {day} - {total} events, {len(people)} recipient(s)"
                  + ("" if enabled else " [REPORTING DISABLED - trial/subscription]") + " ===")
            print("  " + text.replace("\n", "\n  ")); print()

            if not enabled:
                skipped += len(people); print("    reporting disabled; document remains archived\n"); continue
            if not people:
                print("    no recipients configured; document remains archived\n"); continue

            for _rid, channel, wa_dest, email_dest, legacy_dest, who in people:
                wanted = ("whatsapp", "email") if channel == "both" else (channel,)
                for ch_name in wanted:
                    ch = channels[ch_name]
                    dest = wa_dest if ch_name == "whatsapp" else email_dest
                    if not dest:
                        # Migration backfill safety for pre-0030 single-channel rows.
                        dest = legacy_dest
                    label = f"{ch_name} -> {dest}" + (f" ({who})" if who else "")
                    already = conn.execute(
                        """select 1 from report_deliveries where site_id=%s and report_date=%s::date
                           and channel=%s and destination=%s and status='sent'""",
                        (site_id, day, ch_name, dest)).fetchone()
                    if already:
                        print(f"    {label}: already sent, skipping"); skipped += 1; continue
                    if not send:
                        print(f"    {label}: DRY RUN, not sent"); skipped += 1; continue
                    if not ch.configured:
                        conn.execute("""insert into report_deliveries
                          (tenant_id,site_id,report_date,channel,destination,status,error,events)
                          values(%s,%s,%s::date,%s,%s,'skipped',%s,%s)""",
                          (tenant_id, site_id, day, ch_name, dest, ch.why_not(), total))
                        conn.commit(); print(f"    {label}: SKIPPED - {ch.why_not()}"); skipped += 1; continue
                    ok, provider_id, err = ch.send(dest, text, html=html, subject=subj)
                    conn.execute("""insert into report_deliveries
                      (tenant_id,site_id,report_date,channel,destination,status,provider_id,error,events)
                      values(%s,%s,%s::date,%s,%s,%s,%s,%s,%s) on conflict do nothing""",
                      (tenant_id, site_id, day, ch_name, dest, "sent" if ok else "failed", provider_id, err, total))
                    conn.commit()
                    if ok:
                        print(f"    {label}: sent ({provider_id})"); sent += 1
                    else:
                        print(f"    {label}: FAILED - {err}"); failed += 1
            print()

        try:
            pending = materialize_pending(conn)
            retention = conn.execute("select wl_prune_snapshots_by_plan()").fetchone()[0]
            conn.commit()
            print(f"  document materializer: {pending} pending commercial document(s) created")
            print(f"  retention: {retention}")
        except Exception as e:
            conn.rollback(); print(f"  post-run maintenance FAILED - {type(e).__name__}: {str(e)[:240]}"); failed += 1

    print(f"  {archived} report document(s) archived, {sent} sent, {skipped} skipped, {failed} failed")
    if not send:
        print("  (dry run - channel delivery disabled; report documents were still generated and stored.)")
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--send", action="store_true", help="deliver configured channels after archiving")
    ap.add_argument("--site", help="one site uuid instead of all")
    ap.add_argument("--date", help="YYYY-MM-DD, default is yesterday per site")
    a = ap.parse_args()
    return run(a.send, a.site, a.date)


if __name__ == "__main__":
    sys.exit(main())
