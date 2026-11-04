#!/usr/bin/env python3
"""Owner day reads do not re-derive finished days (0189): real Postgres.

Self-contained and rolled back. Proves:
- a past day that was never derived is derived on first read;
- once derived, a past day is read as stored: a later event does not change it on the next read;
- yesterday and today are derived on every read;
- another account cannot read the site.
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
                cur.execute("savepoint auth_sp")
                cur.execute("select set_config('request.jwt.claims', %s, true)",
                            (json.dumps({"sub": str(uid), "role": "authenticated"}),))
                cur.execute("set local role authenticated")
                try:
                    row = cur.execute(sql, params or None).fetchone()
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint auth_sp")
                    return None, str(exc).splitlines()[0]
                cur.execute("reset role")
                cur.execute("release savepoint auth_sp")
                return row, ""

            def new_tenant(email, name):
                uid = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id", email)[0]
                boot, msg = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", name + " Co", name)
                assert boot, msg
                t = boot[0]["tenant_id"]
                return uid, t, one("select id from sites where tenant_id=%s order by created_at limit 1", t)[0]

            owner, tenant, site = new_tenant("rederive@watchlog.test", "Rederive Site")
            other, _, _ = new_tenant("rederive-other@watchlog.test", "Other Site")
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                         values (%s,%s,'1','Reception',true) returning id""", tenant, site)[0]
            today = one("select (now() at time zone 'Asia/Karachi')::date")[0]
            n = [0]

            def ev(day_offset):
                n[0] += 1
                one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                       values (%s,%s,%s,'person',((%s::date - %s)::text || ' 11:00')::timestamp at time zone 'Asia/Karachi'
                                + make_interval(secs=>%s), now(), now(), %s) returning id""",
                    tenant, site, cam, today, day_offset, n[0], f"rd-{n[0]}")

            def acts(day_offset):
                return one("""select count(*) from activities where site_id=%s
                               and occurred_at >= ((%s::date - %s)::text || ' 00:00')::timestamp at time zone 'Asia/Karachi'
                               and occurred_at <  ((%s::date - %s + 1)::text || ' 00:00')::timestamp at time zone 'Asia/Karachi'""",
                           site, today, day_offset, today, day_offset)[0]

            def read(day_offset):
                return as_auth(owner, "select wl_my_daily_intelligence(%s, %s::date - %s)", site, today, day_offset)

            ev(3)
            r, msg = read(3)
            step(r is not None and acts(3) == 1, "a past day never derived is derived on first read", msg)
            dbg = one("""select %s::date - 3, (select timezone from sites where id=%s),
                                (select array_agg(occurred_at::text) from activities where site_id=%s),
                                (select array_agg(device_ts::text) from events where site_id=%s)""", today, site, site, site)
            print("  debug", dbg)
            print("  debug2", one("""select v_today, p_date, p_date >= v_today - 1,
                       exists (select 1 from activities a where a.site_id=%s and a.occurred_at >= v_start
                               and a.occurred_at < v_start + interval '1 day'), v_start
                  from (select (now() at time zone 'Asia/Karachi')::date v_today, %s::date - 3 p_date) x,
                       lateral (select ((x.p_date)::text || ' 00:00:00')::timestamp at time zone 'Asia/Karachi' v_start) y""",
                  site, today))
            print("  debug3", one("select prosrc ~ 'v_derive' from pg_proc where proname='wl_my_daily_intelligence'"))
            ev(3)
            read(3)
            step(acts(3) == 1, "a derived past day is read as stored, not re-derived", str(acts(3)))
            ev(1)
            read(1)
            ev(1)
            read(1)
            step(acts(1) == 2, "yesterday is derived on every read", str(acts(1)))
            ev(0)
            read(0)
            step(acts(0) == 1, "today is derived on every read", str(acts(0)))
            _, denied = as_auth(other, "select wl_my_daily_intelligence(%s, current_date)", site)
            step("not authorized" in denied, "another account cannot read the site", denied)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
