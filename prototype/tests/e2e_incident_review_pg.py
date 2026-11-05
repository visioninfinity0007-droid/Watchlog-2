#!/usr/bin/env python3
"""Attention opens the exact item; an incident shows what the review saw (0199): real Postgres.

Self-contained and rolled back. Proves:
- an Attention incident links to itself and reads in customer words; a reviewed moment links to ?moment=;
- wl_my_incident_review returns the incident's reviewed moments (title/note, verdict, people, view flag)
  and how the review settled it; failing owner wording is not returned;
- wl_my_moment_detail returns a moment and the incident it belongs to;
- another account cannot read either.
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
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint s")
                    return None, str(exc).splitlines()[0]
                cur.execute("reset role")
                cur.execute("release savepoint s")
                return row, ""

            def tenant(email, name):
                uid = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id", email)[0]
                boot, msg = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", name + " Co", name)
                assert boot, msg
                t = boot[0]["tenant_id"]
                return uid, t, one("select id from sites where tenant_id=%s order by created_at limit 1", t)[0]

            owner, ten, site = tenant("review-owner@watchlog.test", "Review Site")
            other, _, _ = tenant("review-other@watchlog.test", "Other Review Site")
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                         values (%s,%s,'1','Reception',true) returning id""", ten, site)[0]
            evs = [one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                          values (%s,%s,%s,'person',now()-make_interval(mins=>%s),now(),now(),%s,'{}'::jsonb) returning id""",
                       ten, site, cam, m, f"rv-{m}")[0] for m in (30, 20)]
            snap_ev = evs[0]
            one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                   values (%s,%s,%s,%s,'\\xffd8ffd9'::bytea,4,'image/jpeg',now()-interval '30 minutes','live_after_event') returning id""",
                ten, snap_ev, site, cam)
            inc = one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,dedupe_key,
                                                         base_dedupe_key,lifecycle_state,incident_started_at,detail)
                         values (%s,%s,%s,'after_hours_presence','attention','open',now()-interval '30 minutes','rv:1','rv','report_ready',
                                 now()-interval '30 minutes',
                                 jsonb_build_object('source','detection_rules','event_ids',jsonb_build_array(%s::bigint,%s::bigint),
                                                    'review_attention','medium')) returning id""",
                      ten, site, cam, evs[0], evs[1])[0]
            m_low = one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,attention,stills_reviewed)
                           values (%s,%s,%s,now()-interval '30 minutes',now()-interval '30 minutes',%s,'real',1,'low',%s) returning id""",
                        ten, site, cam, [evs[0]], [snap_ev])[0]
            m_med = one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,attention,title,note)
                           values (%s,%s,%s,now()-interval '20 minutes',now()-interval '20 minutes',%s,'real',2,'medium',
                                   'People at reception after closing','Two people stood at the counter after closing.') returning id""",
                        ten, site, cam, [evs[1]])[0]

            feed, msg = as_auth(owner, "select wl_notifications(%s,50)", site)
            items = (feed or [[]])[0] or []
            i_item = next((x for x in items if x["kind"] == "incident"), {})
            r_item = next((x for x in items if x["kind"] == "review"), {})
            step(i_item.get("href", "").endswith(f"&incident={inc}"), "an incident links to itself", i_item.get("href", msg))
            step(i_item.get("title") == "Someone on site after hours" and i_item.get("body") == "Seen at Reception after working hours.",
                 "it reads in customer words", json.dumps([i_item.get("title"), i_item.get("body")]))
            step(r_item.get("href", "").endswith(f"&moment={m_med}"), "a reviewed moment links to itself", r_item.get("href", ""))

            rv, msg = as_auth(owner, "select wl_my_incident_review(%s)", inc)
            rv = (rv or [{}])[0] or {}
            ms = rv.get("moments") or []
            step([m["id"] for m in ms] == [m_med, m_low], "the incident's reviewed moments, latest first", msg or json.dumps([m.get("id") for m in ms]))
            step(rv.get("settled") == "medium" and ms[0]["title"] == "People at reception after closing" and ms[0]["people"] == 2,
                 "with the review's title, people and how it settled the incident")
            step(ms[1]["has_view"] is True and ms[0]["has_view"] is False, "it says which moment has a camera view")
            cur.execute("update event_review_moments set note='Dark picture at reception.' where id=%s", (m_med,))
            rv, _ = as_auth(owner, "select wl_my_incident_review(%s)", inc)
            step(rv[0]["moments"][0]["note"] is None, "text that fails the owner wording check is not returned")
            view, _ = as_auth(owner, "select wl_my_moment_view(%s)", m_low)
            step(view and view[0] and view[0].get("image_b64"), "the camera view of the reviewed moment can be shown")

            md, msg = as_auth(owner, "select wl_my_moment_detail(%s)", m_med)
            step(md and md[0]["incident_id"] == inc, "a moment knows the incident it belongs to", msg)

            _, e1 = as_auth(other, "select wl_my_incident_review(%s)", inc)
            _, e2 = as_auth(other, "select wl_my_moment_detail(%s)", m_med)
            step("not authorized" in e1 and "not authorized" in e2, "another account cannot read them", e1 + " / " + e2)
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
