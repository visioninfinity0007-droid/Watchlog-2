#!/usr/bin/env python3
"""Owners see the hourly highlights (0195): real Postgres.

Self-contained and rolled back. Proves:
- the owner reads each reviewed hour of a local day, latest first, with the summary, what was seen in
  each area and the items to check (most urgent first), areas named by the camera's current name;
- nothing from a recorder input that is not a monitored camera, or from a privacy-excluded camera;
- text that fails the owner wording check is not shown;
- another account cannot read the site's highlights;
- the reviewer cannot save an hour that says picture, image or stills;
- the migration's data step rewrites picture/image as view in saved hourly text.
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
    data_sql = (ROOT / "supabase/migrations/0195_hour_highlights.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: saved hourly text says view, not picture or image."):]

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

            owner, tenant, site = new_tenant("hours@watchlog.test", "Hours Site")
            other, _, _ = new_tenant("hours-other@watchlog.test", "Other Site")
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            for ch, name, configured, private in (("1", "Reception", True, False), ("3", "Armory Gate", True, False),
                                                  ("5", "Armory", False, False), ("9", "Prayer Room", True, True)):
                cid = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                             values (%s,%s,%s,%s,%s) returning id""", tenant, site, ch, name, configured)[0]
                cur.execute("update cameras set image_review_excluded=%s where id=%s", (private, cid))
            day = "2026-11-04"

            def hs(h):
                return one("select (%s::date + make_interval(hours=>%s)) at time zone 'Asia/Karachi'", day, h)[0]

            def save(h, summary, review):
                return err("select wl_review_save_hour(%s,%s,%s,%s::jsonb,%s::bigint[])",
                           site, hs(h), summary, json.dumps(review), [])

            step(save(10, "Two people at reception.", {
                "observations": [{"camera": "Front Desk (ch 1)", "time": "2026-11-04T05:12:00Z", "note": "Two people at the counter."},
                                 {"camera": "Armory (ch 5)", "time": "2026-11-04T05:20:00Z", "note": "View black."},
                                 {"camera": "Prayer Room (ch 9)", "time": "2026-11-04T05:25:00Z", "note": "One person."}],
                "attention": [{"camera": "Armory Gate (ch 3)", "time": "2026-11-04T05:30:00Z", "reason": "Glare obscures the doorway.", "severity": "low"},
                              {"camera": "Front Desk (ch 1)", "time": "2026-11-04T05:40:00Z", "reason": "Reception left unattended for 20 minutes.", "severity": "medium"},
                              {"camera": "Armory (ch 5)", "time": "2026-11-04T05:41:00Z", "reason": "Camera view black.", "severity": "low"}],
                "quality_notes": "Glare at Armory Gate."}) == "", "the reviewer saves an hour in recorder terms")
            step(save(11, "Quiet hour.", {"observations": [{"camera": "Front Desk (ch 1)", "time": "2026-11-04T06:05:00Z", "note": "Nobody at the counter."}]}) == "",
                 "a second hour is saved")
            step("recorder terms" in save(12, "Quiet.", {"observations": [{"camera": "Front Desk (ch 1)", "note": "Black picture."}]}),
                 "the reviewer cannot save an hour that says picture")
            step("recorder terms" in save(12, "38 images checked.", {}), "or images in the summary")
            step("recorder terms" in save(12, "Quiet.", {"attention": [{"camera": "Front Desk (ch 1)", "reason": "Stills were dark.", "severity": "low"}]}),
                 "or stills in an item to check")

            d, msg = as_auth(owner, "select wl_my_hour_highlights(%s,%s::date)", site, day)
            hours = ((d[0] if d else {}) or {}).get("hours") or []
            step([h["hour"] for h in hours] == [11, 10], "reviewed hours come latest first in site time", msg or json.dumps(hours)[:300])
            h10 = next((h for h in hours if h["hour"] == 10), {})
            step(h10.get("summary") == "Two people at reception."
                 and h10.get("seen") == [{"area": "Reception", "time": "10:12", "note": "Two people at the counter."}],
                 "what was seen is named by the camera's current name; unmonitored and private cameras are left out",
                 json.dumps(h10.get("seen")))
            step([(c["area"], c["severity"]) for c in h10.get("to_check") or []] == [("Reception", "medium"), ("Armory Gate", "low")],
                 "items to check come most urgent first, without unmonitored inputs", json.dumps(h10.get("to_check")))

            # Older text saved before the rule: a failing item is not shown.
            cur.execute("""update chatgpt_hourly_reviews set summary='A black picture at reception.',
                             review = jsonb_set(review, '{observations,0,note}', '"Dark image at the counter."')
                           where site_id=%s and hour_start=%s""", (site, hs(10)))
            d, _ = as_auth(owner, "select wl_my_hour_highlights(%s,%s::date)", site, day)
            h10 = next((h for h in d[0]["hours"] if h["hour"] == 10), {})
            step(h10.get("summary") is None and h10.get("seen") == [], "text that fails the owner wording check is not shown",
                 json.dumps(h10)[:300])
            cur.execute(data_sql)
            d, _ = as_auth(owner, "select wl_my_hour_highlights(%s,%s::date)", site, day)
            h10 = next((h for h in d[0]["hours"] if h["hour"] == 10), {})
            step(h10.get("summary") == "A black view at reception." and h10["seen"][0]["note"] == "Dark view at the counter.",
                 "saved hourly text is rewritten to say view", json.dumps(h10)[:300])

            _, msg = as_auth(other, "select wl_my_hour_highlights(%s,%s::date)", site, day)
            step("not authorized for this site" in msg, "another account cannot read the site's highlights", msg)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
