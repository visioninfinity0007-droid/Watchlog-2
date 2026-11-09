#!/usr/bin/env python3
"""Report runner fills missed days and survives one bad site — real Postgres, rolled back.

8 Nov 2026: one site's report query ran away, the whole run aborted, and later sites lost their
7 Nov report for good because the runner only ever built "yesterday". Proves:
  * a site with every day saved builds only yesterday;
  * a site missing a day in the last three builds that day too, oldest first;
  * days before the site existed are never back-filled;
  * `on` (a chosen date) still builds exactly that date;
  * the run loop catches a failing site-day, rolls back and continues (static check).

    python prototype/tests/e2e_report_runner_catch_up_pg.py
"""
from __future__ import annotations

import os
import re
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "reporter"))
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
import daily_report  # noqa: E402

STEPS: list[bool] = []


def step(ok: bool, name: str, detail: str = "") -> None:
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def run() -> int:
    dsn = dict(host=ENV["SUPABASE_DB_HOST"], port=int(ENV.get("SUPABASE_DB_PORT", 5432)),
               user=ENV["SUPABASE_DB_USER"], password=ENV["SUPABASE_DB_PASSWORD"],
               dbname=ENV.get("SUPABASE_DB_NAME", "postgres"), connect_timeout=30, autocommit=False)
    tz = "Asia/Karachi"
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            today = cur.execute("select (now() at time zone %s)::date", (tz,)).fetchone()[0]
            d = lambda n: (today - timedelta(days=n)).isoformat()  # noqa: E731
            tid = cur.execute("insert into tenants (name) values ('runner-catch-up') returning id").fetchone()[0]

            def site(name, created_days_ago):
                return cur.execute("""insert into sites (tenant_id,name,timezone,created_at)
                                      values (%s,%s,%s, now() - make_interval(days => %s)) returning id""",
                                   (tid, name, tz, created_days_ago)).fetchone()[0]

            def saved(sid, n):
                cur.execute("""insert into report_snapshots (tenant_id,site_id,report_date,payload,payload_schema)
                               values (%s,%s,%s::date,'{}'::jsonb,'daily_intelligence.v4')""", (tid, sid, d(n)))

            full = site("all saved", 30)
            for n in (2, 3, 4):
                saved(full, n)
            got = daily_report._days_to_build(cur, full, tz, None)
            step(got == [d(1)], "every day saved -> only yesterday", str(got))

            gap = site("missed a day", 30)
            for n in (2, 4):
                saved(gap, n)
            got = daily_report._days_to_build(cur, gap, tz, None)
            step(got == [d(3), d(1)], "a missed day is built too, oldest first", str(got))

            new = site("new site", 1)
            got = daily_report._days_to_build(cur, new, tz, None)
            step(got == [d(1)], "never back-fills days before the site existed", str(got))

            got = daily_report._days_to_build(cur, gap, tz, "2026-11-07")
            step(got == ["2026-11-07"], "a chosen date builds exactly that date", str(got))

            cur.execute("savepoint lim")
            try:
                daily_report._limit_statements(cur)
                val = cur.execute("show statement_timeout").fetchone()[0]
                err = None
            except psycopg.Error as e:
                val, err = None, str(e).splitlines()[0]
            cur.execute("rollback to savepoint lim")
            step(err is None and val == "5min", "the per-statement time limit really applies", err or str(val))
        finally:
            conn.rollback()

    src = (ROOT / "reporter" / "daily_report.py").read_text(encoding="utf-8")
    body = src[src.index("def run_intelligence("):src.index("def run(")]
    step("except psycopg.Error" in body and "conn.rollback()" in body and "continue" in body,
         "a failing site-day is rolled back and the run continues")
    step("_limit_statements(cur)" in body, "the run sets the time limit before building")
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
