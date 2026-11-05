#!/usr/bin/env python3
"""Custom counts that could not be confirmed (0192): real Postgres.

Self-contained and rolled back. Proves:
- an hour saved with value null is served as not confirmed and never added in; the day total is the
  sum of confirmed hours, and null while no hour was confirmed;
- the daily compile accepts null for a day with no confirmed hour and still refuses non-numbers;
- the migration's data step turns saved zeros whose note says "not confirmed" into null, and leaves
  real zeros and real counts alone.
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
    data_sql = (ROOT / "supabase/migrations/0192_unconfirmed_metrics.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: unconfirmed zeros become null."):]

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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'unconf@watchlog.test') returning id")[0]
            boot, msg = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", "Unconf Co", "Unconf Site")
            assert boot, msg
            tenant = boot[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            cam = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                         values (%s,%s,'1','Reception Main Entrance',true) returning id""", tenant, site)[0]
            cur.execute("""insert into site_review_metrics(tenant_id,site_id,key,label,instruction,camera_ids)
                           values (%s,%s,'people_entered','People entered the office','In.',%s),
                                  (%s,%s,'people_left','People left the office','Out.',%s)""",
                        (tenant, site, [cam], tenant, site, [cam]))
            day = "2026-11-04"

            def hour(h, entered, left, e_note="", l_note=""):
                hs = one("select (%s::date + make_interval(hours=>%s)) at time zone 'Asia/Karachi'", day, h)[0]
                one("select wl_review_save_hour(%s,%s,%s,%s::jsonb,%s::bigint[])", site, hs, "Hour.",
                    json.dumps({"metrics": [{"key": "people_entered", "value": entered, "note": e_note},
                                            {"key": "people_left", "value": left, "note": l_note}]}), [])

            def metrics():
                occ, msg = as_auth(uid, "select wl_my_room_occupancy(%s,%s::date)", site, day)
                return {x["key"]: x for x in ((occ[0] if occ else {}) or {}).get("metrics", [])}, msg

            hour(9, None, None)
            hour(10, 3, None)
            hour(11, None, None)
            m, msg = metrics()
            e, l = m.get("people_entered", {}), m.get("people_left", {})
            step(e.get("total") == 3 and e.get("confirmed_hours") == 1
                 and e.get("hours") == {"9": None, "10": 3, "11": None},
                 "unconfirmed hours are kept as not confirmed and never added in", msg or json.dumps(e))
            step(l.get("total") is None and l.get("confirmed_hours") == 0
                 and l.get("hours") == {"9": None, "10": None, "11": None},
                 "with no confirmed hour the day total is not confirmed, not zero", json.dumps(l))

            totals = [{"key": "people_entered", "label": "People entered the office", "value": 3, "note": "10 am only."},
                      {"key": "people_left", "label": "People left the office", "value": None, "note": "Not confirmed."}]
            pub = one("select wl_review_publish_day(%s,%s::date,%s,'[]'::jsonb,'[]'::jsonb,%s::jsonb)",
                      site, day, "A day.", json.dumps(totals))[0]
            stored = one("select payload->'custom_metrics' from report_snapshots where id=%s", pub["report_id"])[0]
            step(pub["ok"] and stored == totals, "the daily compile accepts not confirmed for a day total",
                 json.dumps(stored))
            step("numeric value" in err("select wl_review_publish_day(%s,%s::date,'x','[]'::jsonb,'[]'::jsonb,%s::jsonb)",
                                        site, day, json.dumps([{"key": "people_left", "label": "x", "value": "none"}])),
                 "a non-numeric day total is still refused")

            # The migration's data step, run again on fresh rows.
            hour(14, 0, 0, "No entry could be confirmed; the doorway is partly obscured.",
                 "Clear view of the door all hour; nobody went out.")
            hour(15, 2, 0, "Two entries seen.", "Direction unclear for one person near the door.")
            cur.execute("update report_snapshots set payload = payload || jsonb_build_object('custom_metrics', %s::jsonb) "
                        "where id=%s",
                        (json.dumps([{"key": "people_entered", "label": "x", "value": 0,
                                      "note": "zero confirmed crossings, direction was unclear"},
                                     {"key": "people_left", "label": "y", "value": 0, "note": "Nobody went out."}]),
                         pub["report_id"]))
            cur.execute(data_sql)
            m, msg = metrics()
            he, hl = m["people_entered"]["hours"], m["people_left"]["hours"]
            step("14" in he and he["14"] is None and he["15"] == 2 and hl["14"] == 0 and "15" in hl and hl["15"] is None,
                 "saved zeros noted as not confirmed become not confirmed; real zeros and counts stay",
                 msg or json.dumps([he, hl]))
            stored = one("select payload->'custom_metrics' from report_snapshots where id=%s", pub["report_id"])[0]
            step([x["value"] for x in stored] == [None, 0], "published day totals are corrected the same way",
                 json.dumps(stored))
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
