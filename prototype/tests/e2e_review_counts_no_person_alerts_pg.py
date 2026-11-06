#!/usr/bin/env python3
"""A site whose recorder sends no person alerts gets its people figures from the hourly review (0206): real Postgres.

Self-contained and rolled back. Proves the day facts of such a site come from the hourly review's room counts
(times seen in and after working hours, first/last hour, peak), the report's "times people were seen" follows
them, and a day with no reviewed hour is not counted as observed by the period.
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
for k in ("SUPABASE_DB_HOST", "SUPABASE_DB_PORT", "SUPABASE_DB_USER",
          "SUPABASE_DB_PASSWORD", "SUPABASE_DB_NAME"):
    if os.environ.get(k):
        ENV[k] = os.environ[k]

import psycopg  # noqa: E402

STEPS: list[bool] = []


def step(ok: bool, name: str, detail: str = "") -> None:
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def run() -> int:
    dsn = dict(host=ENV["SUPABASE_DB_HOST"], port=int(ENV.get("SUPABASE_DB_PORT", 5432)),
               user=ENV["SUPABASE_DB_USER"], password=ENV["SUPABASE_DB_PASSWORD"],
               dbname=ENV.get("SUPABASE_DB_NAME", "postgres"), connect_timeout=30, autocommit=False)
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(sql, *params):
                return cur.execute(sql, params or None).fetchone()

            def claims(uid):
                cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(uid), "role": "authenticated"}),))

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'nopeople@watchlog.test') returning id")[0]
            claims(uid)
            cur.execute("set local role authenticated")
            boot = one("select wl_bootstrap_tenant(%s,%s)", "No Alerts Co", "No Alerts Site")[0]
            cur.execute("reset role")
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            day = one("select (now() at time zone 'Asia/Karachi')::date - 1")[0]
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days)
                           values (%s,%s,'office','08:00','19:00','{1,2,3,4,5,6,7}')
                           on conflict (site_id) do update set open_time='08:00', close_time='19:00', working_days='{1,2,3,4,5,6,7}'""", (site, ten))
            for ch in ("1", "2"):
                cur.execute("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                               values (%s,%s,%s,'Camera 01','custom',true)""", (ten, site, ch))
            cur.execute("""insert into events (tenant_id,site_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                           values (%s,%s,'motion',now(),now(),now(),gen_random_uuid()::text,'{}'::jsonb)""", (ten, site))

            def review(local_hour, ch1, ch2):
                hs = one("select (%s::date + make_interval(hours=>%s))::timestamp at time zone 'Asia/Karachi'", day, local_hour)[0]
                occ = [{"camera": "Camera 01 (ch 1)", "people_avg": ch1, "people_max": ch1},
                       {"camera": "Camera 01 (ch 2)", "people_avg": ch2, "people_max": ch2}]
                cur.execute("""insert into chatgpt_hourly_reviews (tenant_id,site_id,hour_start,summary,review,stills_reviewed)
                               values (%s,%s,%s,'Reviewed.',%s::jsonb,'{}')""", (ten, site, hs, json.dumps({"occupancy": occ})))

            review(7, 0, 0)     # before opening: nobody
            review(9, 2, 1)     # working hours
            review(15, 3, 2)    # peak
            review(20, 1, 0)    # after closing: one person
            f = one("select wl_site_working_day_facts(%s,%s)", site, day)[0]
            step(f.get("basis") == "hourly_review" and f["in_hours_detections"] == 8 and f["after_hours_detections"] == 1,
                 "times seen in and after working hours come from the review's room counts", json.dumps(f)[:300])
            step(f["first_in_hours"] == "09:00" and f["last_in_hours"] == "15:59" and f["peak_in_hours"] == {"hour": 15, "count": 5}
                 and f["reviewed_hours"] == 4,
                 "first and last hour with people and the peak hour come from the review", json.dumps([f["first_in_hours"], f["last_in_hours"], f["peak_in_hours"]]))
            claims(uid)
            d = one("select wl_daily_intelligence(%s,%s,false)", site, day)[0]
            step(d["office"]["coverage"]["person_events"] == 8 and d["after_hours"]["count"] == 1,
                 "the report's times seen follow the day facts", json.dumps([d["office"]["coverage"].get("person_events"), d["after_hours"]]))
            empty = one("select wl_site_working_day_facts(%s,%s::date - 3)", site, day)[0]
            step(empty.get("basis") == "hourly_review" and empty["reviewed_hours"] == 0 and empty["first_in_hours"] is None,
                 "a day without a reviewed hour has no figures and no invented opening time", json.dumps(empty)[:200])
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
