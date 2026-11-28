#!/usr/bin/env python3
"""Camera review requests and custom review metrics (0181): real Postgres.

Self-contained and rolled back. Owner decisions, 3 Nov 2026: a question in Ask WatchLog that
needs someone to look at the cameras is queued and answered by the next hourly review in the
same conversation; Al-Khalid's people entering and leaving the office is a custom metric the
review counts and the daily report shows. Proves, on the final functions:
- a customer can queue a request only for a site of their own account, in their own
  conversation, with at most 10 open at a time;
- the reviewer sees open requests only for a site that allowed external review, answers once,
  and the answer is posted as an assistant message in the customer's conversation;
- the answered request is an Attention item for the person who asked (not for others), and it
  can be marked read, one by one or all at once;
- the reviewer reads a site's custom metrics with their camera names;
- the daily compile stores custom metric totals in the report; malformed totals are refused.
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
                finally:
                    cur.execute("reset role")
                    cur.execute("release savepoint auth_sp")
                return row

            def err(sql, *params, uid=None):
                """The error message, or '' when the call succeeded (then rolled back)."""
                cur.execute("savepoint err_sp")
                if uid:
                    cur.execute("select set_config('request.jwt.claims', %s, true)",
                                (json.dumps({"sub": str(uid), "role": "authenticated"}),))
                    cur.execute("set local role authenticated")
                try:
                    cur.execute(sql, params or None).fetchone()
                    msg = ""
                except psycopg.Error as exc:
                    msg = str(exc).splitlines()[0]
                cur.execute("rollback to savepoint err_sp")
                return msg

            def bootstrap(email, company, site_name):
                uid = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                          email)[0]
                boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", company, site_name)[0]
                site_id = one("select id from sites where tenant_id=%s order by created_at limit 1",
                              boot["tenant_id"])[0]
                return uid, boot["tenant_id"], site_id

            owner, tenant, site = bootstrap("req-owner@watchlog.test", "Req Co", "Req Site")
            other, _t2, other_site = bootstrap("req-other@watchlog.test", "Other Co", "Other Site")
            colleague = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                            "req-colleague@watchlog.test")[0]
            cur.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,'admin')",
                        (colleague, tenant))
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed)
                           values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""",
                        (site,))

            conv = as_auth(owner, "select wl_ai_new_conversation(%s,%s)", site, "Cameras")[0]["id"]
            other_conv = as_auth(other, "select wl_ai_new_conversation(%s,%s)", other_site, "x")[0]["id"]

            q = "How long did the man in the blue shirt stay at reception?"
            res = as_auth(owner, "select wl_review_request_create(%s,%s,%s)", site, conv, q)[0]
            req = res["request_id"]
            step(res["ok"] and req, "a customer queues a camera review request in their conversation")
            step("site not in your account" in err("select wl_review_request_create(%s,%s,%s)",
                                                   site, other_conv, q, uid=other),
                 "another account cannot queue a request for this site")
            step("conversation not found" in err("select wl_review_request_create(%s,%s,%s)",
                                                 site, conv, q, uid=colleague),
                 "a colleague cannot queue into someone else's conversation")
            for i in range(9):
                as_auth(owner, "select wl_review_request_create(%s,%s,%s)", site, conv, f"{q} ({i})")
            step("too many open requests" in err("select wl_review_request_create(%s,%s,%s)",
                                                 site, conv, q, uid=owner),
                 "at most 10 open requests per person and site")

            pending = one("select wl_review_requests(%s)", site)[0]
            step(len(pending) == 10 and pending[0]["request_id"] == req and pending[0]["question"] == q,
                 "the reviewer sees open requests oldest first", f"{len(pending)} open")
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed)
                           values (%s,false)
                           on conflict (site_id) do update set external_egress_allowed=false""",
                        (other_site,))
            step("not allowed external image review" in err("select wl_review_requests(%s)", other_site),
                 "a site that did not allow external review is refused")

            ans = "A man in a blue shirt was at reception from about 2:10 pm to 2:35 pm, roughly 25 minutes."
            done = one("select wl_review_answer_request(%s,%s,%s::bigint[])", req, ans, [101, 102])[0]
            msg = one("select role, content, payload->>'source', payload->>'request_id' from ai_messages "
                      "where id=%s", done["message_id"])
            step(done["ok"] and msg == ("assistant", ans, "visual_review", str(req)),
                 "the answer is posted in the customer's conversation", str(msg))
            again = one("select wl_review_answer_request(%s,%s,null)", req, "second answer")[0]
            step(again["ok"] is False and again["reason"] == "already_answered",
                 "a request is answered once")
            step(len(one("select wl_review_requests(%s)", site)[0]) == 9,
                 "an answered request leaves the open list")
            step("answer must be" in err("select wl_review_answer_request(%s,%s,null)",
                                         pending[1]["request_id"], "  "),
                 "an empty answer is refused")

            notes = as_auth(owner, "select wl_notifications(%s,%s)", site, 50)[0]
            answers = [n for n in notes if n["kind"] == "answer"]
            step(len(answers) == 1 and answers[0]["title"] == "Your question has been answered"
                 and f"conversation={conv}" in answers[0]["href"] and answers[0]["read"] is False,
                 "the person who asked sees the answer in Attention", json.dumps(answers)[:300])
            col_notes = as_auth(colleague, "select wl_notifications(%s,%s)", site, 50)[0]
            step(not [n for n in col_notes if n["kind"] == "answer"],
                 "a colleague does not see someone else's answer")
            as_auth(owner, "select wl_notification_mark_read('answer',%s)", str(req))
            notes = as_auth(owner, "select wl_notifications(%s,%s)", site, 50)[0]
            step([n["read"] for n in notes if n["kind"] == "answer"] == [True],
                 "the answer can be marked read")
            step("not found in your account" in err("select wl_notification_mark_read('answer',%s)",
                                                    str(req), uid=colleague),
                 "a colleague cannot mark it read")
            second = pending[1]["request_id"]
            one("select wl_review_answer_request(%s,%s,null)", second, "Answered.")
            marked = as_auth(owner, "select wl_notifications_mark_all_read(%s)", site)[0]
            notes = as_auth(owner, "select wl_notifications(%s,%s)", site, 50)[0]
            step(marked["ok"] and all(n["read"] for n in notes if n["kind"] == "answer"),
                 "mark all read covers answers")

            cam = one("insert into cameras (tenant_id,site_id,channel,name,is_configured) "
                      "values (%s,%s,'1','Reception Main Entrance',true) returning id", tenant, site)[0]
            director = one("insert into cameras (tenant_id,site_id,channel,name,is_configured) "
                           "values (%s,%s,'2','Directors Office',true) returning id", tenant, site)[0]
            # A working camera (0182 leaves inputs that never worked out of the room table).
            cur.execute("""insert into camera_health (tenant_id,site_id,camera_id,health_state,reason_code,
                                                      observed_at,last_ok_at)
                           values (%s,%s,%s,'operational','ok',now(),now())""", (tenant, site, cam))
            cur.execute("""insert into camera_health (tenant_id,site_id,camera_id,health_state,reason_code,
                                                      observed_at,last_ok_at)
                           values (%s,%s,%s,'operational','ok',now(),now())""", (tenant, site, director))
            cur.execute("""insert into site_review_metrics(tenant_id,site_id,key,label,instruction,camera_ids)
                           values (%s,%s,'people_entered','People entered the office',
                                   'Count each person who comes in through the main door.',%s),
                                  (%s,%s,'people_left','People left the office',
                                   'Count each person who goes out through the main door.',%s)""",
                        (tenant, site, [cam], tenant, site, [cam]))
            metrics = one("select wl_review_custom_metrics(%s)", site)[0]
            step([(m["key"], m["cameras"]) for m in metrics]
                 == [("people_entered", ["Reception Main Entrance"]), ("people_left", ["Reception Main Entrance"])],
                 "the reviewer reads the site's custom metrics with camera names", json.dumps(metrics))
            other_metrics = as_auth(other, "select count(*) from site_review_metrics")[0]
            step(other_metrics == 0, "another account cannot read this site's metrics")

            day = one("select (now() at time zone 'Asia/Karachi')::date - 1")[0]
            totals = [{"key": "people_entered", "label": "People entered the office", "value": 42,
                       "note": "Estimated from the entrance camera"},
                      {"key": "people_left", "label": "People left the office", "value": 40, "note": ""}]
            pub = one("select wl_review_publish_day(%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb)", site, day,
                      "A normal day.", json.dumps(["42 people entered."]), "[]", json.dumps(totals))[0]
            stored = one("select payload->'custom_metrics', payload->>'ai_summary' from report_snapshots "
                         "where id=%s", pub["report_id"])
            step(pub["ok"] and stored[0] == totals and stored[1] == "A normal day.",
                 "the daily compile stores custom metric totals in the report", json.dumps(stored[0]))
            step("numeric value" in err("select wl_review_publish_day(%s,%s,%s,'[]'::jsonb,'[]'::jsonb,%s::jsonb)",
                                        site, day, "x", json.dumps([{"key": "people_entered", "label": "x",
                                                                      "value": "forty"}])),
                 "a non-numeric metric total is refused")
            pub5 = one("select wl_review_publish_day(%s,%s,%s,'[]'::jsonb,'[]'::jsonb)", site, day, "Again.")[0]
            step(pub5["ok"], "the 5-argument daily compile still works")

            # People in each room, hour by hour (site time), from the hourly reviews.
            tz = one("select coalesce(nullif(timezone,''),'Asia/Karachi') from sites where id=%s", site)[0]
            for local_hour, rec_max, rec_avg, entered in ((9, 2, 1.5, 3), (10, 5, 3.2, 4)):
                hour_utc = one("select ((%s::date + make_interval(hours=>%s)) at time zone %s)",
                               day, local_hour, tz)[0]
                one("select wl_review_save_hour(%s,%s,%s,%s::jsonb,%s::bigint[])", site, hour_utc, "Hour.",
                    json.dumps({"occupancy": [{"camera": "Reception Main Entrance (ch 1)",
                                               "people_max": rec_max, "people_avg": rec_avg},
                                              {"camera": "Directors Office (ch 2)", "people_max": 1, "people_avg": 1}],
                                "metrics": [{"key": "people_entered", "value": entered, "note": ""}]}), [])
            occ = as_auth(owner, "select wl_my_room_occupancy(%s,%s)", site, day)[0]
            rooms = {r["room"]: r["hours"] for r in occ["rooms"]}
            step(set(rooms) == {"Reception Main Entrance", "Directors Office"}
                 and rooms["Reception Main Entrance"]["9"] == {"max": 2, "avg": 1.5, "named": 0}
                 and rooms["Reception Main Entrance"]["10"]["max"] == 5
                 and occ["hours_reviewed"] == [9, 10],
                 "people per room are served hour by hour in site time, rooms named without the channel",
                 json.dumps(occ)[:400])
            entered = next(m for m in occ["metrics"] if m["key"] == "people_entered")
            step(entered["total"] == 7 and entered["hours"] == {"9": 3, "10": 4}
                 and entered["label"] == "People entered the office",
                 "custom counts are served per hour with their day total and label", json.dumps(entered))
            step("not authorized for this site" in err("select wl_my_room_occupancy(%s,%s)", site, day, uid=other),
                 "another account cannot read this site's room counts")

            step(bool(err("select wl_review_requests(%s)", site, uid=owner)),
                 "a customer cannot call the reviewer functions")
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
