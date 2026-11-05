#!/usr/bin/env python3
"""Attention lists only incidents that still need the owner (0198): real Postgres.

Self-contained and rolled back. Proves an open incident is listed, while resolved, dismissed and
acknowledged ones are not, and a reviewed medium moment is still listed with its own title.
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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'attention@watchlog.test') returning id")[0]
            claims = json.dumps({"sub": str(uid), "role": "authenticated"})
            cur.execute("savepoint b")
            cur.execute("select set_config('request.jwt.claims', %s, true)", (claims,))
            cur.execute("set local role authenticated")
            boot = one("select wl_bootstrap_tenant(%s,%s)", "Attention Co", "Attention Site")[0]
            cur.execute("reset role")
            cur.execute("release savepoint b")
            tenant = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                         values (%s,%s,'1','Reception',true) returning id""", tenant, site)[0]
            ids = {}
            for st in ("open", "resolved", "dismissed", "acknowledged"):
                ids[st] = one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,
                                                                  dedupe_key,base_dedupe_key,lifecycle_state,incident_started_at,detail)
                                 values (%s,%s,%s,'after_hours_presence','attention',%s,now()-interval '1 hour',%s,%s,'report_ready',
                                         now()-interval '1 hour','{"source":"detection_rules"}'::jsonb) returning id""",
                              tenant, site, cam, st, f"att:{st}", f"att-{st}")[0]
            mom = one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,
                                                         attention,title,note)
                         values (%s,%s,%s,now()-interval '1 hour',now()-interval '1 hour','{1}','real',1,'medium',
                                 'Person at reception after hours','One person walked through reception at night.') returning id""",
                      tenant, site, cam)[0]
            cur.execute("savepoint a")
            cur.execute("select set_config('request.jwt.claims', %s, true)", (claims,))
            cur.execute("set local role authenticated")
            feed = one("select wl_notifications(%s, 200)", site)[0]
            cur.execute("reset role")
            cur.execute("release savepoint a")
            inc = {x["id"] for x in feed if x["kind"] == "incident"}
            step(inc == {str(ids["open"])}, "only the open incident is listed", json.dumps(sorted(inc)))
            rev = [x for x in feed if x["kind"] == "review" and x["id"] == str(mom)]
            step(len(rev) == 1 and rev[0]["title"] == "Person at reception after hours",
                 "a reviewed medium moment is still listed with its own title")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
