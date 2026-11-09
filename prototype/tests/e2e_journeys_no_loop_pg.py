#!/usr/bin/env python3
"""Journeys never loop forever (0217) — real Postgres, rolled back.

On 8 Nov 2026 HASCO's 7 Nov report never finished: two zero-length presence episodes at the
same instant on different cameras were each other's predecessor, the recursive walk in
wl_derive_journeys never ended and filled the server disk. Proves:
  * that exact case now finishes quickly and makes one two-camera journey;
  * three cameras at one instant chain once, without duplicates;
  * an ordinary chain still makes one journey (0080 behaviour kept);
  * re-derivation is stable.

    python prototype/tests/e2e_journeys_no_loop_pg.py
"""
from __future__ import annotations

import os
import re
import sys
import time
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
    D = "2026-11-07"
    lo, hi = f"{D} 00:00+05", f"{D} 23:59+05"
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            cur.execute("set local statement_timeout = '20s'")
            cur.execute("set local temp_file_limit = '200MB'")
            tid = cur.execute("insert into tenants (name) values ('journey-loop') returning id").fetchone()[0]

            def site(name):
                return cur.execute("insert into sites (tenant_id,name,timezone) values (%s,%s,'Asia/Karachi') returning id",
                                   (tid, name)).fetchone()[0]

            def cam(sid, ch, nm):
                return cur.execute("insert into cameras (tenant_id,site_id,channel,name,purpose) values (%s,%s,%s,%s,'area') returning id",
                                   (tid, sid, ch, nm)).fetchone()[0]

            def ep(sid, c, a, b):
                cur.execute("""insert into episodes (tenant_id,site_id,camera_id,episode_type,object_class,started_at,ended_at)
                               values (%s,%s,%s,'presence','person',%s::timestamptz,%s::timestamptz)""",
                            (tid, sid, c, f"{D} {a}+05", f"{D} {b}+05"))

            def derive(sid):
                t = time.monotonic()
                try:
                    cur.execute("savepoint d")
                    n = cur.execute("select wl_derive_journeys(%s,%s::timestamptz,%s::timestamptz)", (sid, lo, hi)).fetchone()[0]
                    cur.execute("release savepoint d")
                    return n, time.monotonic() - t, None
                except psycopg.Error as e:
                    cur.execute("rollback to savepoint d")
                    return None, time.monotonic() - t, str(e).splitlines()[0]

            def paths(sid):
                return [r[0] for r in cur.execute("select camera_path from journeys where site_id=%s order by started_at, hop_count", (sid,))]

            # 1. HASCO's case: two zero-length episodes at the same instant on different cameras.
            s1 = site("same instant")
            a, b = cam(s1, "1", "Gate"), cam(s1, "2", "Yard")
            ep(s1, a, "10:00:00", "10:00:00")
            ep(s1, b, "10:00:00", "10:00:00")
            n, took, err = derive(s1)
            step(err is None and took < 10, "back-to-back zero-length episodes finish (no endless loop)",
                 err or f"{took:.2f}s")
            p = paths(s1)
            step(len(p) == 1 and sorted(p[0]) == ["Gate", "Yard"], "and make one two-camera journey", str(p))

            # 2. Three cameras at one instant, plus a repeat on the first camera.
            s2 = site("three at once")
            c1, c2, c3 = cam(s2, "1", "A"), cam(s2, "2", "B"), cam(s2, "3", "C")
            for c in (c1, c2, c3):
                ep(s2, c, "11:00:00", "11:00:00")
            ep(s2, c1, "11:00:00", "11:00:00")
            n, took, err = derive(s2)
            step(err is None and took < 10, "four episodes at one instant finish", err or f"{took:.2f}s")
            p = paths(s2)
            step(len(p) == 1 and set(p[0]) == {"A", "B", "C"}, "one journey across all three cameras", str(p))

            # 3. Ordinary chain still works.
            s3 = site("ordinary")
            r, m, d = cam(s3, "1", "Reception"), cam(s3, "2", "Admin"), cam(s3, "3", "Director")
            ep(s3, r, "09:00:00", "09:00:10")
            ep(s3, m, "09:02:00", "09:02:10")
            ep(s3, d, "09:04:00", "09:04:10")
            n, took, err = derive(s3)
            p = paths(s3)
            step(err is None and p == [["Reception", "Admin", "Director"]], "an ordinary chain is still one journey", str(p))

            # 4. Stable on re-derivation.
            before = cur.execute("select id from journeys where site_id in (%s,%s,%s) order by id", (s1, s2, s3)).fetchall()
            for s in (s1, s2, s3):
                derive(s)
            after = cur.execute("select id from journeys where site_id in (%s,%s,%s) order by id", (s1, s2, s3)).fetchall()
            step(before == after and len(after) == 3, "re-derivation keeps the same journeys", f"{len(before)} -> {len(after)}")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
