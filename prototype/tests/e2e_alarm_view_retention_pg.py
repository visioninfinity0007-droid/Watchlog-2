#!/usr/bin/env python3
"""Alarm views are kept at least 30 days; five-minute checks keep the plan's period (0210): real Postgres.

Self-contained and rolled back. On a 7-day trial plan: a 10-day-old five-minute check is deleted, a
10-day-old alarm view is kept, a 31-day-old alarm view is deleted, a 3-day-old check is kept.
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

            def as_auth(uid, sql, *params):
                cur.execute("savepoint s")
                cur.execute("select set_config('request.jwt.claims', %s, true)",
                            (json.dumps({"sub": str(uid), "role": "authenticated"}),))
                cur.execute("set local role authenticated")
                row = cur.execute(sql, params or None).fetchone()
                cur.execute("reset role")
                cur.execute("release savepoint s")
                return row

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'keep@watchlog.test') returning id")[0]
            boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "Keep Co", "Keep Site")[0]
            ten = boot["tenant_id"]
            cur.execute("update tenants set plan='trial' where id=%s", (ten,))
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                         values (%s,%s,'1','Gate','entrance',true) returning id""", ten, site)[0]

            def view(days, source):
                ev = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                            values (%s,%s,%s,'person',now()-make_interval(days=>%s),now(),now(),gen_random_uuid()::text,%s::jsonb)
                            returning id""", ten, site, cam, days,
                     json.dumps({"source": "periodic_snapshot"} if source == "periodic" else {}))[0]
                return one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                              values (%s,%s,%s,%s,decode('ffd8ffd9','hex'),4,'image/jpeg',now()-make_interval(days=>%s),%s)
                              returning id""", ten, ev, site, cam, days, source)[0]

            old_check = view(10, "periodic")
            new_check = view(3, "periodic")
            old_alarm = view(10, "live_after_event")
            very_old_alarm = view(31, "event_time")   # the provenance trigger types views from the event
            report = one("select wl_enforce_retention()")[0]
            left = {r[0] for r in cur.execute("select id from snapshots where tenant_id=%s", (ten,)).fetchall()}
            step(old_check not in left and new_check in left, "five-minute checks keep the plan's 7 days", str(left))
            step(old_alarm in left and very_old_alarm not in left, "alarm views are kept 30 days, then deleted", str(left))
            mine = [r for r in report["by_tenant"] if r["tenant"] == "Keep Co"]
            step(mine and mine[0]["keep_days"] == 7 and mine[0]["keep_alarm_days"] == 30 and mine[0]["deleted"] == 2,
                 "the report says what each kind keeps", json.dumps(mine))
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
