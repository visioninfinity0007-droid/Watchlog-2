#!/usr/bin/env python3
"""Clean signals (0182): real Postgres.

Self-contained and rolled back. Field (Al-Khalid, 3 Nov 2026): 6,441 tamper alarms a day, 314
record-delete events and WatchLog's own 5-minute samples were becoming "activity" and presence
episodes, and night tamper flaps made every working camera "status not confirmed". Proves:
- only real detections become activity: person and motion yes; samples, record-delete and
  heartbeats no; a tamper that clears within 2 minutes is no camera fault, a lasting one is;
- presence episodes contain only real detections;
- a tamper alarm younger than 30 minutes leaves the camera "working" and opens no fault; one that
  has lasted 30 minutes makes it "not_confirmed" with a warning;
- the room table leaves out an empty recorder input and a camera the owner does not monitor;
- activity derived under the old rule is purged and episodes rebuilt without it;
- 0183: a long tamper alarm on a camera that still sends detections is a flap, not a fault.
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

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                        "signals@watchlog.test")[0]
            tenant = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Signals Co", "Signals Site")[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
            key = "signals-agent"
            agent = one("""insert into public.agents(tenant_id,site_id,agent_key_hash,hostname,platform,
                             agent_version,device_driver,last_seen_at)
                           values (%s,%s,encode(sha256(convert_to(%s,'UTF8')),'hex'),'agent-s','windows',
                                   '5.1.9','dahua',now()) returning id""", tenant, site, key)[0]
            recs, msg = as_anon("select wl_sync_recorders(%s,%s,%s::jsonb)", agent, key,
                                json.dumps([{"local_key": "rec", "display_name": "Recorder",
                                             "is_primary": True, "is_configured": True}]))
            assert recs, msg
            rec = recs[0]["rec"]
            chans = ("1", "2", "3", "4")
            mapping, msg = as_anon("select wl_sync_recorder_cameras(%s,%s,%s,%s::jsonb)", agent, key, rec,
                                   json.dumps([{"channel": ch, "name": f"Camera {ch}", "is_configured": True}
                                               for ch in chans]))
            assert mapping, msg
            cams = {ch: mapping[0][ch] for ch in chans}
            row, msg = as_anon("select wl_report_recorder_health(%s,%s,%s,%s::jsonb)", agent, key, rec,
                               json.dumps({"nvr": {"reachable": True, "auth_ok": True, "reason": "ok"},
                                           "channels": {"enumerated": True,
                                                        "reported": [{"channel": ch, "enabled": True}
                                                                     for ch in chans]}}))
            assert row, msg

            # --- activity: only real detections ------------------------------------------------
            n = [0]

            def ev(etype, minute, camera, payload=None):
                n[0] += 1
                ts = f"2026-06-01 03:{minute:02d}:00+00"
                return one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,
                                                  received_at,dedupe_key,payload)
                              values (%s,%s,%s,%s,%s::timestamptz,%s::timestamptz,now(),%s,%s::jsonb)
                              returning id""",
                           tenant, site, camera, etype, ts, ts, f"sig-{n[0]}", json.dumps(payload or {}))[0]

            c1 = cams["1"]
            real = {"person": ev("person", 1, c1), "motion": ev("motion", 2, c1)}
            noise = {"visual_sample": ev("visual_sample", 3, c1), "recorddelete": ev("recorddelete", 4, None),
                     "recovered_snapshot": ev("recovered_snapshot", 5, c1), "heartbeat": ev("heartbeat", 6, c1)}
            flap = ev("tamper", 10, c1)
            ev("tamper_end", 11, c1)
            lasting = ev("tamper", 20, cams["2"])
            lo, hi = "2026-06-01 00:00+00", "2026-06-02 00:00+00"
            one("select wl_derive_activities(%s,%s::timestamptz,%s::timestamptz)", site, lo, hi)
            one("select wl_derive_episodes(%s,%s::timestamptz,%s::timestamptz)", site, lo, hi)
            acts = {r[0]: r[1] for r in cur.execute(
                "select source_event_id, activity_type from activities where site_id=%s", (site,)).fetchall()}
            step(all(acts.get(e) == t for t, e in real.items()), "person and motion are activity")
            leaked = {t: acts[e] for t, e in noise.items() if e in acts}
            step(not leaked, "samples, record-delete and heartbeats are not activity", str(leaked))
            step(flap not in acts, "a tamper that clears within 2 minutes is not a camera fault")
            step(acts.get(lasting) == "camera_fault", "a tamper that does not clear stays a camera fault")
            presence = sorted(o for t, o in cur.execute(
                "select episode_type, object_class from episodes where site_id=%s", (site,)).fetchall()
                if t == "presence")
            step(presence and set(presence) <= {"person", "motion"},
                 "presence episodes contain only real detections", str(presence))

            # Activity derived under the old rule is removed, and episodes rebuilt without it.
            for t, e in [("visual_sample", noise["visual_sample"]), ("camera_fault", flap)]:
                cur.execute("""insert into activities (tenant_id,site_id,camera_id,activity_type,object_class,
                                                       semantic,occurred_at,source_event_id)
                               select tenant_id,site_id,camera_id,%s,event_type,'x',device_ts,id
                                 from events where id=%s""", (t, e))
            cur.execute("""insert into episodes (tenant_id,site_id,camera_id,episode_type,object_class,
                                                 started_at,ended_at,detection_count,dwell_seconds,confidence)
                           values (%s,%s,%s,'presence','visual_sample',%s::timestamptz,%s::timestamptz,1,0,0.5)""",
                        (tenant, site, c1, "2026-06-01 03:03+00", "2026-06-01 03:03+00"))
            purged = one("select wl_purge_noise_activities(%s::timestamptz)", lo)[0]
            left = {r[0] for r in cur.execute("select source_event_id from activities where site_id=%s",
                                              (site,)).fetchall()}
            classes = {r[0] for r in cur.execute("select object_class from episodes where site_id=%s",
                                                 (site,)).fetchall()}
            step(purged == 2 and noise["visual_sample"] not in left and flap not in left
                 and real["person"] in left and lasting in left,
                 "old samples and tamper flaps are removed, real activity kept", f"purged={purged}")
            step("visual_sample" not in classes and "person" in classes,
                 "episodes are rebuilt without them", str(sorted(classes)))

            # --- camera status and faults: tamper ---------------------------------------------------
            row, msg = as_anon("select wl_report_recorder_camera_health(%s,%s,%s,%s::jsonb)", agent, key, rec,
                               json.dumps({"cameras": [{"channel": "1", "health": "offline", "reason": "tamper"},
                                                       {"channel": "2", "health": "offline", "reason": "tamper"},
                                                       {"channel": "3", "health": "operational", "reason": "ok"},
                                                       {"channel": "4", "health": "offline", "reason": "video_loss"}]}))
            assert row, msg
            cur.execute("update camera_health set last_ok_at=now()-interval '1 day' where camera_id = any(%s)",
                        ([cams["1"], cams["2"], cams["3"]],))
            cur.execute("update camera_health set last_change_at=now()-interval '5 minutes' where camera_id=%s",
                        (cams["1"],))
            cur.execute("update camera_health set last_change_at=now()-interval '40 minutes' where camera_id=%s",
                        (cams["2"],))
            diag = as_auth(owner, "select wl_my_site_diagnosis(%s)", site)[0]
            st = {c["channel"]: c["signal_status"] for c in diag["cameras"]}
            step(st.get("1") == "working", "a tamper alarm younger than 30 minutes leaves the camera working", str(st))
            step(st.get("2") == "not_confirmed", "a tamper alarm that has lasted 30 minutes makes it unconfirmed", str(st))
            step(st.get("4") == "no_camera", "an input that never worked is still an empty input", str(st))
            one("select wl_reconcile_site_faults(%s)", site)
            faults = {str(r[0]): (r[1], r[2], r[3]) for r in cur.execute(
                """select camera_id, fault_type, severity, reason_code::text from operational_faults
                    where site_id=%s and fault_domain='camera' and state<>'resolved'""", (site,)).fetchall()}
            step(str(cams["1"]) not in faults, "a young tamper alarm opens no fault", json.dumps(faults))
            step(faults.get(str(cams["2"])) == ("camera_not_verified", "warning", "tamper"),
                 "a 30-minute tamper alarm opens a warning", json.dumps(faults))
            summary = diag["camera_summary"]
            step(summary["working"] == 2 and summary["not_confirmed"] == 1 and summary["unused_inputs"] == 1,
                 "camera counts follow the same rule", json.dumps(summary))

            # 0183: the same long tamper alarm on a camera that still sends detections is a flap.
            now_ev = lambda etype, n_min: one(  # noqa: E731
                """insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                   values (%s,%s,%s,%s,now()-make_interval(mins=>%s),now(),now(),%s) returning id""",
                tenant, site, cams["2"], etype, n_min, f"live-{etype}-{n_min}")
            now_ev("tamper", 50)   # older than the 30-minute window: does not count as live
            diag = as_auth(owner, "select wl_my_site_diagnosis(%s)", site)[0]
            st = {c["channel"]: c["signal_status"] for c in diag["cameras"]}
            step(st.get("2") == "not_confirmed", "a camera silent for 30 minutes under a tamper alarm stays unconfirmed",
                 str(st))
            now_ev("motion", 5)
            diag = as_auth(owner, "select wl_my_site_diagnosis(%s)", site)[0]
            st = {c["channel"]: c["signal_status"] for c in diag["cameras"]}
            step(st.get("2") == "working", "a long tamper alarm on a camera still sending detections is working", str(st))
            one("select wl_reconcile_site_faults(%s)", site)
            open_c2 = one("""select count(*) from operational_faults where camera_id=%s and fault_domain='camera'
                              and state<>'resolved'""", cams["2"])[0]
            step(open_c2 == 0, "and its tamper warning closes", str(open_c2))

            # --- room table: no empty inputs, no unmonitored cameras --------------------------------
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""", (site,))
            cur.execute("update cameras set is_configured=false where id=%s", (cams["3"],))
            hour_utc = one("select date_trunc('hour', now()) - interval '1 hour'")[0]
            # the site day of that hour (just after midnight it is yesterday)
            day = one("select (%s::timestamptz at time zone 'Asia/Karachi')::date", hour_utc)[0]
            one("select wl_review_save_hour(%s,%s,%s,%s::jsonb,%s::bigint[])", site, hour_utc, "Hour.",
                json.dumps({"occupancy": [{"camera": f"Camera {ch} (ch {ch})", "people_max": 1, "people_avg": 1}
                                          for ch in chans]}), [])
            occ = as_auth(owner, "select wl_my_room_occupancy(%s,%s)", site, day)[0]
            rooms = sorted(r["room"] for r in occ["rooms"])
            step(rooms == ["Camera 1", "Camera 2"],
                 "the room table leaves out an empty input and an unmonitored camera", str(rooms))
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
