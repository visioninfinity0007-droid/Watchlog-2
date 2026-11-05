#!/usr/bin/env python3
"""The hourly review looks only at cameras the site monitors (0194): real Postgres.

Self-contained and rolled back. Proves:
- stills from a configured camera reach the hourly review;
- stills from a recorder input that is switched off or not set up as a camera do not, and the review
  says how many inputs were left out and that they must not be reported as faults;
- cameras excluded from review for privacy stay excluded;
- a configured camera that is currently black is still reviewed (a real fault is not hidden).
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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'monitored@watchlog.test') returning id")[0]
            cur.execute("savepoint b")
            cur.execute("select set_config('request.jwt.claims', %s, true)",
                        (json.dumps({"sub": str(uid), "role": "authenticated"}),))
            cur.execute("set local role authenticated")
            boot = one("select wl_bootstrap_tenant(%s,%s)", "Monitored Co", "Monitored Site")[0]
            cur.execute("reset role")
            cur.execute("release savepoint b")
            tenant = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]

            cams = {}
            for ch, name, configured, private in (("1", "Reception", True, False),
                                                  ("2", "Prayer Room", True, True),
                                                  ("5", "Armory", False, False),
                                                  ("7", "Channel7", False, False),
                                                  ("8", "Black Office", True, False)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,%s) returning id""", tenant, site, ch, name, configured)[0]
                cur.execute("update cameras set image_review_excluded=%s where id=%s", (private, cams[ch]))
            hour = one("select date_trunc('hour', now()) - interval '1 hour'")[0]
            n = [0]

            def still(ch, minute):
                n[0] += 1
                eid = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                             values (%s,%s,%s,'visual_sample',%s + make_interval(mins=>%s),now(),now(),%s) returning id""",
                          tenant, site, cams[ch], hour, minute, f"mc-{n[0]}")[0]
                one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                       values (%s,%s,%s,%s,'\\xffd8ffd9'::bytea,4,'image/jpeg',%s + make_interval(mins=>%s),'periodic')
                       returning id""", tenant, eid, site, cams[ch], hour, minute)

            for ch in ("1", "2", "5", "7", "8"):
                still(ch, 5)
                still(ch, 35)
            h = one("select wl_review_hour(%s,%s)", site, hour)[0]
            seen = {}
            for s in h.get("stills") or []:
                seen[s["channel"]] = seen.get(s["channel"], 0) + 1
            step(seen.get("1") == 2, "stills from a configured camera reach the hourly review", json.dumps(seen))
            step("5" not in seen and "7" not in seen,
                 "stills from inputs that are switched off or not set up are left out", json.dumps(seen))
            step(h.get("unmonitored_inputs_excluded") == 2 and "never report them" in (h.get("unmonitored_inputs_note") or ""),
                 "the review says how many inputs were left out and not to report them as faults",
                 json.dumps([h.get("unmonitored_inputs_excluded"), h.get("unmonitored_inputs_note")]))
            step("2" not in seen and h.get("private_area_cameras_excluded") == 1,
                 "cameras excluded for privacy stay excluded")
            step(seen.get("8") == 2, "a configured camera that is black is still reviewed")
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
