#!/usr/bin/env python3
"""Nothing reaches the owner as urgent before the review has looked at it (0202): real Postgres.

Self-contained and rolled back. Proves a new restricted-area incident is "being checked" (candidate) and not
in Attention; a high review opens it as critical; a normal review resolves a candidate; a candidate nobody
reviewed for 30 minutes is opened anyway; and the data step puts a fresh unreviewed open incident back to
being checked while leaving reviewed and older ones alone.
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
    data_sql = (ROOT / "supabase/migrations/0202_review_before_owner.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: incidents waiting for their first review go back to being checked."):]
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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'first@watchlog.test') returning id")[0]
            boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "First Co", "First Site")[0]
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            today = one("select extract(isodow from now() at time zone 'Asia/Karachi')::int")[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days,notification_prefs)
                           values (%s,%s,'office','08:00','19:00',%s,
                                   '{"detection_incidents":"on","priority_alerts":["restricted_area_activity","after_hours_presence"]}'::jsonb)
                           on conflict (site_id) do update set working_days=excluded.working_days, notification_prefs=excluded.notification_prefs""",
                        (site, ten, [1 if today != 1 else 2]))
            gate = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'3','Armory Gate','entrance',true) returning id""", ten, site)[0]
            recep = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                           values (%s,%s,'1','Reception','entrance',true) returning id""", ten, site)[0]

            def person(cam, mins=1):
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                              values (%s,%s,%s,'person',now()-make_interval(mins=>%s),now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""",
                           ten, site, cam, mins)[0]

            def inc(cam):
                return one("""select id, status, severity from operations_incidents where site_id=%s and camera_id=%s
                              and detail->>'source'='detection_rules' order by id desc limit 1""", site, cam)

            def feed():
                return [x for x in as_auth(uid, "select wl_notifications(%s)", site)[0] if x["kind"] == "incident"]

            one("select wl_raise_detection_incidents(%s)", site)
            g1 = person(gate)
            one("select wl_raise_detection_incidents(%s)", site)
            i_gate = inc(gate)
            step(i_gate and i_gate[1] == "candidate" and feed() == [],
                 "a new restricted-area incident is being checked and not in Attention", json.dumps([i_gate, len(feed())]))
            one("select wl_review_save_moment(%s,%s::bigint[],'real',1,'high','Person forcing the armory door','A person appeared to force the armory gate.','{}'::bigint[])", site, [g1])
            st = inc(gate)
            f = feed()
            step(st[1] == "open" and st[2] == "critical" and len(f) == 1, "a high review opens it as critical, into Attention", json.dumps([st, len(f)]))

            r1 = person(recep)
            one("select wl_raise_detection_incidents(%s)", site)
            one("select wl_review_save_moment(%s,%s::bigint[],'real',1,'low',null,null,'{}'::bigint[])", site, [r1])
            step(inc(recep)[1] == "resolved", "a normal review resolves a candidate")

            cur.execute("update operations_incidents set lifecycle_state='report_ready' where site_id=%s", (site,))
            person(recep)
            one("select wl_raise_detection_incidents(%s)", site)
            late = inc(recep)
            cur.execute("update operations_incidents set opened_at=now()-interval '31 minutes' where id=%s", (late[0],))
            one("select wl_raise_detection_incidents(%s)", site)
            step(one("select status from operations_incidents where id=%s", late[0])[0] == "open",
                 "a candidate nobody reviewed for 30 minutes is opened anyway")

            fresh = one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,dedupe_key,base_dedupe_key,
                                                           lifecycle_state,incident_started_at,detail)
                           values (%s,%s,%s,'after_hours_presence','attention','open',now()-interval '5 minutes','fr:1','fr','active',now(),
                                   jsonb_build_object('source','detection_rules','event_ids',jsonb_build_array(%s::bigint))) returning id""",
                        ten, site, recep, person(recep, 5))[0]
            cur.execute(data_sql)
            step(one("select status from operations_incidents where id=%s", fresh)[0] == "candidate"
                 and one("select status from operations_incidents where id=%s", late[0])[0] == "open"
                 and inc(gate)[1] == "open",
                 "the data step puts only fresh unreviewed incidents back to being checked")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
