#!/usr/bin/env python3
"""Attention shows one item per review note; old notes lose the camera-mapping caveat (0207): real Postgres.

Self-contained and rolled back. Proves two incidents carrying the same review note are one Attention item
(the latest), a different note stays separate, the data step removes the mapping caveat from a saved note, and
an alert without its own camera view offers the nearest view of the same camera.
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
    data_sql = (ROOT / "supabase/migrations/0207_attention_once_per_note.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: the 0203 mapping-caveat rule"):]
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(sql, *params):
                return cur.execute(sql, params or None).fetchone()

            def as_auth(uid, sql, *params):
                cur.execute("savepoint s")
                cur.execute("select set_config('request.jwt.claims', %s, true)",
                            (json.dumps({"sub": str(uid), "role": "authenticated"}),))
                cur.execute("set local role authenticated")
                row = cur.execute(sql, params or None).fetchone()
                cur.execute("reset role")
                cur.execute("release savepoint s")
                return row

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'once@watchlog.test') returning id")[0]
            boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "Once Co", "Once Site")[0]
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                         values (%s,%s,'2','Directors Office','office',true) returning id""", ten, site)[0]

            def ev(mins):
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                              values (%s,%s,%s,'person',now()-make_interval(mins=>%s),now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""",
                           ten, site, cam, mins)[0]

            def moment(eids, title, note):
                return one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,attention,title,note)
                              values (%s,%s,%s,now(),now(),%s,'real',2,'medium',%s,%s) returning id""", ten, site, cam, eids, title, note)[0]

            def incident(mins, moments, key):
                return one("""insert into operations_incidents (tenant_id,site_id,camera_id,incident_type,severity,status,occurred_at,dedupe_key,base_dedupe_key,
                                                               lifecycle_state,incident_started_at,detail)
                              values (%s,%s,%s,'after_hours_presence','attention','open',now()-make_interval(mins=>%s),%s,%s,'active',now()-make_interval(mins=>%s),
                                      jsonb_build_object('source','detection_rules','review_attention','medium','review_moments',%s::jsonb)) returning id""",
                           ten, site, cam, mins, key, key, mins, json.dumps(moments))[0]

            e1, e2, e3 = ev(20), ev(18), ev(5)
            shared = moment([e1, e2], "People in office after closing", "At 7:07 PM two people were in the Directors Office.")
            other = moment([e3], "Person at the desk late", "At 7:40 PM one person was at the desk.")
            i1 = incident(20, [shared], "a:1")
            i2 = incident(18, [shared], "a:2")
            i3 = incident(5, [other], "a:3")
            feed = [x for x in as_auth(uid, "select wl_notifications(%s)", site)[0] if x["kind"] in ("incident", "review")]
            ids = sorted(int(x["id"]) for x in feed)
            step(ids == sorted([i2, i3]), "incidents carrying the same review note are one item (the latest); another note stays",
                 json.dumps([ids, [i1, i2, i3]]))
            # Camera evidence: an alert without its own view offers the nearest view of the same camera (60 s).
            cur.execute("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at)
                           select %s,%s,%s,%s,decode('ffd8ffd9','hex'),4,'image/jpeg',device_ts from events where id=%s""", (ten, e1, site, cam, e1))
            e4 = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                        select tenant_id,site_id,camera_id,'person',device_ts+interval '30 seconds',now(),now(),gen_random_uuid()::text,'{}'::jsonb
                          from events where id=%s returning id""", e1)[0]
            shot = as_auth(uid, "select wl_portal_snapshot(%s)", e4)[0]
            far = as_auth(uid, "select wl_portal_snapshot(%s)", e3)[0]
            rows = {r["event_id"]: r for r in as_auth(uid, "select wl_incidents(1,%s,'person')", site)[0]}
            step(shot and shot["nearby"] is True and shot["event_id"] == e1 and far is None
                 and rows[e4]["has_snapshot"] is True and rows[e4]["own_snapshot"] is False and rows[e3]["has_snapshot"] is False,
                 "an alert without its own view offers the nearest view of the same camera within 60 s", json.dumps([shot and {k: shot[k] for k in ("nearby", "event_id")}, far]))
            m = one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,attention,title,note)
                       values (%s,%s,%s,now(),now(),%s,'real',1,'medium','Person present after office closing',
                               'One person stood beside the counter after closing; the physical camera-area assignment is not confirmed. Check the access log.') returning id""",
                    ten, site, cam, [e3])[0]
            cur.execute(data_sql)
            note = one("select note from event_review_moments where id=%s", m)[0]
            step(note == "One person stood beside the counter after closing. Check the access log.",
                 "the data step removes the mapping caveat and keeps the rest", note)
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
