#!/usr/bin/env python3
"""Old rule incidents leave the owner's lists; every kind has an owner title (0204): real Postgres."""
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
               password=ENV["SUPABASE_DB_PASSWORD"], dbname=ENV.get("SUPABASE_DB_NAME", "postgres"), connect_timeout=30, autocommit=False)
    sql = (ROOT / "supabase/migrations/0204_stale_rule_incidents.sql").read_text(encoding="utf-8")
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(q, *p):
                return cur.execute(q, p or None).fetchone()
            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'stale@watchlog.test') returning id")[0]
            cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(uid), "role": "authenticated"}),))
            cur.execute("set local role authenticated")
            ten = one("select wl_bootstrap_tenant(%s,%s)", "Stale Co", "Stale Site")[0]["tenant_id"]
            cur.execute("reset role")
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]

            def inc(kind, age):
                return one("""insert into operations_incidents (tenant_id,site_id,incident_type,severity,status,occurred_at,dedupe_key,base_dedupe_key,
                                                                lifecycle_state,incident_started_at,detail)
                              values (%s,%s,%s,'attention','open',now()-make_interval(days=>%s),gen_random_uuid()::text,gen_random_uuid()::text,
                                      'report_ready',now()-make_interval(days=>%s),'{}'::jsonb) returning id""", ten, site, kind, age, age)[0]
            old, new = inc("zone_entry", 20), inc("schedule_activity", 1)
            cur.execute(sql)
            step(one("select status, detail->>'closed_automatically' from operations_incidents where id=%s", old) == ("resolved", "too_old_to_act_on"),
                 "an incident older than 7 days is closed automatically, with the reason kept")
            step(one("select status from operations_incidents where id=%s", new)[0] == "open", "a recent one is untouched")
            step(one("select wl_incident_title('zone_entry'), wl_incident_title('schedule_activity')") ==
                 ("Someone entered a watched area", "Activity outside the set times"), "rule kinds have owner titles")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
