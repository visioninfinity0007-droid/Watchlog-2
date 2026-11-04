#!/usr/bin/env python3
"""Recent people detected (0190): real Postgres.

Self-contained and rolled back. Proves:
- the owner sees moments the review judged real with people, newest first, last 24 hours only;
- false alarms, unclear moments, moments without people and review-excluded cameras never appear;
- the recorder view the review looked at is returned for a confirmed moment, not for a false alarm;
- another account sees neither.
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

            owner, tenant, site = new_tenant("people@watchlog.test", "People Site")
            other, _, _ = new_tenant("people-other@watchlog.test", "Other Site")
            cams = {}
            for ch, name, excluded in (("1", "Reception", False), ("2", "Prayer Room", True)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,true) returning id""", tenant, site, ch, name)[0]
                cur.execute("update cameras set image_review_excluded=%s where id=%s", (excluded, cams[ch]))
            n = [0]

            def moment(ch, minutes_ago, verdict, people, frame=True):
                n[0] += 1
                eid = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                             values (%s,%s,%s,'person',now()-make_interval(mins=>%s),now(),now(),%s) returning id""",
                          tenant, site, cams[ch], minutes_ago, f"rp-{n[0]}")[0]
                if frame:
                    one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                           values (%s,%s,%s,%s,'\xffd8ffd9'::bytea,4,'image/jpeg',now()-make_interval(mins=>%s),'live_after_event')
                           returning id""", tenant, eid, site, cams[ch], minutes_ago)
                return one("""insert into event_review_moments (tenant_id,site_id,camera_id,started_at,ended_at,event_ids,verdict,people,stills_reviewed)
                              values (%s,%s,%s,now()-make_interval(mins=>%s),now()-make_interval(mins=>%s),%s,%s,%s,%s) returning id""",
                           tenant, site, cams[ch], minutes_ago, minutes_ago, [eid], verdict, people,
                           [eid] if frame else [])[0]

            m_old = moment("1", 60 * 30, "real", 1)
            m1 = moment("1", 50, "real", 2)
            m2 = moment("1", 10, "real", 1)
            fa = moment("1", 20, "false_alarm", 0)
            moment("1", 30, "unclear", 0)
            moment("1", 40, "real", 0)
            moment("2", 15, "real", 1)
            rows, msg = as_auth(owner, "select wl_my_recent_people(%s)", site)
            ids = [r["moment_id"] for r in (rows[0] if rows else [])]
            step(ids == [m2, m1], "only confirmed people from the last 24 hours, newest first", msg or json.dumps(ids))
            step(m_old not in ids and fa not in ids, "older moments and false alarms are left out")
            view, _ = as_auth(owner, "select wl_my_moment_view(%s)", m2)
            nofa, _ = as_auth(owner, "select wl_my_moment_view(%s)", fa)
            step(view and view[0]["image_b64"] and nofa[0] is None, "a confirmed moment has its recorder view; a false alarm has none")
            _, denied = as_auth(other, "select wl_my_recent_people(%s)", site)
            theirs, _ = as_auth(other, "select wl_my_moment_view(%s)", m2)
            step("not authorized" in denied and theirs[0] is None, "another account sees neither", denied)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
