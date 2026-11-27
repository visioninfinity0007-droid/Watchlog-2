#!/usr/bin/env python3
"""People module (0211): identification, attendance, headcount, productivity — real Postgres.

Self-contained and rolled back. Proves: switching identification on needs the signage confirmation; a
person needs recorded consent; an enrolment photo becomes a face template through the worker; the worker
reads camera views only from sites with the module on, once (cursor); matches and visitors become
attendance, headcount and productivity; an owner confirms a possible match (adding a template); removing
a person deletes their photos, templates and sightings; another tenant sees none of it.
"""
from __future__ import annotations

import json
import math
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


def emb(seed: int) -> list[float]:
    v = [math.sin(seed * (i + 1)) for i in range(128)]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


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
                except psycopg.Error as e:
                    cur.execute("rollback to savepoint s")
                    cur.execute("reset role")
                    return ("ERROR", str(e).splitlines()[0])
                cur.execute("reset role")
                cur.execute("release savepoint s")
                return row

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),'people@watchlog.test') returning id")[0]
            boot = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "People Co", "People Site")[0]
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days)
                           values (%s,%s,'office','08:00','19:00','{1,2,3,4,5,6,7}')
                           on conflict (site_id) do update set open_time='08:00', close_time='19:00',
                                                              working_days='{1,2,3,4,5,6,7}'""", (site, ten))
            door = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'1','Entrance','entrance',true) returning id""", ten, site)[0]
            desk = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'2','Office','office_floor',true) returning id""", ten, site)[0]

            r = as_auth(owner, "select wl_set_people_module(%s,true,false)", site)
            step(r[0] == "ERROR" and "told at the entrance" in r[1], "identification needs the signage confirmation", str(r))
            r = as_auth(owner, "select wl_set_people_module(%s,true,true)", site)[0]
            step(r["enabled"] is True, "the owner switches identification on for the site")

            r = as_auth(owner, "select wl_add_person('Ahmed','staff',null,null,%s::uuid[],false,null)", [str(desk)])
            step(r[0] == "ERROR" and "consent" in r[1], "a person needs recorded consent", str(r))
            ahmed = as_auth(owner, "select wl_add_person('Ahmed','staff','E-1',null,%s::uuid[],true,'signed form')",
                            [str(desk)])[0]
            photo = as_auth(owner, "select wl_add_person_photo(%s,%s)", ahmed, "/9j/4AAQSkZJRg==")[0]
            jobs = one("select wl_people_worker_jobs()")[0]
            step([p["id"] for p in jobs["photos"]] == [photo], "the worker gets the enrolment photo",
                 json.dumps([p["id"] for p in jobs["photos"]]))
            one("select wl_people_worker_save_photo(%s,'enrolled',null,%s::real[])", photo, emb(1))
            tpl = one("select wl_people_worker_templates(%s,%s)", ten, site)[0]
            step(len(tpl["people"]) == 1 and tpl["people"][0]["person_id"] == str(ahmed),
                 "the photo became Ahmed's face template")

            # Recent views (the worker reads the last day only): a start 3 hours ago, on the hour.
            # Keep the entire synthetic visit on one site-local date, within the worker's last-day window.
            base = one("select case when (now() at time zone 'Asia/Karachi')::time < time '04:00' then (((now() at time zone 'Asia/Karachi')::date-1)+time '18:00') at time zone 'Asia/Karachi' else date_trunc('hour', now()-interval '3 hours','Asia/Karachi') end")[0]

            def view(cam, minutes):
                at = one("select %s::timestamptz + make_interval(mins => %s)", base, minutes)[0]
                ev = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                            values (%s,%s,%s,'person',%s,now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""",
                         ten, site, cam, at)[0]
                return one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at)
                              values (%s,%s,%s,%s,decode('ffd8ffd9','hex'),4,'image/jpeg',%s) returning id""",
                           ten, ev, site, cam, at)[0]

            # +0:30 at the door, +1:00 and +1:20 at the desk, +1:50 at the door
            v1, v2, v3, v4 = view(door, 30), view(desk, 60), view(desk, 80), view(door, 110)
            old = view(door, -26 * 60)
            jobs = one("select wl_people_worker_jobs(10, 200)")[0]
            ids = {v["id"] for v in jobs["views"]}
            step({v1, v2, v3, v4} <= ids and old not in ids
                 and all(v["match_threshold"] == 0.42 for v in jobs["views"] if v["id"] in ids),
                 "the worker gets the site's new camera views with its thresholds, not views older than a day",
                 json.dumps(sorted(ids)))
            for v in (v1, v2, v3, v4):
                one("select wl_people_worker_save_view(%s,%s::jsonb)", v, json.dumps([
                    {"status": "match", "person_id": str(ahmed), "similarity": 0.61, "face_box": [10, 10, 80, 80],
                     "face_px": 80, "embedding": emb(1)}]))
            one("select wl_people_worker_save_view(%s,%s::jsonb)", v1, json.dumps([
                {"status": "visitor", "similarity": 0.12, "visitor_key": "v-1", "new_visitor": True, "face_px": 70,
                 "embedding": emb(9)},
                {"status": "possible", "person_id": str(ahmed), "similarity": 0.36, "face_px": 60, "embedding": emb(2)}]))
            jobs = one("select wl_people_worker_jobs(10, 200)")[0]
            step(not ({v1, v2, v3, v4} & {v["id"] for v in jobs["views"]}), "each view is read once (cursor)")

            seen_day = one("select (captured_at at time zone 'Asia/Karachi')::date from snapshots where id=%s", v1)[0]
            arrived, left_at = one("""select to_char(%s::timestamptz at time zone 'Asia/Karachi' + interval '30 minutes', 'HH24:MI'),
                                             to_char(%s::timestamptz at time zone 'Asia/Karachi' + interval '110 minutes', 'HH24:MI')""",
                                   base, base)
            same_day = one("select ((%s::timestamptz + interval '110 minutes') at time zone 'Asia/Karachi')::date = %s",
                           base, seen_day)[0]
            att = as_auth(owner, "select wl_my_attendance(%s,%s)", site, seen_day)[0]
            a = [p for p in att["people"] if p["name"] == "Ahmed"][0]
            step(a["present"] is True and a["arrived"] == arrived and (not same_day or (a["left"] == left_at and a["minutes_on_site"] == 80)),
                 f"attendance: Ahmed arrived {arrived}, left {left_at}, 80 minutes on site", json.dumps(a))
            hc = as_auth(owner, "select wl_my_headcount(%s,%s)", site, seen_day)[0]
            step(hc["staff_today"] == 1 and hc["visitors_today"] == 1, "headcount: 1 staff, 1 visitor",
                 json.dumps({k: hc[k] for k in ("staff_today", "visitors_today")}))
            prod = as_auth(owner, "select wl_my_people_productivity(%s,%s,%s)", site, seen_day, seen_day)[0]
            pa = [p for p in prod["people"] if p["name"] == "Ahmed"][0]
            step(pa["days_present"] == 1 and pa["hours_in_work_area"] is None and pa["longest_away_minutes"] is None
                 and pa["work_area_sightings"] == 2 and pa["work_area_set"] is True
                 and same_day and float(pa["hours_on_site"]) == 1.3,
                 "one recognised day, 80-minute sighting span, two work-area sightings; no inferred duration", json.dumps(pa))

            possible = one("select id from face_sightings where status='possible' and site_id=%s", site)[0]
            as_auth(owner, "select wl_confirm_face_sighting(%s,%s)", possible, ahmed)
            st = one("select status, confirmed_at is not null from face_sightings where id=%s", possible)
            n_tpl = one("select count(*) from person_face_templates where person_id=%s", ahmed)[0]
            step(st == ("match", True) and n_tpl == 2, "a confirmed possible match becomes a match and adds a template",
                 json.dumps([st, n_tpl]))

            other = one("insert into auth.users(id,email) values (gen_random_uuid(),'other@watchlog.test') returning id")[0]
            as_auth(other, "select wl_bootstrap_tenant(%s,%s)", "Other Co", "Other Site")
            r = as_auth(other, "select wl_my_attendance(%s,%s)", site, seen_day)
            mine = as_auth(other, "select wl_my_people(null)")[0]
            step(r[0] == "ERROR" and mine == [], "another tenant sees none of it", str(r))

            as_auth(owner, "select wl_remove_person(%s)", ahmed)
            left = one("""select (select count(*) from person_photos where person_id=%s),
                                 (select count(*) from person_face_templates where person_id=%s),
                                 (select count(*) from face_sightings where person_id=%s)""", ahmed, ahmed, ahmed)
            step(left == (0, 0, 0), "removing a person deletes their photos, templates and sightings", str(left))
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
