#!/usr/bin/env python3
"""Multi-recorder coverage truth (0153): real Postgres execution.

Runs only against disposable/test Postgres and rolls back.

Proves:
- newly configured recorders start UNKNOWN until health is verified;
- healthy recorder reports close only their own coverage interval;
- a Recorder A outage affects only Recorder A cameras;
- recorder-specific RECOVERED restores only that recorder's camera-time;
- RECOVERED restores only the cameras the recovery interval names (MNVR-045);
- an Agent/PC outage leaves every recorder's cameras unverified (MNVR-016);
- a recorder whose health has gone silent becomes unknown, never stale LIVE,
  both for the current tail and for a past silent stretch (MNVR-016);
- partial vs fully-unverified wall-clock impact is deterministic;
- the site coverage compatibility point switches to camera-time truth;
- customer wrapper is tenant-isolated;
- internal coverage helpers remain owner-only.
"""
from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime, timezone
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
            def claims(uid):
                return json.dumps({"sub": str(uid), "role": "authenticated"})

            def as_auth(uid, sql, *params):
                cur.execute("savepoint auth_sp")
                cur.execute("select set_config('request.jwt.claims', %s, true)", (claims(uid),))
                cur.execute("set local role authenticated")
                try:
                    row = cur.execute(sql, params or None).fetchone()
                finally:
                    cur.execute("reset role")
                    cur.execute("release savepoint auth_sp")
                return row

            def as_auth_raises(uid, sql, *params):
                cur.execute("savepoint auth_err")
                cur.execute("select set_config('request.jwt.claims', %s, true)", (claims(uid),))
                cur.execute("set local role authenticated")
                raised, message = False, ""
                try:
                    cur.execute(sql, params or None).fetchone()
                except psycopg.Error as exc:
                    raised, message = True, str(exc).splitlines()[0]
                cur.execute("rollback to savepoint auth_err")
                return raised, message

            def as_anon(sql, *params):
                cur.execute("savepoint anon_sp")
                cur.execute("set local role anon")
                try:
                    row = cur.execute(sql, params or None).fetchone()
                finally:
                    cur.execute("reset role")
                    cur.execute("release savepoint anon_sp")
                return row

            def bootstrap(email, company, site_name):
                uid = cur.execute(
                    "insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                    (email,),
                ).fetchone()[0]
                boot = as_auth(uid, "select wl_bootstrap_tenant(%s,%s)", company, site_name)[0]
                site = cur.execute(
                    "select id from sites where tenant_id=%s order by created_at limit 1",
                    (boot["tenant_id"],),
                ).fetchone()[0]
                return uid, boot["tenant_id"], site

            # The site Agent was enrolled before the governed test windows
            # (2026-10-02). Site coverage counts time before the first real
            # Agent enrollment as unverified, so a later enrollment would make
            # the whole historical window unverified.
            def add_agent(tenant_id, site_id, key, suffix):
                return cur.execute(
                    """insert into public.agents(
                         tenant_id,site_id,agent_key_hash,hostname,platform,
                         agent_version,last_seen_at,enrolled_at
                       ) values (
                         %s,%s,encode(sha256(convert_to(%s,'UTF8')),'hex'),
                         %s,'windows','5.0.27',now(),'2026-09-01T00:00:00Z'
                       ) returning id""",
                    (tenant_id, site_id, key, f"agent-{suffix}"),
                ).fetchone()[0]

            def sync_recorders(agent_id, key, rows):
                return as_anon(
                    "select wl_sync_recorders(%s,%s,%s::jsonb)",
                    agent_id, key, json.dumps(rows),
                )[0]

            def sync_cameras(agent_id, key, recorder_id, rows):
                return as_anon(
                    "select wl_sync_recorder_cameras(%s,%s,%s,%s::jsonb)",
                    agent_id, key, recorder_id, json.dumps(rows),
                )[0]

            def healthy_report(channels):
                return {
                    "nvr": {
                        "reachable": True,
                        "auth_ok": True,
                        "reason": "ok",
                        "state": "operational",
                    },
                    "channels": {
                        "enumerated": True,
                        "reported": [
                            {"channel": str(ch), "enabled": True}
                            for ch in channels
                        ],
                    },
                }

            ua, ta, sa = bootstrap(
                "coverage-a@watchlog.test", "Coverage A", "Warehouse A"
            )
            key_a = "coverage-agent-a"
            agent_a = add_agent(ta, sa, key_a, "a")
            recs = sync_recorders(agent_a, key_a, [
                {
                    "local_key": "rec-a",
                    "display_name": "Recorder A",
                    "is_primary": True,
                    "is_configured": True,
                },
                {
                    "local_key": "rec-b",
                    "display_name": "Recorder B",
                    "is_primary": False,
                    "is_configured": True,
                },
            ])
            rec_a, rec_b = recs["rec-a"], recs["rec-b"]

            cams_a = sync_cameras(agent_a, key_a, rec_a, [
                {"channel": "1", "name": "A1", "is_configured": True},
                {"channel": "2", "name": "A2", "is_configured": True},
            ])
            cams_b = sync_cameras(agent_a, key_a, rec_b, [
                {"channel": "1", "name": "B1", "is_configured": True},
            ])

            # Recorder registry trigger starts every new recorder UNKNOWN.
            open_unknown = cur.execute(
                """select recorder_id,cause
                     from recorder_coverage_intervals
                    where site_id=%s and ended_at is null
                    order by recorder_id""",
                (sa,),
            ).fetchall()
            step(
                len(open_unknown) == 2
                and {str(r[0]) for r in open_unknown} == {str(rec_a), str(rec_b)}
                and {r[1] for r in open_unknown} == {"unknown"},
                "new configured recorders start with independent UNKNOWN coverage",
                str(open_unknown),
            )

            as_anon(
                "select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                agent_a, key_a, rec_a, json.dumps(healthy_report(["1", "2"])),
            )
            as_anon(
                "select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                agent_a, key_a, rec_b, json.dumps(healthy_report(["1"])),
            )
            step(
                cur.execute(
                    "select count(*) from recorder_coverage_intervals where site_id=%s and ended_at is null",
                    (sa,),
                ).fetchone()[0] == 0,
                "healthy recorder reports close only their current UNKNOWN intervals",
            )

            unknown_auth = {
                "nvr": {
                    "reachable": True,
                    "auth_ok": None,
                    "reason": "unknown",
                    "state": "unknown",
                },
                "channels": {"enumerated": False, "reported": []},
            }
            as_anon(
                "select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                agent_a, key_a, rec_a, json.dumps(unknown_auth),
            )
            unknown_open = cur.execute(
                """select recorder_id,cause
                     from recorder_coverage_intervals
                    where site_id=%s and ended_at is null""",
                (sa,),
            ).fetchall()
            step(
                len(unknown_open) == 1
                and str(unknown_open[0][0]) == str(rec_a)
                and unknown_open[0][1] == "unknown",
                "reachable recorder with unknown auth remains recorder-scoped UNVERIFIED",
                str(unknown_open),
            )
            as_anon(
                "select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                agent_a, key_a, rec_a, json.dumps(healthy_report(["1", "2"])),
            )
            step(
                cur.execute(
                    "select count(*) from recorder_coverage_intervals where site_id=%s and ended_at is null",
                    (sa,),
                ).fetchone()[0] == 0,
                "verified authentication closes the unknown-auth coverage interval",
            )

            # Deterministic 3-hour window:
            # Recorder A has 2 cameras and one 60m gap.
            # 15m of that gap is RECOVERED.
            # Recorder B has 1 camera and no gap.
            start = datetime(2026, 10, 2, 9, 0, tzinfo=timezone.utc)
            gap_start = datetime(2026, 10, 2, 10, 0, tzinfo=timezone.utc)
            rec_start = datetime(2026, 10, 2, 10, 30, tzinfo=timezone.utc)
            rec_end = datetime(2026, 10, 2, 10, 45, tzinfo=timezone.utc)
            gap_end = datetime(2026, 10, 2, 11, 0, tzinfo=timezone.utc)
            end = datetime(2026, 10, 2, 12, 0, tzinfo=timezone.utc)

            cur.execute(
                "update recorders set coverage_tracking_started_at=%s where site_id=%s",
                (start, sa),
            )
            cur.execute("delete from recorder_coverage_intervals where site_id=%s", (sa,))
            cur.execute(
                """insert into recorder_coverage_intervals(
                     tenant_id,site_id,recorder_id,started_at,ended_at,cause,source
                   ) values (%s,%s,%s,%s,%s,'nvr_unreachable','test')""",
                (ta, sa, rec_a, gap_start, gap_end),
            )
            cur.execute(
                """insert into recovery_intervals(
                     tenant_id,site_id,agent_id,recorder_id,
                     started_at,ended_at,status,cameras,recovered_count
                   ) values (%s,%s,%s,%s,%s,%s,'recovered',%s::uuid[],2)""",
                (
                    ta, sa, agent_a, rec_a, rec_start, rec_end,
                    [str(cams_a["1"]), str(cams_a["2"])],
                ),
            )

            facts = cur.execute(
                "select wl_site_recorder_coverage_facts(%s,%s,%s)",
                (sa, start, end),
            ).fetchone()[0]

            step(
                facts["enabled"] is True
                and facts["recorder_count"] == 2
                and facts["camera_count"] == 3
                and facts["complete_window"] is True,
                "recorder coverage window is fully governed for all three cameras",
                json.dumps(facts, default=str),
            )
            step(
                round(float(facts["fully_verified_seconds"])) == 8100
                and round(float(facts["partial_unverified_seconds"])) == 2700
                and round(float(facts["fully_unverified_seconds"])) == 0
                and facts["max_affected_cameras"] == 2,
                "one-recorder outage is PARTIAL, not a whole-site outage",
                json.dumps({
                    "fully_verified": facts["fully_verified_seconds"],
                    "partial": facts["partial_unverified_seconds"],
                    "full": facts["fully_unverified_seconds"],
                    "max_affected": facts["max_affected_cameras"],
                }),
            )
            step(
                round(float(facts["camera_time_seconds"])) == 32400
                and round(float(facts["live_camera_seconds"])) == 25200
                and round(float(facts["recovered_camera_seconds"])) == 1800
                and round(float(facts["unverified_camera_seconds"])) == 5400
                and abs(float(facts["camera_coverage_ratio"]) - 0.8333) < 0.0001,
                "camera-time coverage restores only Recorder A recovered camera-time",
                json.dumps({
                    "total": facts["camera_time_seconds"],
                    "live": facts["live_camera_seconds"],
                    "recovered": facts["recovered_camera_seconds"],
                    "unverified": facts["unverified_camera_seconds"],
                    "ratio": facts["camera_coverage_ratio"],
                }),
            )

            by_name = {r["name"]: r for r in facts["recorders"]}
            step(
                abs(float(by_name["Recorder A"]["coverage_ratio"]) - 0.75) < 0.0001
                and abs(float(by_name["Recorder B"]["coverage_ratio"]) - 1.0) < 0.0001
                and round(float(by_name["Recorder A"]["unverified_seconds"])) == 2700
                and round(float(by_name["Recorder B"]["unverified_seconds"])) == 0,
                "each recorder keeps independent coverage truth",
                json.dumps(by_name, default=str),
            )

            impact = facts["impact_windows"]
            step(
                len(impact) == 2
                and all(x["state"] == "partial_unverified" for x in impact)
                and all(x["affected_camera_count"] == 2 for x in impact)
                and all(x["total_camera_count"] == 3 for x in impact),
                "impact windows identify exactly two affected cameras",
                json.dumps(impact, default=str),
            )

            # Final chain (0155): a site with more than one configured recorder
            # gets camera-time coverage. Camera-time seconds are never relabelled
            # as the legacy wall-clock LIVE/RECOVERED/UNVERIFIED classes.
            classes = as_auth(
                ua,
                "select wl_site_coverage_report_classes(%s,%s,%s)",
                sa, start, end,
            )[0]
            step(
                "classes" not in classes
                and classes["multi_recorder"] is True
                and classes["coverage_basis"] == "camera_time"
                and "coverage_ratio" in classes
                and classes["recorder_coverage"]["schema"] == "multi-recorder-coverage-v1",
                "multi-recorder site coverage is camera-time, never relabelled legacy classes",
                json.dumps({k: classes.get(k) for k in
                            ("multi_recorder", "coverage_basis", "coverage_ratio")},
                           default=str),
            )

            # Authenticated wrapper: tenant A can read; tenant B cannot.
            own = as_auth(
                ua,
                "select wl_my_site_recorder_coverage(%s,%s,%s)",
                sa, start, end,
            )[0]
            step(
                own["camera_count"] == 3
                and own["max_affected_cameras"] == 2,
                "owning tenant can read recorder coverage",
            )

            ub, tb, sb = bootstrap(
                "coverage-b@watchlog.test", "Coverage B", "Retail B"
            )
            raised, msg = as_auth_raises(
                ub,
                "select wl_my_site_recorder_coverage(%s,%s,%s)",
                sa, start, end,
            )
            step(
                raised and ("authorized" in msg.lower() or "site" in msg.lower()),
                "another tenant cannot read recorder coverage",
                msg,
            )

            # Current-state trigger: B becomes unavailable, A remains healthy.
            cur.execute("delete from recorder_coverage_intervals where site_id=%s", (sa,))
            as_anon(
                "select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                agent_a, key_a, rec_a, json.dumps(healthy_report(["1", "2"])),
            )
            down_b = {
                "nvr": {
                    "reachable": False,
                    "auth_ok": None,
                    "reason": "nvr_unreachable",
                    "state": "offline",
                },
                "channels": {"enumerated": False, "reported": []},
            }
            as_anon(
                "select wl_report_recorder_health(%s,%s,%s,%s::jsonb)",
                agent_a, key_a, rec_b, json.dumps(down_b),
            )
            opens = cur.execute(
                """select recorder_id,cause
                     from recorder_coverage_intervals
                    where site_id=%s and ended_at is null""",
                (sa,),
            ).fetchall()
            step(
                len(opens) == 1
                and str(opens[0][0]) == str(rec_b)
                and opens[0][1] == "nvr_unreachable",
                "Recorder B failure opens coverage only for Recorder B",
                str(opens),
            )

            def facts_for(a, b):
                return cur.execute(
                    "select wl_site_recorder_coverage_facts(%s,%s,%s)",
                    (sa, a, b),
                ).fetchone()[0]

            def reset_window():
                cur.execute(
                    "update recorders set coverage_tracking_started_at=%s where site_id=%s",
                    (start, sa),
                )
                cur.execute("delete from recorder_coverage_intervals where site_id=%s", (sa,))
                cur.execute("delete from recovery_intervals where site_id=%s", (sa,))
                cur.execute("delete from agent_unreachable_intervals where site_id=%s", (sa,))
                cur.execute("delete from agent_coverage_gaps where site_id=%s", (sa,))

            def at(hh, mm=0):
                return datetime(2026, 10, 2, hh, mm, tzinfo=timezone.utc)

            def hm(value):
                return datetime.fromisoformat(str(value)).astimezone(
                    timezone.utc).strftime("%H:%M")

            # MNVR-045: a recorder-level RECOVERED interval restores only the
            # cameras it names. Recorder A is down 10:00-11:00; only A1's
            # footage for 10:30-10:45 was recovered, A2's never was.
            reset_window()
            cur.execute(
                """insert into recorder_coverage_intervals(
                     tenant_id,site_id,recorder_id,started_at,ended_at,cause,source
                   ) values (%s,%s,%s,%s,%s,'nvr_unreachable','test')""",
                (ta, sa, rec_a, gap_start, gap_end),
            )
            cur.execute(
                """insert into recovery_intervals(
                     tenant_id,site_id,agent_id,recorder_id,
                     started_at,ended_at,status,cameras,recovered_count
                   ) values (%s,%s,%s,%s,%s,%s,'recovered',%s::uuid[],1)""",
                (ta, sa, agent_a, rec_a, rec_start, rec_end, [str(cams_a["1"])]),
            )
            part = facts_for(start, end)
            step(
                round(float(part["recovered_camera_seconds"])) == 900
                and round(float(part["unverified_camera_seconds"])) == 6300
                and abs(float(part["camera_coverage_ratio"]) - 0.8056) < 0.0001,
                "MNVR-045: recovered time restores only the camera the interval names",
                json.dumps({k: part[k] for k in (
                    "recovered_camera_seconds", "unverified_camera_seconds",
                    "camera_coverage_ratio")}, default=str),
            )
            part_a = {r["name"]: r for r in part["recorders"]}["Recorder A"]
            step(
                round(float(part_a["unverified_seconds"])) == 3600
                and round(float(part_a["recovered_seconds"])) == 0
                and abs(float(part_a["coverage_ratio"]) - 0.7083) < 0.0001,
                "MNVR-045: Recorder A stays unverified while any of its cameras is unrecovered",
                json.dumps(part_a, default=str),
            )
            step(
                [(x["affected_camera_count"], hm(x["start"]), hm(x["end"]))
                 for x in part["impact_windows"]]
                == [(2, "10:00", "10:30"), (1, "10:30", "10:45"), (2, "10:45", "11:00")],
                "MNVR-045: during the recovered window only the unrecovered camera is affected",
                json.dumps(part["impact_windows"], default=str),
            )
            cur.execute("delete from recovery_intervals where site_id=%s", (sa,))
            cur.execute(
                """insert into recovery_intervals(
                     tenant_id,site_id,agent_id,recorder_id,
                     started_at,ended_at,status,cameras,recovered_count
                   ) values (%s,%s,%s,%s,%s,%s,'recovered','{}'::uuid[],0)""",
                (ta, sa, agent_a, rec_a, rec_start, rec_end),
            )
            empty = facts_for(start, end)
            step(
                round(float(empty["recovered_camera_seconds"])) == 0
                and round(float(empty["unverified_camera_seconds"])) == 7200,
                "MNVR-045: a recovered interval naming no camera restores nothing",
                json.dumps({k: empty[k] for k in (
                    "recovered_camera_seconds", "unverified_camera_seconds")}),
            )

            # MNVR-016: the site PC is off 11:15-11:45 (server watchdog) and the
            # Agent reports a 09:20-09:30 observation gap (PC asleep). Both
            # recorders' last health said reachable, so no recorder interval
            # exists; their cameras were still unverified.
            reset_window()
            cur.execute(
                """insert into agent_unreachable_intervals(
                     tenant_id,site_id,agent_id,started_at,ended_at
                   ) values (%s,%s,%s,%s,%s)""",
                (ta, sa, agent_a, at(11, 15), at(11, 45)),
            )
            cur.execute(
                """insert into agent_coverage_gaps(
                     tenant_id,site_id,agent_id,started_at,ended_at,cause
                   ) values (%s,%s,%s,%s,%s,'observation_gap')""",
                (ta, sa, agent_a, at(9, 20), at(9, 30)),
            )
            pc = facts_for(start, end)
            step(
                round(float(pc["fully_unverified_seconds"])) == 2400
                and round(float(pc["partial_unverified_seconds"])) == 0
                and pc["max_affected_cameras"] == 3
                and round(float(pc["unverified_camera_seconds"])) == 7200
                and abs(float(pc["camera_coverage_ratio"]) - 0.7778) < 0.0001,
                "MNVR-016: an Agent/PC outage leaves every recorder's cameras unverified",
                json.dumps({k: pc[k] for k in (
                    "fully_unverified_seconds", "partial_unverified_seconds",
                    "max_affected_cameras", "unverified_camera_seconds",
                    "camera_coverage_ratio")}, default=str),
            )
            step(
                [(x["state"], x.get("cause")) for x in pc["impact_windows"]]
                == [("fully_unverified", "observation_gap"),
                    ("fully_unverified", "agent_unreachable")],
                "MNVR-016: whole-site impact windows carry the site-level cause",
                json.dumps(pc["impact_windows"], default=str),
            )
            step(
                len(pc["recorders"]) == 2
                and all(round(float(r["unverified_seconds"])) == 2400
                        and [g["cause"] for g in r["gaps"]]
                        == ["observation_gap", "agent_unreachable"]
                        for r in pc["recorders"]),
                "MNVR-016: each recorder lists the Agent gaps with their cause",
                json.dumps(pc["recorders"], default=str),
            )

            # MNVR-016: recorder health that has gone silent becomes unknown.
            # Recorder B reports healthy at 09:30, then nothing until 10:40:
            # 09:45-10:40 (past the 15-minute freshness window) is recorded as
            # unknown when the 10:40 report arrives.
            reset_window()
            cur.execute(
                """update recorder_health
                      set nvr_reachable=true,nvr_auth_ok=true,reason_code='ok',
                          updated_at=%s
                    where recorder_id=%s""",
                (at(9, 30), rec_b),
            )
            cur.execute("delete from recorder_coverage_intervals where site_id=%s", (sa,))
            cur.execute(
                "update recorder_health set updated_at=%s where recorder_id=%s",
                (at(10, 40), rec_b),
            )
            stale_rows = cur.execute(
                """select started_at,ended_at,cause
                     from recorder_coverage_intervals
                    where recorder_id=%s order by started_at""",
                (rec_b,),
            ).fetchall()
            step(
                [(r[0], r[1], r[2]) for r in stale_rows]
                == [(at(9, 45), at(10, 40), "health_stale")],
                "MNVR-016: a past silent stretch of recorder health is recorded as unknown",
                str(stale_rows),
            )
            # Failover: a second Agent reports Recorder B at 10:50, then the
            # first Agent at 11:00. Recorder B was never silent for 15 minutes,
            # so no further unknown time is recorded.
            agent_a2 = add_agent(ta, sa, "coverage-agent-a2", "a2")
            cur.execute(
                """insert into recorder_health(
                     recorder_id,agent_id,tenant_id,site_id,
                     nvr_reachable,nvr_auth_ok,reason_code,updated_at
                   ) values (%s,%s,%s,%s,true,true,'ok',%s)""",
                (rec_b, agent_a2, ta, sa, at(10, 50)),
            )
            cur.execute(
                """update recorder_health set updated_at=%s
                    where recorder_id=%s and agent_id=%s""",
                (at(11, 0), rec_b, agent_a),
            )
            step(
                cur.execute(
                    """select count(*) from recorder_coverage_intervals
                        where recorder_id=%s and cause='health_stale'""",
                    (rec_b,),
                ).fetchone()[0] == 1,
                "MNVR-016: reports from another Agent keep a recorder's health fresh",
            )
            # Recorder B's newest health is 11:00, so 11:15-12:00 is unknown too.
            stale = facts_for(start, end)
            stale_by_name = {r["name"]: r for r in stale["recorders"]}
            stale_b = stale_by_name["Recorder B"]
            stale_a = stale_by_name["Recorder A"]
            step(
                round(float(stale_b["unverified_seconds"])) == 6000
                and {g["cause"] for g in stale_b["gaps"]} == {"health_stale"}
                and round(float(stale_a["unverified_seconds"])) == 0,
                "MNVR-016: silent recorder health is unknown, never stale LIVE",
                json.dumps(stale["recorders"], default=str),
            )

            # Disabling and re-enabling a recorder must not erase its silent
            # stretch. Recorder B last reported 3 hours ago; it is retired and
            # re-added (registry trigger opens a fresh UNKNOWN at re-enable),
            # then reports healthy. Its silence from last report + 15 minutes
            # stays unknown instead of counting as LIVE.
            reset_window()
            cur.execute(
                "delete from recorder_health where recorder_id=%s and agent_id<>%s",
                (rec_b, agent_a),
            )
            cur.execute(
                """update recorder_health
                      set nvr_reachable=true,nvr_auth_ok=true,reason_code='ok',
                          updated_at=case when recorder_id=%s
                                          then now()-interval '3 hours' else now() end
                    where recorder_id in (%s,%s) and agent_id=%s""",
                (rec_b, rec_a, rec_b, agent_a),
            )
            cur.execute(
                """update recorders set coverage_tracking_started_at=now()-interval '4 hours'
                    where site_id=%s""",
                (sa,),
            )
            cur.execute("delete from recorder_coverage_intervals where site_id=%s", (sa,))
            cur.execute("update recorders set is_configured=false where id=%s", (rec_b,))
            cur.execute("update recorders set is_configured=true where id=%s", (rec_b,))
            cur.execute(
                "update recorder_health set updated_at=now() where recorder_id=%s and agent_id=%s",
                (rec_b, agent_a),
            )
            readd = cur.execute(
                """select wl_site_recorder_coverage_facts(
                          %s,now()-interval '4 hours',now())""",
                (sa,),
            ).fetchone()[0]
            readd_b = {r["name"]: r for r in readd["recorders"]}["Recorder B"]
            step(
                round(float(readd_b["unverified_seconds"])) == 9900
                and "health_stale" in {g["cause"] for g in readd_b["gaps"]},
                "a disabled and re-enabled recorder keeps its silent stretch unknown",
                json.dumps(readd_b, default=str)[:400],
            )

            # Exact ACLs.
            def execute_grantees(sig):
                rows = cur.execute(
                    """select case when a.grantee=0 then 'PUBLIC'
                                    else a.grantee::regrole::text end,
                              p.proowner::regrole::text
                         from pg_proc p,
                              aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                        where p.oid=%s::regprocedure
                          and a.privilege_type='EXECUTE'""",
                    (sig,),
                ).fetchall()
                owner = rows[0][1] if rows else None
                return {g for g, _ in rows if g != owner}

            got = execute_grantees(
                "public.wl_my_site_recorder_coverage(uuid,timestamptz,timestamptz)"
            )
            step(
                got == {"authenticated"},
                "customer recorder-coverage RPC is authenticated only",
                str(sorted(got)),
            )
            for sig in (
                "public.wl_site_recorder_coverage_facts(uuid,timestamptz,timestamptz)",
                "public.wl_set_recorder_coverage_state(uuid,uuid,uuid,boolean,text,timestamptz)",
                "public.wl_site_coverage_legacy_classes(uuid,timestamptz,timestamptz)",
            ):
                got = execute_grantees(sig) - {"service_role"}  # 0179: server role only
                step(got == set(), f"{sig} is owner-only", str(sorted(got)))

        finally:
            conn.rollback()

    passed = sum(1 for s in STEPS if s)
    print(f"\n  {passed}/{len(STEPS)} steps passed")
    return 0 if passed == len(STEPS) else 1


if __name__ == "__main__":
    sys.exit(run())
