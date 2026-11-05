#!/usr/bin/env python3
"""Stop the alert flood (0197): real Postgres.

Self-contained and rolled back. Proves:
- the operations finaliser no longer ends detection incidents after a minute; it still ends its own;
- detections minutes apart group into one incident;
- the review settles it: normal (none/low) -> resolved, a later medium/high -> open again (high critical),
  all false alarm -> dismissed; an owner-acknowledged incident is never changed;
- restricted-area policies are switched off on sites with detection incidents on (not elsewhere), and their
  open intel incidents are resolved;
- the data step settles the open backlog by the same rules.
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
    data_sql = (ROOT / "supabase/migrations/0197_review_settles_incidents.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: superseded restricted-area policies off"):]

    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(sql, *params):
                return cur.execute(sql, params or None).fetchone()

            def new_tenant(email, name):
                uid = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id", email)[0]
                cur.execute("savepoint b")
                cur.execute("select set_config('request.jwt.claims', %s, true)",
                            (json.dumps({"sub": str(uid), "role": "authenticated"}),))
                cur.execute("set local role authenticated")
                boot = one("select wl_bootstrap_tenant(%s,%s)", name + " Co", name)[0]
                cur.execute("reset role")
                cur.execute("release savepoint b")
                t = boot["tenant_id"]
                return t, one("select id from sites where tenant_id=%s order by created_at limit 1", t)[0]

            tenant, site = new_tenant("flood@watchlog.test", "Flood Site")
            tenant2, site2 = new_tenant("flood2@watchlog.test", "Quiet Site")
            # Hours on a day that is never today, so every detection now is after hours.
            today = one("select extract(isodow from now() at time zone 'Asia/Karachi')::int")[0]
            other_day = 1 if today != 1 else 2
            for s, t, on in ((site, tenant, "on"), (site2, tenant2, "off")):
                cur.execute("update sites set timezone='Asia/Karachi', operations_runtime_enabled=true where id=%s", (s,))
                cur.execute("""insert into site_business_context (site_id, tenant_id, site_type, open_time, close_time, working_days,
                                                                  notification_prefs)
                               values (%s,%s,'office','08:00','19:00',%s,
                                       jsonb_build_object('detection_incidents',%s::text,'priority_alerts',
                                                          '["restricted_area_activity","after_hours_presence"]'::jsonb))
                               on conflict (site_id) do update set open_time='08:00', close_time='19:00',
                                 working_days=excluded.working_days, notification_prefs=excluded.notification_prefs""",
                            (s, t, [other_day], on))
            gate = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'3','Armory Gate','entrance',true) returning id""", tenant, site)[0]
            recep = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                           values (%s,%s,'1','Reception','entrance',true) returning id""", tenant, site)[0]
            one("""insert into agents (tenant_id,site_id,agent_key_hash,hostname,last_seen_at,capabilities)
                   values (%s,%s,'h-flood','PC',now(),'["operations_runtime"]'::jsonb) returning id""", tenant, site)
            n = [0]

            def person(cam, minutes_ago):
                n[0] += 1
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                              values (%s,%s,%s,'person',now()-make_interval(mins=>%s),now(),now(),%s,'{}'::jsonb) returning id""",
                           tenant, site, cam, minutes_ago, f"fl-{n[0]}")[0]

            def raise_():
                return one("select wl_raise_detection_incidents(%s)", site)[0]

            def incidents(cam=None):
                return cur.execute("""select id, incident_type, severity, status, lifecycle_state, detail
                                        from operations_incidents where site_id=%s and detail->>'source'='detection_rules'
                                         and (%s::uuid is null or camera_id=%s::uuid) order by id""", (site, cam, cam)).fetchall()

            raise_()                                  # cursor starts now
            e1 = person(recep, 6)
            raise_()
            cur.execute("select wl_finalize_stale_operations_incidents(%s)", (site,))
            rows = incidents(recep)
            step(len(rows) == 1 and rows[0][4] == "active",
                 "the operations finaliser leaves a detection incident open", json.dumps([r[4] for r in rows]))
            own = one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,
                                                         dedupe_key,base_dedupe_key,lifecycle_state,incident_started_at,last_activity_at,detail)
                         values (%s,%s,%s,'rule_x','attention','open',now()-interval '5 minutes','own:1','own','active',
                                 now()-interval '5 minutes',now()-interval '5 minutes','{}'::jsonb) returning id""",
                      tenant, site, recep)[0]
            cur.execute("select wl_finalize_stale_operations_incidents(%s)", (site,))
            step(one("select lifecycle_state from operations_incidents where id=%s", own)[0] != "active",
                 "it still ends its own rule incidents after a quiet minute")

            e2 = person(recep, 2)
            raise_()
            rows = incidents(recep)
            ev = rows[0][5].get("event_ids") if rows else []
            step(len(rows) == 1 and sorted(ev) == sorted([e1, e2]),
                 "detections minutes apart group into one incident", json.dumps(ev))
            inc = rows[0][0]

            def review(ids, verdict, attention, title=None, note=None):
                return one("select wl_review_save_moment(%s,%s::bigint[],%s,1,%s,%s,%s,'{}'::bigint[])",
                           site, ids, verdict, attention, title, note)[0]

            out = review([e1, e2], "real", "low")
            st = one("select status, detail ? 'reviewed_normal' from operations_incidents where id=%s", inc)
            step(st == ("resolved", True) and out.get("incidents_resolved") == 1,
                 "a normal review resolves it (checked: normal activity)", json.dumps([st, out]))

            e3 = person(recep, 1)
            raise_()
            step(sorted(one("select detail->'event_ids' from operations_incidents where id=%s", inc)[0]) == sorted([e1, e2, e3]),
                 "a new detection joins the same incident")
            review([e3], "real", "medium", "Person at reception after hours", "One person walked through reception at night.")
            st = one("select status, severity, detail ? 'reviewed_normal' from operations_incidents where id=%s", inc)
            step(st == ("open", "attention", False), "a medium review reopens it", json.dumps(st))
            ev_reopen = one("select count(*) from operations_incident_lifecycle_events where incident_id=%s and event_type='touched' and detail->>'action'='reopened'", inc)[0]
            step(ev_reopen == 1, "the reopening is in the incident history")

            g1 = person(gate, 3)
            raise_()
            gi = incidents(gate)
            step(len(gi) == 1 and gi[0][1] == "restricted_area_activity" and gi[0][2] == "critical",
                 "a person at the armory gate after hours is a critical restricted-area incident")
            review([g1], "real", "high", "Person forcing the armory door", "A person appeared to force the armory gate at night.")
            step(one("select status, severity from operations_incidents where id=%s", gi[0][0])[0:2] == ("open", "critical"),
                 "a high review keeps it open and critical")

            r1 = person(gate, 0)
            cur.execute("update operations_incidents set lifecycle_state='report_ready', status='acknowledged' where id=%s", (gi[0][0],))
            raise_()
            gi2 = [r for r in incidents(gate) if r[0] != gi[0][0]]
            review([r1], "false_alarm", "none")
            step(gi2 and one("select status from operations_incidents where id=%s", gi2[0][0])[0] == "dismissed",
                 "a false alarm dismisses the incident it opened")
            step(one("select status from operations_incidents where id=%s", gi[0][0])[0] == "acknowledged",
                 "an incident the owner acknowledged is never changed")

            # Data step: policies and backlog.
            pol = one("""insert into incident_policies (tenant_id,site_id,name,match_purpose_ilike,promote_to,severity,enabled)
                         values (%s,%s,'Armory area person activity','%%armory%%','restricted_area_activity','critical',true) returning id""",
                      tenant, site)[0]
            pol2 = one("""insert into incident_policies (tenant_id,site_id,name,match_purpose_ilike,promote_to,severity,enabled)
                          values (%s,%s,'Vault','%%vault%%','restricted_area_activity','critical',true) returning id""",
                       tenant2, site2)[0]
            old = one("""insert into intel_incidents (tenant_id,site_id,camera_id,incident_type,severity,occurred_at,source_kind,source_id,policy_id,status,detail_json)
                         values (%s,%s,%s,'restricted_area_activity','critical',now(),'episode',gen_random_uuid(),%s,'open','{}'::jsonb) returning id""",
                      tenant, site, gate, pol)[0]
            b1 = person(recep, 30)
            back = one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,dedupe_key,
                                                          base_dedupe_key,lifecycle_state,incident_started_at,last_activity_at,detail)
                          values (%s,%s,%s,'after_hours_presence','attention','open',now()-interval '30 minutes','bk:1','bk','report_ready',
                                  now()-interval '30 minutes',now()-interval '30 minutes',
                                  jsonb_build_object('source','detection_rules','event_ids',jsonb_build_array(%s::bigint))) returning id""",
                       tenant, site, recep, b1)[0]
            cur.execute("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,attention)
                           values (%s,%s,%s,now()-interval '30 minutes',now()-interval '30 minutes',%s,'real',1,'low')""",
                        (tenant, site, recep, [b1]))
            cur.execute(data_sql)
            step(one("select enabled from incident_policies where id=%s", pol)[0] is False
                 and one("select enabled from incident_policies where id=%s", pol2)[0] is True,
                 "restricted-area policies switch off only where detection incidents are on")
            step(one("select status from intel_incidents where id=%s", old)[0] == "resolved",
                 "their open intel incidents are resolved")
            step(one("select status from operations_incidents where id=%s", back)[0] == "resolved"
                 and one("select status from operations_incidents where id=%s", inc)[0] == "open",
                 "the backlog is settled: normal resolved, medium stays open")
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
