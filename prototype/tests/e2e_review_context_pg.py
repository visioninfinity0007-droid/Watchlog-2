#!/usr/bin/env python3
"""Shared review context (0185): real Postgres.

Self-contained and rolled back. Event review runs as four hourly tasks a quarter-hour apart, next
to the hourly review; each run starts with no memory. Proves:
- every run reads what earlier runs found: recent verdicts and attention items (newest first),
  the hourly review's summaries and 7 days of real / false alarm / unclear per camera;
- the hourly review's view of one hour holds only that hour's verdicts;
- a run can carry a note forward, tie it to a camera, replace it or retire it; expired and retired
  notes are gone; at most 25 active notes; a camera of another site is refused;
- a site that has not allowed external review is refused; customers cannot call the functions.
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

            def new_site(email, name):
                uid = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id", email)[0]
                boot, msg = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", name + " Co", name)
                assert boot, msg
                tenant = boot[0]["tenant_id"]
                sid = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
                return uid, tenant, sid

            owner, tenant, site = new_site("context@watchlog.test", "Context Site")
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""", (site,))
            cams = {}
            for ch, name in (("1", "Armory"), ("2", "Reception")):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,true) returning id""", tenant, site, ch, name)[0]
            _, tenant_b, site_b = new_site("context-b@watchlog.test", "Other Site")
            cam_b = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                           values (%s,%s,'1','Gate',true) returning id""", tenant_b, site_b)[0]

            n = [0]

            def moment(ch, minutes_ago, verdict, attention="none", title=None, note=None):
                n[0] += 1
                eid = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,
                                                 received_at,dedupe_key)
                             values (%s,%s,%s,'person',now()-make_interval(mins=>%s),now(),now(),%s)
                             returning id""", tenant, site, cams[ch], minutes_ago, f"rc-{n[0]}")[0]
                r = one("select wl_review_save_moment(%s,%s,%s,1,%s,%s,%s,'{}')",
                        site, [eid], verdict, attention, title, note)[0]
                assert r["ok"], r
                return r["moment_id"]

            moment("2", 300, "false_alarm")
            moment("2", 200, "false_alarm")
            moment("1", 100, "real", "high", "Person at the armory after closing",
                   "One person stood at the armory door for two minutes.")
            moment("2", 20, "real")
            moment("1", 60 * 30, "real")                  # 30 hours ago: patterns only, not recent
            hour = one("select date_trunc('hour', now()) - interval '1 hour'")[0]
            one("select wl_review_save_hour(%s,%s,'Quiet hour; two people at reception.','{}','{}')", site, hour)

            ctx = one("select wl_review_event_context(%s)", site)[0]
            rm = ctx["recent_moments"]
            step([m["verdict"] for m in rm] == ["real", "real", "false_alarm", "false_alarm"],
                 "a run sees the last 6 hours of verdicts, newest first", json.dumps([m["verdict"] for m in rm]))
            step(rm[1]["attention"] == "high" and rm[1]["title"] == "Person at the armory after closing"
                 and rm[1]["camera"] == "Armory (ch 1)",
                 "earlier attention items come with their camera and owner text", json.dumps(rm[1]))
            step([h["summary"] for h in ctx["hour_reviews"]] == ["Quiet hour; two people at reception."],
                 "a run sees the hourly review's summaries", json.dumps(ctx["hour_reviews"]))
            pat = {p["camera"]: p for p in ctx["camera_patterns"]}
            step(pat.get("Reception (ch 2)", {}).get("false_alarm") == 2 and pat["Reception (ch 2)"]["real"] == 1
                 and pat["Reception (ch 2)"]["last_verdict"] == "real"
                 and pat.get("Armory (ch 1)", {}).get("real") == 2 and pat["Armory (ch 1)"]["attention_items"] == 1,
                 "camera patterns cover 7 days per camera", json.dumps(pat))

            hctx = one("select wl_review_event_context(%s, now()-interval '110 minutes', now()-interval '90 minutes')",
                       site)[0]
            step([m["title"] for m in hctx["recent_moments"]] == ["Person at the armory after closing"],
                 "the hourly review's window holds only that window's verdicts")

            s1 = one("select wl_review_save_note(%s,'Night guard patrols every camera 22:00-06:00; normal.')", site)[0]
            s2 = one("select wl_review_save_note(%s,'False alarms from car headlights after 18:30.',%s,null,3)",
                     site, cams["2"])[0]
            notes = one("select wl_review_event_context(%s)", site)[0]["notes"]
            step(s1["ok"] and s2["ok"] and len(notes) == 2
                 and {x["camera"] for x in notes} == {None, "Reception (ch 2)"},
                 "a run carries notes forward, site-wide or for one camera", json.dumps(notes))

            s3 = one("select wl_review_save_note(%s,'Night guard patrols every camera 21:00-07:00; normal.',null,%s)",
                     site, s1["note_id"])[0]
            notes = one("select wl_review_event_context(%s)", site)[0]["notes"]
            step(s3["replaced"] == s1["note_id"] and len(notes) == 2
                 and any("21:00-07:00" in x["note"] for x in notes) and not any("22:00" in x["note"] for x in notes),
                 "a later run replaces a note that changed", json.dumps(notes))
            r = one("select wl_review_save_note(%s,null,null,%s)", site, s2["note_id"])[0]
            notes = one("select wl_review_event_context(%s)", site)[0]["notes"]
            step(r == {"ok": True, "retired": s2["note_id"]} and [x["note_id"] for x in notes] == [s3["note_id"]],
                 "a run retires a note that no longer holds", json.dumps(r))
            bad = err("select wl_review_save_note(%s,null,null,%s)", site, s2["note_id"])
            step("not an active note" in bad, "a retired note cannot be retired again", bad)

            cur.execute("update event_review_notes set expires_at=now()-interval '1 minute' where id=%s", (s3["note_id"],))
            step(one("select wl_review_event_context(%s)", site)[0]["notes"] == [], "expired notes are gone")

            bad = err("select wl_review_save_note(%s,'Gate is busy at 09:00.',%s)", site, cam_b)
            step("not at this site" in bad, "a camera of another site is refused", bad)
            for i in range(25):
                one("select wl_review_save_note(%s,%s)", site, f"Pattern number {i}.")
            bad = err("select wl_review_save_note(%s,'One more pattern.')", site)
            step("25 active notes" in bad, "at most 25 active notes per site", bad)

            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,false)
                           on conflict (site_id) do update set external_egress_allowed=false""", (site_b,))
            bad = err("select wl_review_event_context(%s)", site_b)
            step("not allowed external" in bad, "a site without external review is refused", bad)
            _, denied = as_auth(owner, "select wl_review_event_context(%s)", site)
            _, denied2 = as_auth(owner, "select wl_review_save_note(%s,'x x x')", site)
            step("permission denied" in denied and "permission denied" in denied2,
                 "customers cannot call the context or note functions", denied)
            if one("select exists(select 1 from pg_roles where rolname='watchlog_reviewer')")[0]:
                step(one("""select has_function_privilege('watchlog_reviewer',
                              'public.wl_review_event_context(uuid,timestamptz,timestamptz)','execute')
                              and has_function_privilege('watchlog_reviewer',
                              'public.wl_review_save_note(uuid,text,uuid,bigint,integer)','execute')""")[0],
                     "the reviewer role may call both")
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
