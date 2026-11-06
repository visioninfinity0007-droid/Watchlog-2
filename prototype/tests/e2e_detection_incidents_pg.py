#!/usr/bin/env python3
"""Incidents from detections (0186): real Postgres.

Self-contained and rolled back. Proves:
- working hours in site time, day and overnight shifts; restricted cameras by purpose or name;
- a new site starts from now, never from its backlog;
- in working hours a person at the armory is an event, not an incident;
- after hours: a person at a restricted camera is a critical incident, elsewhere an attention one;
  motion and unmonitored cameras raise none; object removal raises one at any time;
- detections continuing on the same camera extend its incident; 15 quiet minutes end it;
- the incidents are in the owner's Attention feed;
- the minute-level review dismisses an incident it judges a false alarm, makes one critical when
  it rates the moment high, and a reviewed crowd above the site's threshold is an incident;
- the minute job runs for every site unless it switched detection incidents off (0188).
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
                finally:
                    cur.execute("reset role")
                    cur.execute("release savepoint auth_sp")
                return row

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                        "incidents@watchlog.test")[0]
            tenant = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Incidents Co", "Incidents Site")[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""", (site,))
            prefs = {"priority_alerts": ["restricted_area_activity", "after_hours_presence"], "crowd_min": 5}
            cur.execute("""insert into site_business_context (site_id, tenant_id, open_time, close_time, overnight,
                                                              working_days, notification_prefs)
                           values (%s,%s,'08:00','19:00',false,'{1,2,3,4,5}',%s::jsonb)
                           on conflict (site_id) do update set open_time='08:00', close_time='19:00', overnight=false,
                             working_days='{1,2,3,4,5}', notification_prefs=excluded.notification_prefs""",
                        (site, tenant, json.dumps(prefs)))
            one("""insert into public.agents(tenant_id,site_id,agent_key_hash,hostname,platform,agent_version,
                                              device_driver,last_seen_at)
                   values (%s,%s,'x','agent-i','windows','5.1.11','dahua',now()) returning id""", tenant, site)
            cams = {}
            for ch, name, configured in (("1", "Armory", True), ("2", "Reception", True), ("3", "Spare", False)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,%s) returning id""", tenant, site, ch, name, configured)[0]

            # --- hours and restricted cameras ----------------------------------------------------
            def inh(local):
                return one("select wl_site_in_hours(%s, (%s::timestamp at time zone 'Asia/Karachi'))", site, local)[0]
            step(inh("2026-11-03 10:00") and not inh("2026-11-03 19:30") and not inh("2026-11-01 10:00"),
                 "working hours: Tuesday 10:00 in, 19:30 out, Sunday out")
            cur.execute("update site_business_context set open_time='18:00', close_time='02:00', overnight=true where site_id=%s",
                        (site,))
            step(inh("2026-11-03 23:00") and inh("2026-11-04 01:30") and not inh("2026-11-03 03:00")
                 and inh("2026-11-07 01:00") and not inh("2026-11-09 01:00"),
                 "overnight shift: the small hours belong to the working day that opened them (Sat 01:00 in, Mon 01:00 out)")
            step(one("select wl_camera_is_restricted(%s)", cams["1"])[0]
                 and not one("select wl_camera_is_restricted(%s)", cams["2"])[0],
                 "Armory is restricted by its name, Reception is not")

            def hours(all_day: bool):
                if all_day:
                    cur.execute("""update site_business_context set open_time='00:00', close_time='23:59:59',
                                   overnight=false, working_days='{1,2,3,4,5,6,7}' where site_id=%s""", (site,))
                else:
                    cur.execute("update site_business_context set working_days='{}' where site_id=%s", (site,))

            n = [0]

            def ev(etype, minutes_ago, ch):
                n[0] += 1
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,
                                                  received_at,dedupe_key)
                              values (%s,%s,%s,%s,now()-make_interval(secs=>%s),now(),now(),%s) returning id""",
                           tenant, site, cams[ch], etype, int(minutes_ago * 60), f"di-{n[0]}")[0]

            def raise_():
                return one("select wl_raise_detection_incidents(%s)", site)[0]

            def incidents():
                return {r[0]: r[1:] for r in cur.execute(
                    """select incident_type || ':' || coalesce(c.name,''), severity, status, lifecycle_state,
                              (detail->>'detections')::int, i.id
                         from operations_incidents i left join cameras c on c.id = i.camera_id
                        where i.site_id=%s""", (site,)).fetchall()}

            ev("person", 30, "1")                           # backlog before the first pass
            first = raise_()
            step(first["groups"] == 0 and not incidents(), "a new site starts from now, not from its backlog",
                 json.dumps(first))

            hours(all_day=True)
            ev("person", 2, "1")
            raise_()
            step(not incidents(), "in working hours a person at the armory is an event, not an incident")

            hours(all_day=False)
            a1 = ev("person", 3, "1")
            a2 = ev("person", 2, "1")
            r1 = ev("person", 2, "2")
            ev("motion", 2, "2")
            ev("person", 2, "3")
            o1 = ev("object_removed", 1, "2")
            raise_()
            got = incidents()
            step(set(got) == {"restricted_area_activity:Armory", "after_hours_presence:Reception",
                              "object_removed:Reception"},
                 "after hours: restricted area, after-hours presence and object removal; motion and unmonitored none",
                 json.dumps({k: v[:4] for k, v in got.items()}))
            step(got.get("restricted_area_activity:Armory", ("",))[0] == "critical"
                 and got.get("after_hours_presence:Reception", ("",))[0] == "attention"
                 and got.get("restricted_area_activity:Armory", (0,) * 4)[3] == 2,
                 "the armory incident is critical and holds both detections")

            ev("person", 0.5, "1")
            raise_()
            got = incidents()
            step(len(got) == 3 and got["restricted_area_activity:Armory"][3] == 3,
                 "a further detection on the same camera extends its incident", json.dumps(got["restricted_area_activity:Armory"]))

            # 0202: nothing reaches the owner before the review has looked at it.
            feed = as_auth(owner, "select wl_notifications(%s)", site)[0]
            titles = sorted(x["title"] for x in feed if x["kind"] == "incident")
            statuses = sorted({v[1] for v in incidents().values()})
            step(titles == [] and statuses == ["candidate"],
                 "before the review the incidents are being checked, not in Attention", json.dumps([titles, statuses]))

            # --- the review closes the loop ------------------------------------------------------
            fa = one("select wl_review_save_moment(%s,%s,'false_alarm',0,'none',null,null,'{}')", site, [r1])[0]
            got = incidents()
            step(fa["incidents_dismissed"] == 1 and got["after_hours_presence:Reception"][1] == "dismissed",
                 "a moment judged a false alarm dismisses the incident it opened", json.dumps(fa))
            one("""select wl_review_save_moment(%s,%s,'real',1,'high','Item taken from reception',
                   'A person carried a box out of reception after closing.','{}')""", site, [o1])
            step(incidents()["object_removed:Reception"][0] == "critical",
                 "a moment rated high makes its incident critical")
            feed = as_auth(owner, "select wl_notifications(%s)", site)[0]
            titles = sorted(x["title"] for x in feed if x["kind"] == "incident")
            # 0205: the incident carries the review's own title.
            step(titles == ["Item taken from reception"], "the review opens it into the owner's Attention feed, in the review's words", json.dumps([titles, {k: v[:3] for k, v in incidents().items()}]))
            c1 = ev("person", 0.2, "2")
            # 0200: a crowd is an incident only when the review rates it medium or high.
            one("select wl_review_save_moment(%s,%s,'real',6,'medium','Crowd at reception','Six people gathered at reception.','{}')", site, [c1])
            got = incidents()
            step(got.get("crowd:Reception", ("",))[0] == "attention",
                 "a reviewed crowd above the site's threshold is an incident", json.dumps(sorted(got)))

            cur.execute("""update operations_incidents set last_activity_at=now()-interval '20 minutes'
                           where site_id=%s and incident_type='restricted_area_activity'""", (site,))
            ended = raise_()
            step(ended["ended"] >= 1 and incidents()["restricted_area_activity:Armory"][2] == "ended",
                 "15 quiet minutes end an incident", json.dumps(ended))
            ev("person", 0.1, "1")
            raise_()
            step(sum(1 for k in (r[0] for r in cur.execute(
                "select incident_type from operations_incidents where site_id=%s", (site,)).fetchall())
                if k == "restricted_area_activity") == 2,
                 "a person at the armory after it ended opens a new incident")
            # The minute job: on by default (0188); a site can set detection_incidents = 'off'.
            def count():
                return one("select count(*) from operations_incidents where site_id=%s", site)[0]
            before = count()
            cur.execute("""update operations_incidents set last_activity_at=now()-interval '20 minutes'
                           where site_id=%s and lifecycle_state='active'""", (site,))
            raise_()                                   # end everything open, so a new one is visible
            cur.execute("""update site_business_context
                              set notification_prefs = notification_prefs || '{"detection_incidents":"off"}'
                            where site_id=%s""", (site,))
            ev("person", 0.05, "2")
            one("select wl_raise_all_detection_incidents()")
            step(count() == before, "the minute job leaves a site alone when it is switched off")
            cur.execute("""update site_business_context
                              set notification_prefs = notification_prefs - 'detection_incidents'
                            where site_id=%s""", (site,))
            one("select wl_raise_all_detection_incidents()")
            step(count() == before + 1, "by default (no setting) the minute job raises the site's incidents")
            _ = (a1, a2)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
