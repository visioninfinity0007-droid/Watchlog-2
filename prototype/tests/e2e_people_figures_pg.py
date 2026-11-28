#!/usr/bin/env python3
"""People module figures as the plan lists them (0214): real Postgres.

Self-contained and rolled back; fixed past days so the figures do not depend on the time of day.
Site hours 09:00-18:00 every day. On 15 Oct 2026 Ahmed (work area: Office camera) is seen at the door
08:30, 11:30, 12:20, 18:30 and at his desk 09:00, 09:50, 10:40, 13:10, 14:00; Bilal at the door 10:00 and
10:30; Rafiq (regular visitor) at 10:15. Ahmed was also seen on 14 Oct.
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

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),'fig@watchlog.test') returning id")[0]
            ten = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Figures Co", "Figures Site")[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id,tenant_id,site_type,open_time,close_time,working_days)
                           values (%s,%s,'office','09:00','18:00','{1,2,3,4,5,6,7}')
                           on conflict (site_id) do update set open_time='09:00', close_time='18:00',
                                                              working_days='{1,2,3,4,5,6,7}'""", (site, ten))
            door = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'1','Entrance','entrance',true) returning id""", ten, site)[0]
            desk = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'2','Office','office_floor',true) returning id""", ten, site)[0]
            as_auth(owner, "select wl_set_people_module(%s,true,true)", site)
            ahmed = as_auth(owner, "select wl_add_person('Ahmed','staff',null,null,%s::uuid[],true,'form')", [str(desk)])[0]
            bilal = as_auth(owner, "select wl_add_person('Bilal','staff',null,null,null,true,'form')")[0]
            rafiq = as_auth(owner, "select wl_add_person('Rafiq','regular_visitor',null,null,null,true,'form')")[0]

            def seen(who, cam, day, hhmm):
                cur.execute("""insert into face_sightings (tenant_id,site_id,camera_id,seen_at,person_id,status,similarity)
                               values (%s,%s,%s,(%s||' '||%s)::timestamp at time zone 'Asia/Karachi',%s,'match',0.6)""",
                            (ten, site, cam, day, hhmm, who))

            d = "2026-10-15"
            for cam, t in ((door, "08:30"), (desk, "09:00"), (desk, "09:50"), (desk, "10:40"), (door, "11:30"),
                           (door, "12:20"), (desk, "13:10"), (desk, "14:00"), (door, "18:30")):
                seen(ahmed, cam, d, t)
            seen(bilal, door, d, "10:00")
            seen(bilal, door, d, "10:30")
            seen(rafiq, door, d, "10:15")
            seen(ahmed, desk, "2026-10-14", "10:00")

            att = as_auth(owner, "select wl_my_attendance(%s,%s::date)", site, d)[0]
            a = {p["name"]: p for p in att["people"]}
            step(att["month_working_days"] == 15 and a["Ahmed"]["days_present_month"] == 2 and a["Bilal"]["days_present_month"] == 1,
                 "attendance: days present this month out of the month's working days so far",
                 json.dumps([att["month_working_days"], a["Ahmed"]["days_present_month"], a["Bilal"]["days_present_month"]]))
            step("Rafiq" not in a, "a regular visitor is not on the attendance list")

            hc = as_auth(owner, "select wl_my_headcount(%s,%s::date)", site, d)[0]
            h10 = [h for h in hc["hours"] if h["hour"] == 10][0]
            step(h10 == {"hour": 10, "staff": 2, "visitors": 1},
                 "headcount by hour: staff are staff, a regular visitor counts as a visitor", json.dumps(h10))

            pr = as_auth(owner, "select wl_my_people_productivity(%s,%s::date,%s::date)", site, d, d)[0]
            p = {x["name"]: x for x in pr["people"]}
            ah = p["Ahmed"]
            step(ah["minutes_on_site"] == 600 and ah["minutes_in_hours"] == 540 and float(ah["hours_on_site"]) == 10.0 and float(ah["hours_in_working_hours"]) == 9.0,
                 "Ahmed: first-to-last sighting span 10 h; 9 h overlaps the configured schedule, not hours worked",
                 json.dumps({k: ah[k] for k in ("hours_on_site", "hours_in_working_hours")}))
            step(ah["longest_away_minutes"] is None and ah["hours_in_work_area"] is None,
                 "no inferred time away or work-area duration from intermittent sightings")
            step(ah["work_area_sightings"] == 5 and ah["work_area_set"] is True, "five confirmed work-area sightings, not a duration", str(ah["work_area_sightings"]))
            step(p["Bilal"]["longest_away_minutes"] is None and p["Bilal"]["hours_in_work_area"] is None and p["Bilal"]["work_area_sightings"] == 0 and float(p["Bilal"]["hours_on_site"]) == 0.5,
                 "Bilal has no configured work area; half-hour first-to-last span only", json.dumps(p["Bilal"]))
            step(float(pr["working_hours"]) == 9.0 and float(pr["staffed_hours"]) == 9.5 and pr["method"] == "first recognised to last recognised each day, site time"
                 and pr["staffed_hours_basis"] == "sum_of_individual_first_to_last_sighting_spans_within_schedule_not_site_staffed_time",
                 "legacy staff-span sum is not site staffed time; retain explicit method for old consumers",
                 json.dumps({k: pr[k] for k in ("working_hours", "staffed_hours", "method")}))
            cur.execute("update site_business_context set open_time=null, close_time=null where site_id=%s", (site,))
            pr = as_auth(owner, "select wl_my_people_productivity(%s,%s::date,%s::date)", site, d, d)[0]
            step(pr["working_hours"] is None and pr["staffed_hours"] is None
                 and all(x["longest_away_minutes"] is None and x["hours_in_working_hours"] is None for x in pr["people"]),
                 "without a schedule both individual working-hour spans and legacy aggregate remain unknown")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
