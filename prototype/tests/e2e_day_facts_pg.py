#!/usr/bin/env python3
"""Day facts from person detections within working hours (0191): real Postgres.

Self-contained and rolled back. Proves, for a site open 08:00-19:00 Monday-Friday:
- first and last activity are the first and last person detected within working hours, not a
  midnight "opening" by a night shift;
- after-hours counts person detections outside working hours (all of a non-working day);
- the busiest hour is within working hours; hourly counts cover the whole day;
- the daily intelligence (Insights, office period, report) uses these facts, and claims no
  restricted-area activity while no monitored camera is restricted;
- a site without business hours keeps the previous model;
- the room table names a past hour by the camera's current name for its channel.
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

            owner, tenant, site = new_tenant("facts@watchlog.test", "Facts Site")
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id, tenant_id, open_time, close_time, overnight, working_days)
                           values (%s,%s,'08:00','19:00',false,'{1,2,3,4,5}')
                           on conflict (site_id) do update set open_time='08:00', close_time='19:00', overnight=false,
                             working_days='{1,2,3,4,5}'""", (site, tenant))
            cams = {}
            for ch, name in (("1", "Reception"), ("6", "Channel6")):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,true) returning id""", tenant, site, ch, name)[0]
            n = [0]

            def ev(day, hhmm, ch="1"):
                n[0] += 1
                one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                       values (%s,%s,%s,'person',(%s || ' ' || %s)::timestamp at time zone 'Asia/Karachi', now(), now(), %s)
                       returning id""", tenant, site, cams[ch], day, hhmm, f"df-{n[0]}")

            wed, sun = "2026-11-04", "2026-11-01"
            for t in ("00:04", "08:01", "12:00", "12:10", "12:20", "15:00", "18:58", "20:30", "23:58"):
                ev(wed, t)
            ev(sun, "11:00")
            f = one("select wl_site_working_day_facts(%s,%s::date)", site, wed)[0]
            step(f["first_in_hours"] == "08:01" and f["last_in_hours"] == "18:58",
                 "first and last activity are within working hours", json.dumps(f))
            step(f["after_hours_detections"] == 3 and f["in_hours_detections"] == 6,
                 "after-hours counts person detections outside 08:00-19:00")
            step(f["peak_in_hours"] == {"hour": 12, "count": 3}
                 and {h["hour"] for h in f["hourly"]} == {0, 8, 12, 15, 18, 20, 23},
                 "the busiest hour is within working hours; hourly counts cover the day")
            fs = one("select wl_site_working_day_facts(%s,%s::date)", site, sun)[0]
            step(fs["working_day"] is False and fs["first_in_hours"] is None and fs["after_hours_detections"] == 1,
                 "on a non-working day every detection is after hours", json.dumps(fs))

            d, msg = as_auth(owner, "select wl_my_daily_intelligence(%s,%s::date)", site, wed)
            d = d[0] if d else {}
            b = d.get("day_boundaries") or {}
            step(b.get("model") == "working_hours_detections" and b.get("opening_at") == "08:01"
                 and b.get("closing_at") == "18:58",
                 "the daily intelligence uses the working-hours facts", msg or json.dumps(b))
            step((d.get("after_hours") or {}).get("count") == 3
                 and (d.get("office") or {}).get("peak_hour") == {"hour": 12, "count": 3},
                 "after-hours and the peak hour follow",
                 json.dumps([d.get("after_hours"), (d.get("office") or {}).get("peak_hour")]))
            step(d.get("restricted") == [] and (d.get("day_facts") or {}).get("restricted_configured") is False,
                 "no restricted-area claims while no monitored camera is restricted")

            other, t2, site2 = new_tenant("facts-nohours@watchlog.test", "No Hours Site")
            cam2 = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                          values (%s,%s,'1','Gate',true) returning id""", t2, site2)[0]
            one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                   values (%s,%s,%s,'person',('2026-11-04 10:00')::timestamp at time zone 'Asia/Karachi',now(),now(),'df-nh')
                   returning id""", t2, site2, cam2)
            cur.execute("delete from site_business_context where site_id=%s", (site2,))
            d2, msg2 = as_auth(other, "select wl_my_daily_intelligence(%s,'2026-11-04'::date)", site2)
            step(d2 is not None and (d2[0].get("day_boundaries") or {}).get("model") != "working_hours_detections"
                 and d2[0].get("day_facts") == {"hours_set": False},
                 "a site without business hours keeps the previous model", msg2)

            cur.execute("update cameras set name='Armory Room' where id=%s", (cams["6"],))
            one("""insert into camera_health (camera_id, tenant_id, site_id, health_state, last_ok_at, updated_at)
                   values (%s,%s,%s,'operational',now(),now())
                   on conflict (camera_id) do update set last_ok_at=now() returning camera_id""", cams["6"], tenant, site)
            one("""insert into chatgpt_hourly_reviews (tenant_id, site_id, hour_start, summary, review)
                   values (%s,%s,('2026-11-04 12:00')::timestamp at time zone 'Asia/Karachi','Quiet hour.',%s::jsonb)
                   returning id""",
                tenant, site, json.dumps({"occupancy": [{"camera": "Channel6 (ch 6)", "people_max": 2, "people_avg": 1}]}))
            occ, msg3 = as_auth(owner, "select wl_my_room_occupancy(%s,'2026-11-04'::date)", site)
            rooms = [r["room"] for r in ((occ[0] if occ else {}) or {}).get("rooms", [])]
            step(rooms == ["Armory Room"], "a past hour is named by the camera's current name for its channel",
                 msg3 or json.dumps(rooms))
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
