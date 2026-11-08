#!/usr/bin/env python3
"""Who may ask the Agent to raise the recorder's snapshot size (0216) — real Postgres.

Self-contained and rolled back. probe_view_quality stays a read any member can queue; with
raise_snapshot (Agent 5.1.13 changes the recorder's snapshot size) only an owner or admin of the
site's account, or a platform admin, may queue it; another account never.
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

            def user(email):
                return one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id", email)[0]

            owner = user("snap-owner@watchlog.test")
            ten = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Snap Co", "Snap Site")[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("""insert into recorders(tenant_id,site_id,local_key,display_name,is_configured,vendor,model)
                           values (%s,%s,gen_random_uuid(),'XVR',true,'dahua','DH-XVR1B08-I')""", (ten, site))
            viewer, admin, staff_admin, outsider = (user("snap-viewer@watchlog.test"), user("snap-admin@watchlog.test"),
                                                    user("snap-platform@watchlog.test"), user("snap-other@watchlog.test"))
            cur.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,'viewer'),(%s,%s,'admin')",
                        (viewer, ten, admin, ten))
            cur.execute("insert into platform_admins(user_id,role) values (%s,'platform_admin')", (staff_admin,))
            as_auth(outsider, "select wl_bootstrap_tenant(%s,%s)", "Other Co", "Other Site")

            q = "select wl_site_command_enqueue(%s,'probe_view_quality',%s::jsonb,'read','test')"
            raise_ = json.dumps({"raise_snapshot": True, "apply": True})

            r = as_auth(viewer, q, site, json.dumps({"apply": True}))
            step(r[0] != "ERROR", "a viewer can still queue the read-only probe", str(r))
            r = as_auth(viewer, q, site, raise_)
            step(r[0] == "ERROR" and "owner or admin" in r[1], "a viewer cannot ask to raise the snapshot size", str(r))
            r = as_auth(viewer, q, site, json.dumps({"raise_snapshot": "true"}))
            step(r[0] == "ERROR", "nor with the flag written as text", str(r))
            for who, name in ((owner, "owner"), (admin, "admin"), (staff_admin, "platform admin")):
                r = as_auth(who, q, site, raise_)
                step(r[0] != "ERROR", f"the {name} can", str(r))
            r = as_auth(outsider, q, site, raise_)
            step(r[0] == "ERROR", "another account cannot", str(r))
            cmd = one("""select params from site_commands where site_id=%s and params ? 'raise_snapshot'
                          order by created_at desc limit 1""", site)[0]
            step(cmd.get("raise_snapshot") is True and cmd.get("apply") is True,
                 "the flag reaches the Agent's command unchanged", json.dumps(cmd))
            r = as_auth(owner, "select wl_site_command_enqueue(%s,'factory_reset','{}'::jsonb,'read','test')", site)
            step(r[0] == "ERROR" and "prohibited" in r[1], "prohibited actions stay prohibited", str(r))
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
