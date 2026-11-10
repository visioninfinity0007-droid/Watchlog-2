#!/usr/bin/env python3
"""Reporting truth (0220) — real Postgres, rolled back.

Proves: time the site's recorder was unreachable (PC online) counts as unverified in daily coverage; a
resolved recorder fault only covers its own window; and the review connector's site list names the
completed hours that have camera views but no saved review (missing_hours), oldest first.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENV = {}
env_path = ROOT.parent / ".env"
for line in env_path.read_text(errors="ignore").splitlines() if env_path.exists() else []:
    m = re.match(r"^([A-Za-z0-9_]+)=(.*)$", line)
    if m:
        ENV.setdefault(m.group(1), m.group(2).strip().strip('"').strip("'"))
for k in ("SUPABASE_DB_HOST", "SUPABASE_DB_PORT", "SUPABASE_DB_USER", "SUPABASE_DB_PASSWORD", "SUPABASE_DB_NAME"):
    if os.environ.get(k):
        ENV[k] = os.environ[k]

import psycopg  # noqa: E402

STEPS: list[bool] = []


def step(ok, name, detail=""):
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def run() -> int:
    dsn = dict(host=ENV["SUPABASE_DB_HOST"], port=int(ENV.get("SUPABASE_DB_PORT", 5432)), user=ENV["SUPABASE_DB_USER"],
               password=ENV["SUPABASE_DB_PASSWORD"], dbname=ENV.get("SUPABASE_DB_NAME", "postgres"),
               connect_timeout=30, autocommit=False)
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(sql, *p):
                return cur.execute(sql, p or None).fetchone()

            ten = one("insert into tenants (name) values ('truth co') returning id")[0]
            site = one("insert into sites (tenant_id,name,timezone) values (%s,'truth site','Asia/Karachi') returning id", ten)[0]
            agent = one("""insert into agents (tenant_id, site_id, agent_key_hash, enrolled_at, last_seen_at)
                           values (%s,%s,md5(random()::text), now() - interval '10 days', now()) returning id""", ten, site)[0]
            base = one("select date_trunc('hour', now()) - interval '30 hours'")[0]

            def cov(hours_from, hours_to):
                return float(one("select (wl_site_coverage_report(%s, %s::timestamptz + make_interval(hours => %s), %s::timestamptz + make_interval(hours => %s))->>'coverage_ratio')::numeric",
                                 site, base, hours_from, base, hours_to)[0])

            step(cov(0, 10) == 1.0, "no outage: fully covered")
            cur.execute("""insert into operational_faults (tenant_id, site_id, agent_id, fault_domain, fault_type, severity, state, opened_at, resolved_at, dedupe_key)
                           values (%s,%s,%s,'nvr_connectivity','nvr_unreachable','critical','resolved',
                                   %s::timestamptz + interval '2 hours', %s::timestamptz + interval '6 hours', 'truth-nvr-1')""",
                        (ten, site, agent, base, base))
            c = cov(0, 10)
            step(abs(c - 0.6) < 0.001, "4 of 10 hours with the recorder unreachable -> 60% covered", str(c))
            gaps = one("select wl_site_coverage_report(%s, %s::timestamptz, %s::timestamptz + interval '10 hours')->'gaps'", site, base, base)[0]
            step(any(g["cause"] == "recorder_unreachable" for g in gaps), "the gap says why: recorder_unreachable", json.dumps(gaps)[:160])
            step(cov(6, 10) == 1.0, "after the fault was resolved, coverage is full again")
            cur.execute("""insert into operational_faults (tenant_id, site_id, agent_id, fault_domain, fault_type, severity, state, opened_at, dedupe_key)
                           values (%s,%s,%s,'nvr_connectivity','nvr_unreachable','critical','open', %s::timestamptz + interval '8 hours', 'truth-nvr-2')""",
                        (ten, site, agent, base))
            c2 = cov(6, 10)
            step(abs(c2 - 0.5) < 0.001, "an open fault counts until now", str(c2))

            # missing hours for the review routines
            cur.execute("insert into ai_site_egress_policy (tenant_id, site_id, external_egress_allowed) values (%s,%s,true) on conflict do nothing", (ten, site))
            cam = one("insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured) values (%s,%s,'1','Door','entrance',true) returning id", ten, site)[0]
            for h in (3, 4, 5):
                ev = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                            values (%s,%s,%s,'visual_sample',%s::timestamptz + make_interval(hours => %s, mins => 10),now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""",
                         ten, site, cam, base, h)[0]
                cur.execute("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at)
                               values (%s,%s,%s,%s,decode('ffd8ffd9','hex'),4,'image/jpeg',%s::timestamptz + make_interval(hours => %s, mins => 10))""",
                            (ten, ev, site, cam, base, h))
            cur.execute("""insert into chatgpt_hourly_reviews (tenant_id, site_id, hour_start, summary, review)
                           values (%s,%s,%s::timestamptz + interval '4 hours','checked','{}'::jsonb)""", (ten, site, base))
            sites = one("select wl_review_sites()")[0]
            mine = next((x for x in sites if x["site_id"] == str(site)), None)
            expect = [one("select to_char((%s::timestamptz + make_interval(hours => %s)) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')", base, h)[0] for h in (3, 5)]
            step(mine is not None and mine.get("missing_hours") == expect,
                 "missing_hours: hours with camera views but no review, oldest first", json.dumps(mine and mine.get("missing_hours")))
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
