#!/usr/bin/env python3
"""The daily report uses recorder terms only (0193): real Postgres.

Self-contained and rolled back. Proves:
- the daily compile refuses a summary, highlight or action item that says picture, image or stills,
  or names how the review is done, and accepts recorder terms;
- the 6-argument compile (with custom counts) is held to the same rule;
- the migration's data step rewrites "picture(s)" as "view(s)" in compiled reports and keeps action
  item ids unchanged.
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
    data_sql = (ROOT / "supabase/migrations/0193_report_owner_wording.sql").read_text(encoding="utf-8")
    data_sql = data_sql[data_sql.index("-- Data: compiled reports from 1 Nov 2026 say view, not picture."):]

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

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'wording@watchlog.test') returning id")[0]
            cur.execute("savepoint b")
            cur.execute("select set_config('request.jwt.claims', %s, true)",
                        (json.dumps({"sub": str(uid), "role": "authenticated"}),))
            cur.execute("set local role authenticated")
            boot = one("select wl_bootstrap_tenant(%s,%s)", "Wording Co", "Wording Site")[0]
            cur.execute("reset role")
            cur.execute("release savepoint b")
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", boot["tenant_id"])[0]
            day = "2026-11-04"

            def publish(summary, highlights=(), items=(), custom=None):
                if custom is None:
                    return err("select wl_review_publish_day(%s,%s::date,%s,%s::jsonb,%s::jsonb)",
                               site, day, summary, json.dumps(list(highlights)), json.dumps(list(items)))
                return err("select wl_review_publish_day(%s,%s::date,%s,%s::jsonb,%s::jsonb,%s::jsonb)",
                           site, day, summary, json.dumps(list(highlights)), json.dumps(list(items)), json.dumps(custom))

            item = {"id": "black-camera-pictures", "title": "Restore black camera views", "priority": "high",
                    "body": "Channel 5 repeatedly showed a black view. Check camera power and cabling on site."}
            step("recorder terms" in publish("Several camera pictures were black."),
                 "a summary that says pictures is refused")
            step("recorder terms" in publish("A normal day.", ["38 images inspected."]),
                 "a highlight that says images is refused")
            step("recorder terms" in publish("A normal day.", [], [dict(item, body="Check the stills from ch 5.")]),
                 "an action item that says stills is refused")
            step("recorder terms" in publish("ChatGPT reviewed the day."),
                 "naming how the review is done is refused")
            step("recorder terms" in publish("Several camera pictures were black.", custom=[]),
                 "the compile with custom counts is held to the same rule")
            step(publish("Several camera views were black; recording was missing 1:10–1:30 PM.",
                         ["Channel 5 showed a black view."], [item]) == "",
                 "recorder terms are accepted")

            # The migration's data step on a report published before the rule.
            rid = one("select id from report_snapshots where site_id=%s and report_date=%s::date order by revision desc limit 1",
                      site, day)[0]
            cur.execute("""update report_snapshots set payload = payload || %s::jsonb where id=%s""",
                        (json.dumps({"ai_summary": "Several camera pictures were black.",
                                     "highlights": ["Channel 5 showed black pictures.", "Picture quality was poor."],
                                     "action_items": [dict(item, title="Restore black camera pictures",
                                                           body="Check the picture on site.")]}), rid))
            cur.execute(data_sql)
            p = one("select payload from report_snapshots where id=%s", rid)[0]
            a = p["action_items"][0]
            step(p["ai_summary"] == "Several camera views were black."
                 and p["highlights"] == ["Channel 5 showed black views.", "View quality was poor."]
                 and a["title"] == "Restore black camera views" and a["body"] == "Check the view on site.",
                 "compiled reports say view instead of picture", json.dumps([p["ai_summary"], p["highlights"], a]))
            step(a["id"] == "black-camera-pictures", "action item ids stay unchanged so owner feedback stays linked")
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
