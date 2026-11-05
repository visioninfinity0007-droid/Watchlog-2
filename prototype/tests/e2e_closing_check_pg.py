#!/usr/bin/env python3
"""Closing check (0196): real Postgres.

Self-contained and rolled back. Proves:
- the check time is closing + 30 minutes on a working day, in site time; none on a day off;
- the hour holding it hands the reviewer the first view after the check time from every monitored camera,
  never from a switched-off input or a privacy-excluded camera; other hours have no check;
- the reviewer saves doors, lights and people per camera; bad values and picture wording are refused;
- the owner reads all clear / attention (problems first, current camera names, unmonitored inputs left
  out), not checked, later and no check; the daily compile reads the same result;
- another account cannot read the site's closing check.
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

            def err(sql, *params):
                cur.execute("savepoint e_sp")
                try:
                    cur.execute(sql, params or None)
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint e_sp")
                    return str(exc).splitlines()[0]
                cur.execute("release savepoint e_sp")
                return ""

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

            owner, tenant, site = new_tenant("closing@watchlog.test", "Closing Site")
            other, _, _ = new_tenant("closing-other@watchlog.test", "Other Closing Site")
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into site_business_context (site_id, tenant_id, site_type, open_time, close_time, overnight, working_days)
                           values (%s,%s,'office','08:00','19:00',false,'{1,2,3,4,5}')
                           on conflict (site_id) do update set open_time='08:00', close_time='19:00', overnight=false,
                                                               working_days='{1,2,3,4,5}'""", (site, tenant))
            cams = {}
            for ch, name, configured, private in (("1", "Reception", True, False), ("3", "Office", True, False),
                                                  ("5", "Armory", False, False), ("9", "Prayer Room", True, True)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,%s) returning id""", tenant, site, ch, name, configured)[0]
                cur.execute("update cameras set image_review_excluded=%s where id=%s", (private, cams[ch]))
            n = [0]

            def still(ch, local_ts):
                n[0] += 1
                at = one("select %s::timestamp at time zone 'Asia/Karachi'", local_ts)[0]
                eid = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                             values (%s,%s,%s,'visual_sample',%s,now(),now(),%s) returning id""",
                          tenant, site, cams[ch], at, f"cc-{n[0]}")[0]
                one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                       values (%s,%s,%s,%s,'\\xffd8ffd9'::bytea,4,'image/jpeg',%s,'periodic') returning id""",
                    tenant, eid, site, cams[ch], at)
                return eid

            # Wednesday 4 Nov 2026: views just before and after the 19:30 check.
            for ch in ("1", "3", "5", "9"):
                still(ch, "2026-11-04 19:26")
            first = {ch: still(ch, "2026-11-04 19:31") for ch in ("1", "3", "5", "9")}
            still("1", "2026-11-04 19:36")

            at = one("select to_char(wl_closing_check_at(%s,'2026-11-04') at time zone 'Asia/Karachi','YYYY-MM-DD HH24:MI')", site)[0]
            off = one("select wl_closing_check_at(%s,'2026-11-07')", site)[0]
            step(at == "2026-11-04 19:30" and off is None, "the check is closing + 30 minutes on a working day, none on a day off",
                 f"{at} / {off}")

            def hour(local):
                return one("select %s::timestamp at time zone 'Asia/Karachi'", local)[0]

            f = one("select wl_review_closing_frames(%s,%s)", site, hour("2026-11-04 19:00"))[0]
            got = {x["channel"]: x["event_id"] for x in f.get("frames") or []}
            step(f.get("due") and f.get("check_at_local") == "19:30" and got == {"1": first["1"], "3": first["3"]},
                 "the closing hour gets the first view after the check from each monitored camera only", json.dumps(got))
            step(f.get("cameras_without_view") == 0 and "closing_check" in (f.get("instruction") or ""),
                 "it says what to answer and how many monitored cameras had no view")
            step(not one("select wl_review_closing_frames(%s,%s)", site, hour("2026-11-04 18:00"))[0]["due"]
                 and not one("select wl_review_closing_frames(%s,%s)", site, hour("2026-11-07 19:00"))[0]["due"],
                 "other hours and days off have no closing check")

            def save(cc, summary="Quiet after closing."):
                return err("select wl_review_save_hour(%s,%s,%s,%s::jsonb,%s::bigint[])", site, hour("2026-11-04 19:00"),
                           summary, json.dumps({"observations": [], "closing_check": cc}), [])

            good = {"summary": "Reception closed; office lights left on.",
                    "cameras": [{"camera": "Front Desk (ch 1)", "doors": "closed", "lights": "off", "people": 0, "note": ""},
                                {"camera": "Office (ch 3)", "doors": "none", "lights": "on", "people": 0, "note": "Lights left on in the office."},
                                {"camera": "Armory (ch 5)", "doors": "not_visible", "lights": "not_visible", "people": None, "note": "View black."}]}
            step(save(good) == "", "the reviewer saves doors, lights and people for each camera")
            step("closing_check must be" in save({"summary": "", "cameras": [{"camera": "Office (ch 3)", "doors": "ajar", "lights": "off"}]}),
                 "a value outside closed/open/none/not_visible is refused")
            step("recorder terms" in save({"summary": "Dark picture at reception.", "cameras": []}),
                 "picture wording in the closing check is refused")

            d, msg = as_auth(owner, "select wl_my_closing_check(%s,'2026-11-04')", site)
            d = (d or [{}])[0] or {}
            areas = [(c["area"], c["problem"]) for c in d.get("cameras") or []]
            step(d.get("status") == "attention" and d.get("problems") == 1 and areas == [("Office", True), ("Reception", False)],
                 "the owner sees attention, problems first, current camera names, no unmonitored input", msg or json.dumps(d)[:300])
            step(d.get("summary") == "Reception closed; office lights left on." and d.get("check_at_local") == "19:30",
                 "with the summary and the check time")

            good["cameras"][1]["lights"] = "off"
            good["cameras"][1]["note"] = ""
            save(good, "All closed.")
            d, _ = as_auth(owner, "select wl_my_closing_check(%s,'2026-11-04')", site)
            step(d[0]["status"] == "all_clear" and d[0]["problems"] == 0, "everything shut and off reads all clear")

            r = {}
            for day in ("2026-11-03", "2026-11-07", "2099-01-05"):
                x, _ = as_auth(owner, "select wl_my_closing_check(%s,%s::date)", site, day)
                r[day] = x[0]["status"]
            step(r == {"2026-11-03": "not_checked", "2026-11-07": "no_check", "2099-01-05": "later"},
                 "a day without the check, a day off and a future day", json.dumps(r))
            x, _ = as_auth(owner, "select wl_my_closing_check(%s)", site)
            step(x and x[0]["status"] in ("not_checked", "all_clear", "attention", "unclear"),
                 "with no date the owner gets the latest check that came due", json.dumps(x[0] if x else None))

            rv = one("select wl_review_closing_check(%s,'2026-11-04')", site)[0]
            step(rv["status"] == "all_clear", "the daily compile reads the same result")

            _, msg = as_auth(other, "select wl_my_closing_check(%s,'2026-11-04')", site)
            step("not authorized for this site" in msg, "another account cannot read the site's closing check", msg)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
