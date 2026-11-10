#!/usr/bin/env python3
"""Home "What changed" people figures (0219 wl_my_people_period) — real Postgres, rolled back.

Proves: per day it returns the busiest room-hour (with men/women when the hourly check estimated them),
the week's men/women sums, staff present for owners only, whether people were seen while closed (from
person alerts or the hourly room counts, overnight-aware for sites that close after midnight), and null
for days nothing covered; another account is refused.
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
for k in ("SUPABASE_DB_HOST", "SUPABASE_DB_PORT", "SUPABASE_DB_USER", "SUPABASE_DB_PASSWORD", "SUPABASE_DB_NAME"):
    if os.environ.get(k):
        ENV[k] = os.environ[k]

import psycopg  # noqa: E402

STEPS: list[bool] = []


def step(ok, name, detail=""):
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def run() -> int:
    dsn = dict(host=ENV["SUPABASE_DB_HOST"], port=int(ENV.get("SUPABASE_DB_PORT", 5432)), user=ENV["SUPABASE_DB_USER"],
               password=ENV["SUPABASE_DB_PASSWORD"], dbname=ENV.get("SUPABASE_DB_NAME", "postgres"),
               connect_timeout=30, autocommit=False)
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(sql, *p):
                return cur.execute(sql, p or None).fetchone()

            def as_auth(uid, sql, *p):
                cur.execute("savepoint s")
                cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(uid), "role": "authenticated"}),))
                cur.execute("set local role authenticated")
                try:
                    row = cur.execute(sql, p or None).fetchone()
                except psycopg.Error as e:
                    cur.execute("rollback to savepoint s"); cur.execute("reset role")
                    return ("ERROR", str(e).splitlines()[0])
                cur.execute("reset role"); cur.execute("release savepoint s")
                return row

            def user(email):
                return one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id", email)[0]

            def site_for(owner, co, kind, open_t, close_t):
                ten = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", co, co + " site")[0]["tenant_id"]
                sid = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
                cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (sid,))
                cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days)
                               values (%s,%s,%s,%s,%s,'{1,2,3,4,5,6,7}')
                               on conflict (site_id) do update set site_type=excluded.site_type, open_time=excluded.open_time,
                                 close_time=excluded.close_time, working_days=excluded.working_days""", (sid, ten, kind, open_t, close_t))
                return ten, sid

            owner = user("pp-owner@watchlog.test")
            ten, site = site_for(owner, "Period Co", "office", "08:00", "19:00")
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                         values (%s,%s,'1','Reception','entrance',true) returning id""", ten, site)[0]
            y = one("select ((now() at time zone 'Asia/Karachi')::date - 1)")[0]   # yesterday, site time

            def review(sid, tid, local_ts, occ):
                cur.execute("""insert into chatgpt_hourly_reviews (tenant_id, site_id, hour_start, summary, review)
                               values (%s,%s,(%s::timestamp at time zone 'Asia/Karachi'),'checked',%s::jsonb)""",
                            (tid, sid, local_ts, json.dumps({"occupancy": occ})))

            review(site, ten, f"{y} 13:00", [{"camera": "Reception (ch 1)", "people_max": 8, "people_avg": 5, "men": 6, "women": 2},
                                              {"camera": "Office (ch 2)", "people_max": 3, "people_avg": 2, "men": 2, "women": 1}])
            review(site, ten, f"{y} 21:00", [{"camera": "Reception (ch 1)", "people_max": 1, "people_avg": 1}])
            review(site, ten, f"{y} 22:00", [])     # a check with no room counts is not an observed hour

            # staff named yesterday
            as_auth(owner, "select wl_set_people_module(%s,true,true)", site)
            p1 = as_auth(owner, "select wl_add_person('Ali','staff','E-1',null,null,true,'form')")[0]
            as_auth(owner, "select wl_add_person('Sara','staff','E-2',null,null,true,'form')")
            cur.execute("""insert into face_sightings (tenant_id,site_id,camera_id,seen_at,person_id,status)
                           values (%s,%s,%s,(%s::timestamp at time zone 'Asia/Karachi'),%s,'match')""", (ten, site, cam, f"{y} 09:10", p1))

            r = as_auth(owner, "select wl_my_people_period(%s, 7)", site)[0]
            d = {x["date"]: x for x in r["daily"]}
            yd = d[str(y)]
            step(r["schema"] == "people-period-v1" and len(r["daily"]) == 14, "14 days: this week and the week before")
            step(yd["peak"] == {"people": 8, "room": "Reception", "hour": 13, "men": 6, "women": 2},
                 "busiest room-hour with its men/women estimate", json.dumps(yd["peak"]))
            step(yd["gender"] == {"men": 8, "women": 3, "people": 11}, "the day's men/women sums", json.dumps(yd["gender"]))
            step(yd["reviewed_hours"] == 2, "a check with no room counts is not an observed hour", str(yd["reviewed_hours"]))
            step(r["staff_enrolled"] == 2 and yd["staff_present"] == 1, "staff present for the owner", f"{r['staff_enrolled']} / {yd['staff_present']}")
            ah = yd["after_hours"]
            step(ah and ah["seen"] is True and ah["latest"] == "21:00" and ah["from_hour_review"] is True,
                 "seen while closed, from the hourly room counts", json.dumps(ah))
            older = [x for x in r["daily"] if x["date"] < str(y)]
            step(all(x["after_hours"] is None and x["peak"] is None for x in older), "days nothing covered are null, never 'nobody'")

            viewer = user("pp-viewer@watchlog.test")
            cur.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,'viewer')", (viewer, ten))
            v = as_auth(viewer, "select wl_my_people_period(%s, 7)", site)[0]
            step(v["staff_enrolled"] is None and all(x["staff_present"] is None for x in v["daily"]),
                 "a viewer gets the room figures but no staff attendance")

            # a restaurant open 16:00-04:00 is closed 04:00-16:00: the evening rush is NOT 'while closed'
            owner2 = user("pp-rest@watchlog.test")
            ten2, rest = site_for(owner2, "Rest Co", "restaurant", "16:00", "04:00")
            review(rest, ten2, f"{y} 21:00", [{"camera": "Floor (ch 1)", "people_max": 24, "people_avg": 15}])
            review(rest, ten2, f"{y} 11:00", [{"camera": "Floor (ch 1)", "people_max": 0, "people_avg": 0}])
            r2 = as_auth(owner2, "select wl_my_people_period(%s, 7)", rest)[0]
            ry = {x["date"]: x for x in r2["daily"]}[str(y)]
            step(ry["after_hours"] == {"seen": False, "latest": None, "from_hour_review": True},
                 "restaurant: the 9 pm rush is open time; the empty 11 am check is 'nobody while closed'", json.dumps(ry["after_hours"]))
            step(ry["peak"]["people"] == 24, "restaurant busiest moment counted")

            other = as_auth(owner2, "select wl_my_people_period(%s, 7)", site)
            step(other[0] == "ERROR", "another account is refused", str(other))
            bad = as_auth(owner, "select wl_my_people_period(%s, 9)", site)
            step(bad[0] == "ERROR", "only 7, 14 or 30 days", str(bad))
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
