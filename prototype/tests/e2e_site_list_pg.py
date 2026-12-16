#!/usr/bin/env python3
"""The site list counts monitored cameras and only checks whether the site has sent anything (0208): real Postgres.

Self-contained and rolled back.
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

            body = one("select prosrc from pg_proc where oid='public.wl_sites()'::regprocedure")[0]
            step(len(re.findall(r"\bfrom\s+(?:public\.)?events\b", body, re.I)) == 1 and
                 "max(e.device_ts)" in body, "site discovery uses a single indexed latest-event lookup")
            step(one("select attnotnull from pg_attribute where attrelid='public.events'::regclass and attname='device_ts'")[0],
                 "every event has a timestamp")
            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'list@watchlog.test') returning id")[0]
            boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "List Co", "List Site")[0]
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                         values (%s,%s,'1','Reception','entrance',true) returning id""", ten, site)[0]
            cur.execute("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                           values (%s,%s,'5','Channel 5','custom',false)""", (ten, site))
            other = one("insert into auth.users(id,email) values (gen_random_uuid(),'isolated@watchlog.test') returning id")[0]
            as_auth(other, "select wl_bootstrap_tenant(%s,%s)", "Other Co", "Other Site")
            row = [x for x in as_auth(uid, "select wl_sites()")[0] if x["id"] == str(site)][0]
            step(row["cameras"] == 2 and row["monitored_cameras"] == 1 and row["events"] == 0,
                 "monitored cameras leave out switched-off inputs; no events yet", json.dumps(row)[:200])
            for _ in range(3):
                cur.execute("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                               values (%s,%s,%s,'motion',now(),now(),now(),gen_random_uuid()::text,'{}'::jsonb)""", (ten, site, cam))
            row = [x for x in as_auth(uid, "select wl_sites()")[0] if x["id"] == str(site)][0]
            isolated = as_auth(other, "select wl_sites()")[0]
            step(len(isolated) == 1 and isolated[0]["id"] != str(site) and isolated[0]["events"] == 0
                 and isolated[0]["last_event"] is None, "other tenant sees only its own empty site")
            step(row["last_event"] is not None, "reported event has a timestamp")
            step(row["events"] == 1, "events says whether the site has sent anything (1), not how much", json.dumps(row)[:200])
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
