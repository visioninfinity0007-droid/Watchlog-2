#!/usr/bin/env python3
"""Counts, severity and Attention follow the review; saved review text uses the owner's words (0205): real Postgres.

Self-contained and rolled back. Proves person alerts from a camera-hour the hourly review saw empty leave the
after-hours count (an unreviewed camera keeps its alerts); a medium review opens an incident as attention, not
critical; Attention shows the incident once with the review's title and note; "configured", "PKT" and
"view labelled" are rewritten on save; the data step lowers medium-reviewed critical incidents; the daily report
lists the reviewed incident and leaves out rule incidents the system closed as duplicates.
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
    data_sql = (ROOT / "supabase/migrations/0205_review_led_counts.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data."):]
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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'counts@watchlog.test') returning id")[0]
            boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "Counts Co", "Counts Site")[0]
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            today = one("select extract(isodow from now() at time zone 'Asia/Karachi')::int")[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            # Today is not a working day, so every alert today is after hours.
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days,notification_prefs)
                           values (%s,%s,'office','08:00','19:00',%s,
                                   '{"detection_incidents":"on","priority_alerts":["restricted_area_activity","after_hours_presence"]}'::jsonb)
                           on conflict (site_id) do update set working_days=excluded.working_days, notification_prefs=excluded.notification_prefs""",
                        (site, ten, [1 if today != 1 else 2]))
            gate = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'3','Armory Gate','entrance',true) returning id""", ten, site)[0]
            recep = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                           values (%s,%s,'1','Reception','entrance',true) returning id""", ten, site)[0]
            hs = one("select date_trunc('hour', now())")[0]
            local_today = one("select (now() at time zone 'Asia/Karachi')::date")[0]

            def person(cam, secs=10):
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                              values (%s,%s,%s,'person',%s::timestamptz+make_interval(secs=>%s),now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""",
                           ten, site, cam, hs, secs)[0]

            def after_hours():
                return int(one("select wl_site_working_day_facts(%s,%s)->>'after_hours_detections'", site, local_today)[0])

            one("select wl_raise_detection_incidents(%s)", site)   # a new site starts from now
            g1 = person(gate)
            person(recep)
            step(after_hours() == 2, "without a review every person alert counts", str(after_hours()))

            occ = [{"camera": "Armory Gate (ch 3)", "people_avg": 0, "people_max": 0}]
            cur.execute("""insert into chatgpt_hourly_reviews (tenant_id,site_id,hour_start,summary,review,stills_reviewed)
                           values (%s,%s,%s,%s,%s::jsonb,'{}')""",
                        (ten, site, hs, "After the configured 7:00 PM closing time at 19:12 PKT, the view labelled Reception was quiet.",
                         json.dumps({"occupancy": occ, "observations": [{"camera": "Reception (ch 1)", "note": "Seen at 19:12 PKT."}]})))
            step(after_hours() == 1, "alerts from a camera-hour the review saw empty leave the count; the other camera keeps its alert",
                 str(after_hours()))
            summ, rv = one("select summary, review from chatgpt_hourly_reviews where site_id=%s and hour_start=%s", site, hs)
            step(summ == "After the 7:00 PM closing time at 19:12, the view of Reception was quiet."
                 and rv["observations"][0]["note"] == "Seen at 19:12.",
                 "hourly text is put in the owner's words on save", json.dumps([summ, rv["observations"][0]["note"]]))

            one("select wl_raise_detection_incidents(%s)", site)
            gi = one("""select id, status, severity from operations_incidents where site_id=%s and camera_id=%s
                        and detail->>'source'='detection_rules' order by id desc limit 1""", site, gate)
            one("""select wl_review_save_moment(%s,%s::bigint[],'real',1,'medium','Person at gate after closing',
                     'At 7:31 PM one person was at Armory Gate after the configured 7:00 PM closing time.','{}'::bigint[])""", site, [g1])
            st = one("select status, severity from operations_incidents where id=%s", gi[0])
            step(st == ("open", "attention"), "a medium review opens the incident as attention, not critical", json.dumps(st))
            note = one("select note from event_review_moments where site_id=%s order by id desc limit 1", site)[0]
            step(note == "At 7:31 PM one person was at Armory Gate after the 7:00 PM closing time.", "a reviewed moment's note is cleaned on save", note)
            feed = as_auth(uid, "select wl_notifications(%s)", site)[0]
            inc = [x for x in feed if x["kind"] == "incident"]
            rev = [x for x in feed if x["kind"] == "review"]
            step(len(inc) == 1 and rev == [] and inc[0]["title"] == "Person at gate after closing" and inc[0]["body"] == note
                 and inc[0]["severity"] == "attention",
                 "Attention shows the case once, with the review's title and note", json.dumps(feed)[:400])

            cur.execute("update operations_incidents set severity='critical' where id=%s", (gi[0],))
            cur.execute(data_sql)
            step(one("select severity from operations_incidents where id=%s", gi[0])[0] == "attention",
                 "the data step lowers a medium-reviewed critical incident to attention")
            cur.execute("""insert into intel_incidents (tenant_id,site_id,camera_id,incident_type,severity,occurred_at,source_kind,source_id,status,detail_json)
                           values (%s,%s,%s,'restricted_area_activity','critical',%s,'event',gen_random_uuid(),'resolved',
                                   '{"resolved_by_migration":"0197","resolved_reason":"superseded_by_reviewed_detection_incidents"}'::jsonb)""",
                        (ten, site, gate, hs))
            # The day's figures read as the owner's account (as the 0205 data step does), by the admin role.
            cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(uid), "role": "authenticated"}),))
            rep = one("select wl_daily_intelligence(%s,%s,false)", site, local_today)[0]
            sev = sorted((x["type"], x["severity"]) for x in rep["incidents"])
            step(("restricted_area_activity", "warning") in sev and ("restricted_area_activity", "critical") not in sev
                 and rep["attention"]["critical"] == 0,
                 "the report lists the reviewed incident as warning and leaves out the system-closed duplicate", json.dumps([sev, rep["attention"]]))
            c7 = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                        values (%s,%s,'7','Camera 01','custom',true) returning id""", ten, site)[0]
            cur.execute("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                           values (%s,%s,'8','Camera 01','custom',true)""", (ten, site))
            m7 = one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,attention,title,note)
                        values (%s,%s,%s,now(),now(),%s,'real',1,'medium','Person near Camera 01','At 19:12 PKT one person passed Camera 01; Camera 01 (ch 8) was quiet.')
                        returning title, note""", ten, site, c7, [g1])
            step(m7 == ("Person near Camera 7", "At 19:12 one person passed Camera 7; Camera 8 was quiet."),
                 "cameras that share a recorder name are named by their label in saved notes", json.dumps(m7))
            step(one("select wl_owner_words('The camera is not configured properly.')")[0] == "The camera is not configured properly.",
                 "other uses of 'configured' are left alone")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
