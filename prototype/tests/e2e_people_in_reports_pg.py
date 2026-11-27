#!/usr/bin/env python3
"""People module in the day facts and the daily report (0212): real Postgres.

Self-contained and rolled back. With the module on, wl_daily_intelligence carries a 'staff' section in counts
only (on the list, present, visitors, to confirm) and no names; with it off there is no section.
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

            # Keep fixture sightings in one completed local date, independently of when CI runs.
            base = one("select (((now() at time zone 'Asia/Karachi' - interval '4 hours')::date + case when (now() at time zone 'Asia/Karachi')::time < time '04:00' then time '20:00' else time '01:00' end) at time zone 'Asia/Karachi')")[0]
            # Force the legacy schedule flag in this synthetic fixture: v2 is after closing.
            cur.execute("update site_business_context set open_time='00:00', close_time=((%s::timestamptz + interval '30 minutes') at time zone 'Asia/Karachi')::time where site_id=%s",(base,site))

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
            for v in (v1, v2):
                one("select wl_people_worker_save_view(%s,%s::jsonb)", v, json.dumps([
                    {"status": "match", "person_id": str(ahmed), "similarity": 0.61, "face_px": 80, "embedding": emb(1)}]))
            one("select wl_people_worker_save_view(%s,%s::jsonb)", v3, json.dumps([
                {"status": "visitor", "similarity": 0.1, "visitor_key": "v-1", "new_visitor": True, "face_px": 70, "embedding": emb(9)},
                {"status": "possible", "person_id": str(ahmed), "similarity": 0.36, "face_px": 60, "embedding": emb(2)}]))
            seen_day = one("select (captured_at at time zone 'Asia/Karachi')::date from snapshots where id=%s", v1)[0]
            cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(owner), "role": "authenticated"}),))
            day = one("select wl_daily_intelligence(%s,%s,false)", site, seen_day)[0]
            st = day.get("staff") or {}
            step(st.get("on_list") == 1 and st.get("present") == 1 and st.get("visitors") == 1 and st.get("to_confirm") == 1,
                 "the day facts carry staff on the list, present, visitors and sightings to confirm", json.dumps(st))
            step("Ahmed" not in json.dumps(day), "the day facts name nobody")
            step(st.get("stayed_late_count")==1 and "stayed_late" not in st,
                 "only the aggregate count survives, never a per-person list", json.dumps(st))
            # Public report data must not carry name or individual times, even for an owner.
            owner_day=as_auth(owner,"select wl_my_daily_intelligence(%s,%s)",site,seen_day)[0]
            step("Ahmed" not in json.dumps(owner_day.get("staff")) and owner_day["staff"].get("stayed_late_count")==1,
                 "owner daily read uses the same counts-only dataset")
            as_auth(owner, "select wl_set_people_module(%s,false,false)", site)
            day = one("select wl_daily_intelligence(%s,%s,false)", site, seen_day)[0]
            step("staff" not in day, "with the module off there is no staff section")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
