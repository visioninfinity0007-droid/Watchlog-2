#!/usr/bin/env python3
"""Insights and Reports periods load in time (0201): real Postgres.

Self-contained and rolled back. Proves wl_office_period accepts a 1-day period, keeps completed days in
the cache, reads a kept day instead of rebuilding it, rebuilds the latest day after 30 minutes, and that
the cache is not readable by owners directly.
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
                try:
                    row = cur.execute(sql, params or None).fetchone()
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint s")
                    return None, str(exc).splitlines()[0]
                cur.execute("reset role")
                cur.execute("release savepoint s")
                return row, ""

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'period@watchlog.test') returning id")[0]
            boot, _ = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "Period Co", "Period Site")
            ten = boot[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days)
                           values (%s,%s,'office','08:00','19:00','{1,2,3,4,5,6,7}')
                           on conflict (site_id) do update set site_type='office', working_days='{1,2,3,4,5,6,7}'""", (site, ten))

            r, msg = as_auth(uid, "select wl_office_period(%s,1,true)", site)
            step(r is not None, "a 1-day period is accepted", msg)
            r, msg = as_auth(uid, "select wl_office_period(%s,7,true)", site)
            step(r is not None, "a 7-day period loads", msg)
            kept = one("select count(*) from daily_intelligence_cache where site_id=%s", site)[0]
            step(kept >= 7, "completed days are kept", str(kept))

            old = one("""select business_date from daily_intelligence_cache where site_id=%s
                          and business_date <= (now() at time zone 'Asia/Karachi')::date - 2 order by business_date limit 1""", site)[0]
            cur.execute("""update daily_intelligence_cache set payload = payload || '{"marker":"kept"}'::jsonb,
                           computed_at = now() - interval '3 days' where site_id=%s and business_date=%s""", (site, old))
            r, _ = as_auth(uid, "select wl_daily_intelligence_cached(%s,%s)", site, old)
            step(r is None, "owners cannot call the cache reader directly")
            v = one("select wl_daily_intelligence_cached(%s,%s)", site, old)[0]
            step(v and v.get("marker") == "kept", "a kept day is read, not rebuilt")

            latest = one("select (now() at time zone 'Asia/Karachi')::date - 1")[0]
            cur.execute("""update daily_intelligence_cache set payload = payload || '{"marker":"stale"}'::jsonb,
                           computed_at = now() - interval '2 hours' where site_id=%s and business_date=%s""", (site, latest))
            cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(uid), "role": "authenticated"}),))
            v = one("select wl_daily_intelligence_cached(%s,%s)", site, latest)[0]
            step(not (v or {}).get("marker"), "the latest day is rebuilt after 30 minutes")
            n, _ = as_auth(uid, "select count(*) from daily_intelligence_cache")
            step(n is None, "the cache table is not readable by owners")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
