#!/usr/bin/env python3
"""Saved reports and hourly text say what is true now, in the owner's words (0203): real Postgres.

Self-contained and rolled back. Runs the migration's data step on seeded rows and proves mapping caveats,
"labelled", "configured" and "PKT" go; switched-off inputs (Channel 5/7/8) leave summaries, highlights and
action items; "Armory (ch 6)" gets the camera's name; the useful part of each sentence stays.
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
    sql = (ROOT / "supabase/migrations/0203_saved_text_owner_words.sql").read_text(encoding="utf-8")
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(q, *p):
                return cur.execute(q, p or None).fetchone()

            uid = one("insert into auth.users(id,email) values (gen_random_uuid(),'words@watchlog.test') returning id")[0]
            cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": str(uid), "role": "authenticated"}),))
            cur.execute("set local role authenticated")
            boot = one("select wl_bootstrap_tenant(%s,%s)", "Words Co", "Words Site")[0]
            cur.execute("reset role")
            ten = boot["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            hs = one("select date_trunc('hour', now()) - interval '3 hours'")[0]
            review = {"observations": [{"camera": "Reception (ch 1)", "note": "Two people in the views labelled reception."}],
                      "attention": [{"camera": "Site cameras", "reason": "Physical camera-area mapping is unconfirmed, limiting conclusions.", "severity": "low"},
                                    {"camera": "Armory Gate (ch 3)", "reason": "Doorway glare at Armory Gate.", "severity": "low"}],
                      "quality_notes": "Glare."}
            rid = one("""insert into chatgpt_hourly_reviews (tenant_id,site_id,hour_start,summary,review,stills_reviewed)
                         values (%s,%s,%s,%s,%s::jsonb,'{}') returning id""", ten, site, hs,
                      "After closing, people were present in recorder-labelled reception and Directors Office views; the physical area mapping is unconfirmed. "
                      "From 01:00 PKT the view was dark during the configured closing time.", json.dumps(review))[0]
            payload = {"ai_summary": "People were seen in several named views. Armory, Channel 5, Channel7 and Channel8 had black views; glare affected Armory Gate. Late visitors at Reception.",
                       "highlights": ["Channel 5 (ch 5) repeatedly showed black views.", "Busy around noon."],
                       "action_items": [{"id": "black", "title": "Restore black camera views", "body": "Channel 5 (ch 5), Channel7 (ch 7) and Channel8 (ch 8) repeatedly showed black views."},
                                        {"id": "dark", "title": "Improve the dark view", "body": "Armory (ch 6) showed a dark view in the morning."}]}
            sid = one("""insert into report_snapshots (tenant_id,site_id,report_date,payload,payload_schema) values (%s,%s,current_date-1,%s::jsonb,'daily_intelligence.v4') returning id""",
                      ten, site, json.dumps(payload))[0]
            cur.execute(sql)
            summ, rv = one("select summary, review from chatgpt_hourly_reviews where id=%s", rid)
            step(summ == "After closing, people were present in reception and Directors Office views. From 01:00 the view was dark during the closing time.",
                 "the useful part stays; mapping caveat, recorder-labelled, configured and PKT go", summ)
            step(rv["observations"][0]["note"] == "Two people in the views of reception.", "views labelled X -> views of X", rv["observations"][0]["note"])
            step([a["camera"] for a in rv["attention"]] == ["Armory Gate (ch 3)"], "an attention item about the mapping is dropped", json.dumps(rv["attention"]))
            p = one("select payload from report_snapshots where id=%s", sid)[0]
            step(p["ai_summary"] == "People were seen in several named views. Late visitors at Reception.",
                 "report summary sentences about switched-off inputs go", p["ai_summary"])
            step(p["highlights"] == ["Busy around noon."], "highlights about switched-off inputs go", json.dumps(p["highlights"]))
            step([a["id"] for a in p["action_items"]] == ["dark"] and p["action_items"][0]["body"].startswith("Armory Room (ch 6)"),
                 "the switched-off action goes; Armory (ch 6) gets its name", json.dumps(p["action_items"]))
            step(one("select wl_review_owner_text_ok(%s)", summ)[0] is True, "the cleaned text passes the owner wording check")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
