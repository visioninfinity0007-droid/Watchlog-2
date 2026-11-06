#!/usr/bin/env python3
"""Cameras with the same name are told apart; crowd incidents follow the review (0200): real Postgres.

Self-contained and rolled back. Proves:
- wl_camera_label keeps a unique name and says "Camera <channel>" when names repeat;
- the rooms table keeps one row per camera (no merge) and drops switched-off inputs named without a channel;
- hour by hour and the incident list use the label;
- a crowd becomes an incident only when the review rates it medium or high, and a normal review settles it;
- the data step settles open crowd incidents.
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
    data_sql = (ROOT / "supabase/migrations/0200_camera_labels_crowd.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: open crowd incidents settled by the review."):]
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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'labels@watchlog.test') returning id")[0]
            boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "Labels Co", "Labels Site")[0]
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days,notification_prefs)
                           values (%s,%s,'office','08:00','19:00','{1,2,3,4,5,6,7}','{"crowd_min":5,"detection_incidents":"on"}'::jsonb)
                           on conflict (site_id) do update set notification_prefs=excluded.notification_prefs""", (site, ten))
            cams = {}
            for ch, name, conf in (("1", "Camera 01", True), ("2", "Camera 01", True), ("3", "Reception", True), ("7", "Channel7", False)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured) values (%s,%s,%s,%s,%s) returning id""",
                               ten, site, ch, name, conf)[0]
            labels = [one("select wl_camera_label(%s)", cams[c])[0] for c in ("1", "2", "3")]
            step(labels == ["Camera 1", "Camera 2", "Reception"], "repeated names become Camera <channel>, unique names stay", json.dumps(labels))

            day = one("select (now() at time zone 'Asia/Karachi')::date - 1")[0]
            hs = one("select (%s::date + time '10:00') at time zone 'Asia/Karachi'", day)[0]
            occ = [{"camera": "Camera 01 (ch 1)", "people_max": 2, "people_avg": 1},
                   {"camera": "Camera 01 (ch 2)", "people_max": 5, "people_avg": 3},
                   {"camera": "Channel7", "people_max": 0, "people_avg": 0}]
            cur.execute("""insert into chatgpt_hourly_reviews (tenant_id,site_id,hour_start,summary,review,stills_reviewed)
                           values (%s,%s,%s,'Busy morning.',%s::jsonb,'{}')""",
                        (ten, site, hs, json.dumps({"occupancy": occ, "observations": [
                            {"camera": "Camera 01 (ch 2)", "time": "05:10", "note": "Five people at desks."}], "attention": []})))
            cur.execute("""insert into camera_health (camera_id, tenant_id, site_id, last_ok_at)
                           select id, tenant_id, site_id, now() from cameras where site_id=%s and is_configured
                           on conflict do nothing""", (site,))
            rooms = as_auth(uid, "select wl_my_room_occupancy(%s,%s)", site, day)[0]["rooms"]
            names = sorted(r["room"] for r in rooms)
            step(names == ["Camera 1", "Camera 2"], "the rooms table keeps one row per camera, no switched-off input", json.dumps(names))
            hl = as_auth(uid, "select wl_my_hour_highlights(%s,%s)", site, day)[0]
            step(hl["hours"][0]["seen"][0]["area"] == "Camera 2", "hour by hour names the area by its label", json.dumps(hl["hours"][0]["seen"]))

            def person(cam):
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                              values (%s,%s,%s,'person',now(),now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""", ten, site, cam)[0]

            def crowds():
                return cur.execute("""select id, status from operations_incidents where site_id=%s and incident_type='crowd' order by id""", (site,)).fetchall()

            e1 = person(cams["2"])
            one("select wl_review_save_moment(%s,%s::bigint[],'real',6,'none',null,null,'{}'::bigint[])", site, [e1])
            step(crowds() == [], "six people rated normal raise no crowd incident")
            e2 = person(cams["2"])
            one("select wl_review_save_moment(%s,%s::bigint[],'real',7,'medium','Crowd in the office','Seven people gathered by the desks.','{}'::bigint[])", site, [e2])
            c = crowds()
            step(len(c) == 1 and c[0][1] == "open", "a crowd the review rates medium is an incident", json.dumps(c))
            lst = as_auth(uid, "select wl_operations_incidents_v2(%s,7,null)", site)[0]
            step(any(x.get("camera") == "Camera 2" for x in lst), "the incident list names the camera by its label")

            old = one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,dedupe_key,base_dedupe_key,
                                                         lifecycle_state,incident_started_at,detail)
                         values (%s,%s,%s,'crowd','attention','open',now()-interval '1 day','cr:old','cr-old','report_ready',now()-interval '1 day',
                                 jsonb_build_object('source','detection_rules','event_ids',jsonb_build_array(%s::bigint))) returning id""",
                      ten, site, cams["1"], e1)[0]
            cur.execute(data_sql)
            step(one("select status from operations_incidents where id=%s", old)[0] == "resolved",
                 "the data step settles an open crowd incident the review rated normal")
            step(one("select status from operations_incidents where id=%s", c[0][0])[0] == "open", "the medium one stays open")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
