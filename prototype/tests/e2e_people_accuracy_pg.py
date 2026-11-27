#!/usr/bin/env python3
"""People module accuracy gate (0213): real Postgres.

Self-contained and rolled back. Proves: the worker skips cameras excluded from review; the owner sees the
camera view of a sighting (another tenant does not); the day's check list has the unsure sightings and a
sample of names and visitors; checks (right name, wrong name, unsure, missed staff) become the accuracy
figures, the gate and a suggestion; agreeing with a name adds no face template, correcting one does;
strictness changes the worker's thresholds; corrections flow into attendance.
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

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),'acc@watchlog.test') returning id")[0]
            boot = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Accuracy Co", "Accuracy Site")[0]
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
            hidden = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured,image_review_excluded)
                            values (%s,%s,'3','Private','office_floor',true,true) returning id""", ten, site)[0]

            as_auth(owner, "select wl_set_people_module(%s,true,true)", site)
            ahmed = as_auth(owner, "select wl_add_person('Ahmed','staff','E-1',null,%s::uuid[],true,'form')", [str(desk)])[0]
            bilal = as_auth(owner, "select wl_add_person('Bilal','staff','E-2',null,%s::uuid[],true,'form')", [str(desk)])[0]
            for who, seed in ((ahmed, 1), (bilal, 5)):
                ph = as_auth(owner, "select wl_add_person_photo(%s,%s)", who, "/9j/4AAQSkZJRg==")[0]
                one("select wl_people_worker_save_photo(%s,'enrolled',null,%s::real[])", ph, emb(seed))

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

            v1, v2, v3, v4, v5 = view(door, 10), view(desk, 70), view(desk, 80), view(door, 100), view(desk, 130)
            vh = view(hidden, 20)
            ids = {v["id"] for v in one("select wl_people_worker_jobs(10, 500)")[0]["views"]}
            step({v1, v2, v3, v4, v5} <= ids and vh not in ids, "the worker skips the camera excluded from review")

            def face(status, who=None, sim=0.6, key=None, emb_seed=1):
                f = {"status": status, "similarity": sim, "face_px": 80, "face_box": [10, 20, 60, 70], "embedding": emb(emb_seed)}
                if who:
                    f["person_id"] = str(who)
                if key:
                    f.update(visitor_key=key, new_visitor=True)
                return f

            for v, f in ((v1, face("match", ahmed)), (v2, face("match", ahmed, 0.5)),
                         (v3, face("visitor", key="v-1", emb_seed=7)), (v4, face("possible", ahmed, 0.36, emb_seed=2)),
                         (v5, face("match", ahmed, 0.44, emb_seed=6)), (vh, face("match", ahmed))):
                one("select wl_people_worker_save_view(%s,%s::jsonb)", v, json.dumps([f]))
            sid = {v: one("select id from face_sightings where snapshot_id=%s", v)[0] for v in (v1, v2, v3, v4, v5, vh)}

            day = one("select (captured_at at time zone 'Asia/Karachi')::date from snapshots where id=%s", v1)[0]
            chk = as_auth(owner, "select wl_my_people_checks(%s,%s)", site, day)[0]
            names = {r["id"] for r in chk["names"]}
            step([r["id"] for r in chk["possible"]] == [sid[v4]] and bool({sid[v1], sid[v2]} & names)
                 and [r["id"] for r in chk["visitors"]] == [sid[v3]] and all(r["has_view"] == (r["id"] != sid[vh]) for r in chk["names"]),
                 "the check list: the unsure sighting, a sample of names, each visitor once",
                 json.dumps(chk, default=str)[:400])
            again = as_auth(owner, "select wl_my_people_checks(%s,%s)", site, day)[0]
            step(again == chk, "the sample stays the same on reload")

            fv = as_auth(owner, "select wl_my_face_view(%s)", sid[v1])[0]
            step(bool(fv) and fv["image_b64"] == "/9j/2Q==" and fv["face_box"] == [10, 20, 60, 70],
                 "the owner sees the camera view of a sighting with its face box")
            step(as_auth(owner, "select wl_my_face_view(%s)", sid[vh])[0] is None,
                 "no camera view from a camera excluded from review")
            other = one("insert into auth.users(id,email) values (gen_random_uuid(),'acc-other@watchlog.test') returning id")[0]
            as_auth(other, "select wl_bootstrap_tenant(%s,%s)", "Other Co", "Other Site")
            r = as_auth(other, "select wl_my_face_view(%s)", sid[v1])
            step(r[0] is None, "another tenant gets nothing", str(r))

            def tpl(who):
                return one("select count(*) from person_face_templates where person_id=%s", who)[0]

            a0, b0 = tpl(ahmed), tpl(bilal)
            as_auth(owner, "select wl_confirm_face_sighting(%s,%s)", sid[v1], ahmed)   # right name
            as_auth(owner, "select wl_confirm_face_sighting(%s,%s)", sid[v5], bilal)   # wrong name: it was Bilal
            as_auth(owner, "select wl_confirm_face_sighting(%s,%s)", sid[v4], ahmed)   # unsure: yes
            as_auth(owner, "select wl_confirm_face_sighting(%s,%s)", sid[v3], bilal)   # visitor was Bilal: missed
            step(tpl(ahmed) == a0 + 1 and tpl(bilal) == b0 + 2,
                 "agreeing with a name adds no face template; the unsure yes and both corrections do",
                 json.dumps([a0, tpl(ahmed), b0, tpl(bilal)]))

            acc = as_auth(owner, "select wl_my_people_accuracy(%s,30)", site)[0]
            step(acc["names_checked"] == 2 and acc["names_wrong"] == 1 and acc["possible_confirmed"] == 1
                 and acc["visitors_checked"] == 1 and acc["staff_missed"] == 1,
                 "checks become the accuracy figures", json.dumps(acc, default=str))
            step(acc["gate"] == "failed" and acc["suggest"] == "stricter" and acc["names_needed"] == 198,
                 "a wrong name fails the gate and suggests stricter matching")

            r = as_auth(owner, "select wl_set_people_strictness(%s,'stricter')", site)[0]
            v6 = view(door, 150)
            job = [v for v in one("select wl_people_worker_jobs(10, 500)")[0]["views"] if v["id"] == v6]
            step(r["strictness"] == "stricter" and bool(job) and abs(job[0]["match_threshold"] - 0.47) < 1e-6
                 and abs(job[0]["possible_threshold"] - 0.36) < 1e-6,
                 "stricter matching reaches the worker", json.dumps([r, job[0] if job else None], default=str)[:300])
            r = as_auth(owner, "select wl_set_people_strictness(%s,'max')", site)
            step(r[0] == "ERROR", "an unknown strictness is refused", str(r))
            log = one("select count(*) from people_audit where tenant_id=%s and action='set_strictness'", ten)[0]
            step(log == 1, "the strictness change is logged")

            hc = as_auth(owner, "select wl_my_headcount(%s,%s)", site, day)[0]
            step(hc["staff_today"] == 2, "corrections flow into attendance: Bilal now counted present",
                 json.dumps({k: hc[k] for k in ("staff_today", "visitors_today")}))
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
