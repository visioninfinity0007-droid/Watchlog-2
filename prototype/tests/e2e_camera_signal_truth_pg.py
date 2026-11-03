#!/usr/bin/env python3
"""Camera connection truth (0180): real Postgres.

Self-contained and rolled back. Field (Al-Khalid, 3 Nov 2026): the owner portal said
"4/5 cameras healthy" with nothing in Needs attention, and recorder inputs that never had a
camera were "Urgent · camera offline". Proves, on the final functions:
- every camera has one signal_status (working / disconnected / no_camera / not_confirmed /
  site_offline / not_monitored), the same in wl_my_site_diagnosis and wl_ai_context;
- an input on which no camera ever worked is no_camera at once (no waiting period), whether it
  was first seen 30 days or minutes ago; one where a camera worked before is disconnected;
- camera_summary counts match the rows, and unused inputs never count as cameras;
- wl_reconcile_site_faults opens: an info camera_input_unused fault for an unused input, a
  critical camera_offline for a lost picture, and a warning camera_not_verified for a
  monitored camera with no current health check, so every camera counted as not healthy
  has an attention item;
- wl_notifications says what is wrong for each in recorder terms (no "needs attention"
  placeholder, never pictures or images);
- wl_set_camera_input: 'camera_expected' turns an empty input into an urgent disconnected camera
  on the same fault row; 'switch_off' resolves it and removes the camera from every count;
  only an owner or admin of that account may call it; an unknown action is refused;
- with the site PC offline every camera is site_offline and no camera fault is open.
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
    dsn = dict(
        host=ENV["SUPABASE_DB_HOST"],
        port=int(ENV.get("SUPABASE_DB_PORT", 5432)),
        user=ENV["SUPABASE_DB_USER"],
        password=ENV["SUPABASE_DB_PASSWORD"],
        dbname=ENV.get("SUPABASE_DB_NAME", "postgres"),
        connect_timeout=30,
        autocommit=False,
    )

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

            def as_auth_err(uid, sql, *params):
                """The error message, or '' when the call succeeded (then rolled back)."""
                cur.execute("savepoint err_sp")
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

            def as_anon(sql, *params):
                cur.execute("savepoint anon_sp")
                cur.execute("set local role anon")
                try:
                    row = cur.execute(sql, params or None).fetchone()
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint anon_sp")
                    return None, str(exc).splitlines()[0]
                cur.execute("reset role")
                cur.execute("release savepoint anon_sp")
                return row, ""

            def bootstrap(email, company, site_name):
                uid = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) "
                          "returning id", email)[0]
                boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", company, site_name)[0]
                site_id = one("select id from sites where tenant_id=%s order by created_at limit 1",
                              boot["tenant_id"])[0]
                return uid, boot["tenant_id"], site_id

            owner, tenant, site = bootstrap("signal-owner@watchlog.test", "Signal Co", "Signal Site")
            other_owner, _t2, _s2 = bootstrap("signal-other@watchlog.test", "Other Co", "Other Site")
            viewer = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) "
                         "returning id", "signal-viewer@watchlog.test")[0]
            cur.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,'viewer')",
                        (viewer, tenant))

            key = "signal-agent"
            agent = one(
                """insert into public.agents(
                     tenant_id,site_id,agent_key_hash,hostname,platform,
                     agent_version,device_driver,last_seen_at
                   ) values (
                     %s,%s,encode(sha256(convert_to(%s,'UTF8')),'hex'),
                     'agent-signal','windows','5.1.9','dahua',now()
                   ) returning id""",
                tenant, site, key)[0]
            recs, msg = as_anon("select wl_sync_recorders(%s,%s,%s::jsonb)", agent, key,
                                json.dumps([{"local_key": "rec-main",
                                             "display_name": "Main Recorder",
                                             "is_primary": True, "is_configured": True}]))
            assert recs, msg
            rec = recs[0]["rec-main"]
            chans = ("1", "2", "3", "4", "5", "6")
            mapping, msg = as_anon(
                "select wl_sync_recorder_cameras(%s,%s,%s,%s::jsonb)", agent, key, rec,
                json.dumps([{"channel": ch, "name": f"Camera {ch}", "is_configured": ch != "6"}
                            for ch in chans]))
            assert mapping, msg
            cams = {ch: mapping[0][ch] for ch in chans}
            # The sync keeps a server-side choice for canonical cameras; make channel 6 unmonitored.
            cur.execute("update cameras set is_configured=false where id=%s", (cams["6"],))

            body = {"nvr": {"reachable": True, "auth_ok": True, "reason": "ok"},
                    "channels": {"enumerated": True,
                                 "reported": [{"channel": ch, "enabled": True} for ch in chans]}}
            row, msg = as_anon("select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                               agent, key, rec, json.dumps(body))
            assert row, msg

            def camera_health(states):
                row, msg = as_anon(
                    "select wl_report_recorder_camera_health(%s,%s,%s,%s::jsonb)",
                    agent, key, rec,
                    json.dumps({"cameras": [{"channel": ch, "health": h, "reason": r}
                                            for ch, (h, r) in states.items()]}))
                assert row, msg

            # 1 working; 2 empty for 30 days; 3 worked before, now disconnected; 4 empty and only
            # first seen 2 days ago (still empty at once); 5 monitored, never checked; 6 not monitored.
            camera_health({"1": ("operational", "ok"),
                           "2": ("offline", "video_loss"),
                           "3": ("offline", "video_loss"),
                           "4": ("offline", "video_loss")})
            cur.execute("delete from camera_health where camera_id=%s", (cams["5"],))
            cur.execute("update camera_health set last_ok_at=null where camera_id = any(%s)",
                        ([cams["2"], cams["4"]],))
            cur.execute("delete from camera_health_transitions where camera_id = any(%s) "
                        "and to_state::text='operational'", ([cams["2"], cams["4"]],))
            cur.execute("update camera_health set last_ok_at=now()-interval '2 days' "
                        "where camera_id=%s", (cams["3"],))
            for ch, age in (("2", "30 days"), ("3", "30 days"), ("4", "2 days")):
                cur.execute(f"update cameras set created_at=now()-interval '{age}' where id=%s",
                            (cams[ch],))
                cur.execute(f"update camera_inventory set first_seen_at=now()-interval '{age}' "
                            "where camera_id=%s", (cams[ch],))

            expected = {"1": "working", "2": "no_camera", "3": "disconnected",
                        "4": "no_camera", "5": "not_confirmed"}

            diag = as_auth(owner, "select wl_my_site_diagnosis(%s)", site)[0]
            by_ch = {c["channel"]: c for c in diag["cameras"]}
            step(all(by_ch[ch]["signal_status"] == st for ch, st in expected.items()),
                 "diagnosis gives each monitored camera one signal status",
                 json.dumps({ch: by_ch[ch].get("signal_status") for ch in by_ch}))
            step("6" not in by_ch, "an unmonitored camera is not in the diagnosis list")
            summ = diag["camera_summary"]
            step(summ == {"site_online": True, "cameras": 3, "working": 1, "disconnected": 1,
                          "not_confirmed": 1, "unused_inputs": 2, "not_monitored": 0},
                 "diagnosis summary: 3 cameras (empty inputs not counted), 1 working",
                 json.dumps(summ))

            ctx = as_auth(owner, "select wl_ai_context(%s)", site)[0]
            ctx_by = {c["channel"]: c for c in ctx["cameras"]}
            step(all(ctx_by[ch]["signal_status"] == st for ch, st in expected.items())
                 and ctx_by["6"]["signal_status"] == "not_monitored",
                 "Watch AI context carries the same signal status, unmonitored included",
                 json.dumps({ch: ctx_by[ch].get("signal_status") for ch in ctx_by}))
            step(ctx["camera_summary"]["cameras"] == 3
                 and ctx["camera_summary"]["unused_inputs"] == 2
                 and ctx["camera_summary"]["not_monitored"] == 1,
                 "Watch AI summary matches the diagnosis", json.dumps(ctx["camera_summary"]))
            ctx_fault_cams = {f["camera_id"] for f in ctx["faults"]}
            step(cams["2"] not in ctx_fault_cams and cams["3"] in ctx_fault_cams,
                 "an empty input is not listed as a camera fault in Watch AI")

            def faults():
                return {r[0]: {"id": r[1], "type": r[2], "severity": r[3],
                               "reason": r[4], "state": r[5]}
                        for r in cur.execute(
                            """select camera_id::text,id,fault_type,severity,
                                      reason_code::text,state
                                 from operational_faults
                                where site_id=%s and fault_domain='camera'
                                  and state<>'resolved'""",
                            (site,)).fetchall()}

            def reconcile():
                return one("select wl_reconcile_site_faults(%s)", site)[0]

            reconcile()
            f = faults()
            step(all(f.get(cams[ch], {}).get("type") == "camera_input_unused"
                     and f[cams[ch]]["severity"] == "info"
                     and f[cams[ch]]["reason"] == "video_loss" for ch in ("2", "4")),
                 "an empty input opens an info camera_input_unused fault, the new one at once",
                 json.dumps([f.get(cams["2"]), f.get(cams["4"])], default=str))
            step(f.get(cams["3"], {}).get("type") == "camera_offline"
                 and f[cams["3"]]["severity"] == "critical",
                 "a disconnected camera opens a critical camera_offline fault",
                 json.dumps(f.get(cams["3"]), default=str))
            step(f.get(cams["5"], {}).get("type") == "camera_not_verified"
                 and f[cams["5"]]["severity"] == "warning"
                 and f[cams["5"]]["reason"] == "unknown",
                 "a monitored camera with no current check opens a warning",
                 json.dumps(f.get(cams["5"]), default=str))
            step(cams["1"] not in f and cams["6"] not in f,
                 "a working camera and an unmonitored camera open nothing",
                 json.dumps(sorted(f), default=str))
            not_healthy = {c["camera_id"] for c in diag["cameras"]
                           if c["signal_status"] in ("disconnected", "not_confirmed")}
            step(not_healthy <= set(f),
                 "every camera counted as not healthy has an open fault")

            notes = as_auth(owner, "select wl_notifications(%s,%s)", site, 50)[0]
            titles = {n["title"]: n for n in notes if n["kind"] == "health"}
            empty = "No camera connected to input 2"
            step(empty in titles and "No camera connected to input 4" in titles
                 and titles[empty]["severity"] == "info"
                 and "Switch the input off" in titles[empty]["body"],
                 "an empty input reads as no camera connected, not urgent",
                 json.dumps(sorted(titles)))
            step("Camera 3: camera disconnected" in titles
                 and "Camera 5: status not confirmed" in titles,
                 "a disconnected camera and an unconfirmed camera say what is wrong",
                 json.dumps(sorted(titles)))
            words = " ".join((n["title"] + " " + n["body"]).lower() for n in titles.values())
            step("picture" not in words and "image" not in words and "still" not in words,
                 "camera notifications speak in recorder terms, never pictures or images")
            step(not any(t.endswith("needs attention") for t in titles),
                 "no camera notification falls back to 'needs attention'")

            # Owner answers: input 2 should have a camera; input 4 is empty after all.
            unused_id = f[cams["2"]]["id"]
            res = as_auth(owner, "select wl_set_camera_input(%s,'camera_expected')", cams["2"])[0]
            f = faults()
            step(res["ok"] and res["signal_expected"] is True
                 and f[cams["2"]]["type"] == "camera_offline"
                 and f[cams["2"]]["severity"] == "critical"
                 and f[cams["2"]]["id"] == unused_id,
                 "'a camera should be here' makes the input an urgent disconnected camera, same row",
                 json.dumps(f.get(cams["2"]), default=str))
            res = as_auth(owner, "select wl_set_camera_input(%s,'switch_off')", cams["4"])[0]
            f = faults()
            diag = as_auth(owner, "select wl_my_site_diagnosis(%s)", site)[0]
            step(res["ok"] and res["is_configured"] is False and cams["4"] not in f
                 and diag["camera_summary"]["cameras"] == 4
                 and "4" not in {c["channel"] for c in diag["cameras"]},
                 "'switch off' resolves the fault and removes the input from every count",
                 json.dumps(diag["camera_summary"]))

            step("owner or admin" in as_auth_err(viewer, "select wl_set_camera_input(%s,'switch_off')",
                                                 cams["1"]),
                 "a viewer cannot change an input")
            other = as_auth(other_owner, "select wl_set_camera_input(%s,'switch_off')", cams["1"])[0]
            step(other["ok"] is False and other["reason"] == "unknown_camera"
                 and one("select is_configured from cameras where id=%s", cams["1"])[0] is True,
                 "another account's owner cannot touch this camera")
            step("unknown action" in as_auth_err(owner, "select wl_set_camera_input(%s,'delete')",
                                                 cams["1"]),
                 "an unknown action is refused")
            _row, anon_msg = as_anon("select wl_set_camera_input(%s,'switch_off')", cams["1"])
            step(bool(anon_msg), "anon cannot call it", anon_msg)

            # The camera that was never checked reports in: its warning resolves.
            camera_health({"5": ("operational", "ok")})
            reconcile()
            step(cams["5"] not in faults(), "a camera that reports in resolves its warning")

            # Site PC offline: nothing is current, and no camera fault stays open.
            cur.execute("update agents set last_seen_at=now()-interval '2 hours' where id=%s",
                        (agent,))
            cur.execute("""insert into agent_unreachable_intervals(tenant_id,site_id,agent_id,started_at)
                           values (%s,%s,%s,now()-interval '1 hour')""", (tenant, site, agent))
            diag = as_auth(owner, "select wl_my_site_diagnosis(%s)", site)[0]
            step(all(c["signal_status"] == "site_offline" for c in diag["cameras"])
                 and diag["camera_summary"]["site_online"] is False,
                 "with the site PC offline every camera is site_offline",
                 json.dumps({c["channel"]: c["signal_status"] for c in diag["cameras"]}))
            reconcile()
            step(not faults(), "no camera fault stays open while the site PC is offline",
                 json.dumps(faults(), default=str))
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
