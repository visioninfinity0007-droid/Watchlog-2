#!/usr/bin/env python3
"""Event review (0184): real Postgres.

Self-contained and rolled back. Real detections are reviewed within minutes instead of once an
hour. Proves:
- only real detections on monitored cameras wait for review (no samples, tamper, unmonitored);
- they come back as moments (one camera, gaps under 2 minutes), each with the recorder frames to
  open: the detection's own, else one within 3 minutes;
- a saved verdict takes its detections off the queue; saving again is already_reviewed;
- a medium/high moment needs owner text, which may not mention images or how the review works;
- such a moment is an Attention item for the site's people at once, and can be marked read;
- customers cannot call the reviewer functions.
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

            def err(sql, *params):
                cur.execute("savepoint e_sp")
                try:
                    cur.execute(sql, params or None)
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint e_sp")
                    return str(exc).splitlines()[0]
                cur.execute("release savepoint e_sp")
                return ""

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                        "events@watchlog.test")[0]
            boot, msg = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Events Co", "Events Site")
            assert boot, msg
            tenant = boot[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""", (site,))
            one("""insert into public.agents(tenant_id,site_id,agent_key_hash,hostname,platform,agent_version,
                                              device_driver,last_seen_at)
                   values (%s,%s,'x','agent-e','windows','5.1.11','dahua',now()) returning id""", tenant, site)
            cams = {}
            for ch, name, configured in (("1", "Armory", True), ("2", "Reception", True), ("3", "Spare", False)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,%s) returning id""", tenant, site, ch, name, configured)[0]

            n = [0]

            def ev(etype, minutes_ago, ch, frame=None):
                n[0] += 1
                eid = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,
                                                 received_at,dedupe_key)
                             values (%s,%s,%s,%s,now()-make_interval(secs=>%s),now(),now()-make_interval(secs=>%s),%s)
                             returning id""", tenant, site, cams[ch], etype, minutes_ago * 60, minutes_ago * 60,
                          f"er-{n[0]}")[0]
                if frame:
                    one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,
                                                  captured_at,capture_source)
                           values (%s,%s,%s,%s,'\\xffd8ffd9'::bytea,4,'image/jpeg',
                                   now()-make_interval(secs=>%s),%s) returning id""",
                        tenant, eid, site, cams[ch], int(minutes_ago * 60) - 5, frame)
                return eid

            p1 = ev("person", 10, "1", frame="live_after_event")
            p2 = ev("person", 9, "1")
            m1 = ev("motion", 3, "2")
            sample = ev("visual_sample", 2.5, "2", frame="periodic")   # the frame near the motion
            ev("tamper", 8, "1")
            ev("person", 4, "3", frame="live_after_event")              # unmonitored camera

            sites = one("select wl_review_event_sites()")[0]
            mine = next((s for s in sites if s["site_id"] == str(site)), None)
            step(mine is not None and mine["pending_detections"] == 3,
                 "the site is listed with its 3 waiting detections", json.dumps(mine))

            pend = one("select wl_review_pending_events(%s)", site)[0]
            moments = pend["moments"]
            by_cam = {m["camera"]: m for m in moments}
            step(pend["pending_moments"] == 2 and set(by_cam) == {"Armory (ch 1)", "Reception (ch 2)"},
                 "detections come back as two moments, one per camera", json.dumps(list(by_cam)))
            arm = by_cam.get("Armory (ch 1)", {})
            step(arm.get("event_ids") == [p1, p2] and arm.get("detections") == {"person": 2},
                 "the two people a minute apart are one moment; tamper and samples are not in it",
                 json.dumps(arm))
            step(arm.get("frames") == [p1], "a moment offers the detection's own frame", json.dumps(arm.get("frames")))
            rec = by_cam.get("Reception (ch 2)", {})
            step(rec.get("event_ids") == [m1] and rec.get("frames") == [sample],
                 "a detection without a frame offers the nearest one within 3 minutes", json.dumps(rec))

            bad = err("select wl_review_save_moment(%s,%s,'real',1,'high','Person seen','Seen in the image.',%s)",
                      site, [p1, p2], [p1])
            step("owner text" in bad, "owner text may not mention images", bad)
            bad = err("select wl_review_save_moment(%s,%s,'real',1,'medium',null,null,%s)", site, [p1, p2], [p1])
            step("needs a title and a note" in bad, "medium or high attention needs owner text", bad)

            saved = one("""select wl_review_save_moment(%s,%s,'real',1,'high','Person at the armory',
                           'One person was at the armory door for about a minute.',%s)""", site, [p1, p2], [p1])[0]
            step(saved["ok"] and saved["detections"] == 2 and saved["attention_item"],
                 "the verdict is saved for both detections", json.dumps(saved))
            again = one("select wl_review_save_moment(%s,%s,'real',1,'none',null,null,'{}')", site, [p1, p2])[0]
            step(again == {"ok": False, "reason": "already_reviewed"}, "saving again is already_reviewed",
                 json.dumps(again))
            calm = one("select wl_review_save_moment(%s,%s,'false_alarm',0,'none',null,null,%s)",
                       site, [m1], [sample])[0]
            step(calm["ok"] and not calm["attention_item"], "a false alarm is saved without an Attention item")

            pend = one("select wl_review_pending_events(%s)", site)[0]
            step(pend["pending_moments"] == 0, "reviewed detections leave the queue", json.dumps(pend["moments"]))
            step(not any(s["site_id"] == str(site) for s in one("select wl_review_event_sites()")[0]),
                 "a site with nothing waiting is not listed")

            feed, msg = as_auth(owner, "select wl_notifications(%s)", site)
            items = [x for x in (feed[0] if feed else []) if x["kind"] == "review"]
            step(len(items) == 1 and items[0]["severity"] == "critical"
                 and items[0]["title"] == "Person at the armory" and items[0]["read"] is False,
                 "the moment needing attention is an urgent Attention item at once", json.dumps(items) or msg)
            ok, msg = as_auth(owner, "select wl_notification_mark_read('review',%s)", str(saved["moment_id"]))
            feed, _ = as_auth(owner, "select wl_notifications(%s)", site)
            step(ok and [x["read"] for x in feed[0] if x["kind"] == "review"] == [True],
                 "the owner can mark it read", msg)
            _, denied = as_auth(owner, "select wl_review_save_moment(%s,%s,'real',0,'none',null,null,'{}')", site, [m1])
            step("permission denied" in denied, "customers cannot call the reviewer functions", denied)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
