#!/usr/bin/env python3
"""Recorded video for Ask WatchLog questions, and clips every browser plays (0187): real Postgres.

Self-contained and rolled back. Proves:
- every review run can find sites with open requests;
- the reviewer asks for recorded video for a request: one camera by channel, 5-60 s, ended and
  within 24 hours, at most 3 per request; the clip goes to that camera's recorder and is kept 3 days;
- the server finisher takes ready clips (review clips first), refuses a clip that changed under it,
  replaces the recorder's video with H.264 MP4 and keeps frames; a failed finish keeps the clip;
- the reviewer sees each clip's status and frames, and answers with ready clips of that request
  attached to the conversation message;
- the customer plays the clip (owner and asker only for review clips, never another account);
- a clip links to exactly one of an event, an operations incident or a request;
- customers cannot call the reviewer or finisher functions.
"""
from __future__ import annotations

import hashlib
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
                s = one("select id from sites where tenant_id=%s order by created_at limit 1", t)[0]
                return uid, t, s

            owner, tenant, site = new_tenant("clips@watchlog.test", "Clips Site")
            other, other_tenant, other_site = new_tenant("clips-other@watchlog.test", "Other Site")
            viewer = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                         "clips-viewer@watchlog.test")[0]
            cur.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,'viewer')", (viewer, tenant))
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""", (site,))
            rec = one("""insert into recorders(tenant_id,site_id,local_key,display_name)
                         values (%s,%s,gen_random_uuid(),'NVR') returning id""", tenant, site)[0]
            cam = one("""insert into cameras(tenant_id,site_id,channel,name,is_configured,recorder_id)
                         values (%s,%s,'3','Armory Gate',true,%s) returning id""", tenant, site, rec)[0]
            unlinked = one("""insert into cameras(tenant_id,site_id,channel,name,is_configured)
                              values (%s,%s,'5','Unlinked',true) returning id""", tenant, site)[0]
            cur.execute("update cameras set recorder_id=null where id=%s", (unlinked,))   # a single recorder adopts new cameras

            conv = as_auth(owner, "select wl_ai_new_conversation(%s,%s)", site, "Cameras")[0][0]["id"]
            req = as_auth(owner, "select wl_review_request_create(%s,%s,%s)", site, conv,
                          "Show me who went to the armory gate at 8 pm")[0][0]["request_id"]

            sites = one("select wl_review_request_sites()")[0]
            step(any(s["site_id"] == str(site) and s["open_requests"] == 1 for s in sites),
                 "every review run can find the site with an open request", json.dumps(sites))

            start = one("select now() - interval '10 minutes'")[0]
            step("no recorder camera on channel" in err("select wl_review_request_clip(%s,'5',%s,30)", req, start)
                 and "no recorder camera on channel" in err("select wl_review_request_clip(%s,'9',%s,30)", req, start),
                 "a channel without a recorder camera is refused")
            step("5 to 60 seconds" in err("select wl_review_request_clip(%s,'3',%s,61)", req, start),
                 "a clip is at most 60 seconds")
            step("ended at least 10 seconds ago" in err("select wl_review_request_clip(%s,'3',now()-interval '20 seconds',30)", req)
                 and "within the last 24 hours" in err("select wl_review_request_clip(%s,'3',now()-interval '25 hours',30)", req),
                 "a clip must have ended and lie within 24 hours")
            c1 = one("select wl_review_request_clip(%s,'ch 3',%s,30)", req, start)[0]
            row = one("""select source, recorder_id, review_request_id, event_id, status,
                                expires_at > now() + interval '71 hours' from incident_clip_requests where id=%s""",
                      c1["clip_id"])
            step(c1["ok"] and c1["camera"] == "Armory Gate (ch 3)" and row == ("review", rec, req, None, "pending", True),
                 "the reviewer asks for recorded video by channel: routed to that recorder, kept 3 days", json.dumps(c1, default=str))
            c2 = one("select wl_review_request_clip(%s,'3',%s,20)", req, start)[0]
            c3 = one("select wl_review_request_clip(%s,'3',%s,20)", req, start)[0]
            step("at most 3 clips" in err("select wl_review_request_clip(%s,'3',%s,20)", req, start),
                 "at most 3 clips per request")
            clips = {c["clip_id"]: c for c in one("select wl_review_requests(%s)", site)[0][0]["clips"]}
            step(clips.get(c1["clip_id"], {}).get("status") == "pending" and len(clips) == 3,
                 "the request shows its clips and their status")

            # The site's Agent exports c1 and c2 (as wl_agent_complete_clip leaves them).
            def agent_ready(clip_id, data: bytes):
                cur.execute("insert into incident_clip_chunks(request_id,sequence_no,data,bytes) values (%s,0,%s,%s)",
                            (clip_id, data, len(data)))
                cur.execute("""update incident_clip_requests set status='ready', content_type='video/mp4', file_extension='mp4',
                               bytes=%s, sha256=%s, completed_at=now(), expires_at=now()+interval '24 hours' where id=%s""",
                            (len(data), hashlib.sha256(data).hexdigest(), clip_id))
            ev = one("""insert into events(tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                        values (%s,%s,%s,'person',now()-interval '1 hour',now(),now(),'cc-1') returning id""",
                     tenant, site, cam)[0]
            ev_clip = one("""insert into incident_clip_requests(tenant_id,event_id,site_id,camera_id,start_at,end_at)
                             values (%s,%s,%s,%s,now()-interval '61 minutes',now()-interval '60 minutes') returning id""",
                          tenant, ev, site, cam)[0]
            agent_ready(ev_clip, b"event-hevc")
            agent_ready(c1["clip_id"], b"hevc-original")
            agent_ready(c2["clip_id"], b"hevc-two")
            clips = {c["clip_id"]: c for c in one("select wl_review_requests(%s)", site)[0][0]["clips"]}
            step(clips[c1["clip_id"]]["status"] == "preparing", "a ready clip is 'preparing' until it is finished")

            job = one("select wl_clip_finisher_next()")[0]
            step(job and job["review"] and job["request_id"] in (c1["clip_id"], c2["clip_id"]) and job["chunks"] == 1,
                 "the finisher takes review clips before incident clips", json.dumps(job))
            if job["request_id"] != c1["clip_id"]:          # make c1 the one under test
                cur.execute("update incident_clip_requests set finish_state=null, finish_started_at=null where id=%s",
                            (job["request_id"],))
                cur.execute("update incident_clip_requests set finish_state='processing', finish_started_at=now() where id=%s",
                            (c1["clip_id"],))
                job = {"request_id": c1["clip_id"], "sha256": hashlib.sha256(b"hevc-original").hexdigest()}
            stale = one("select wl_clip_finisher_save(%s,%s,null,null,'h264','{}','{}')", c1["clip_id"], "0" * 64)[0]
            step(stale == {"ok": False, "reason": "clip_changed"}, "a clip that changed under the finisher is not overwritten")
            h264 = b"h264-part-1" + b"h264-part-2"
            saved = one("select wl_clip_finisher_save(%s,%s,%s,%s,'h264',%s,%s)", c1["clip_id"], job["sha256"],
                        [b"h264-part-1", b"h264-part-2"], hashlib.sha256(h264).hexdigest(),
                        [b"\xff\xd8jpeg0\xff\xd9", b"\xff\xd8jpeg1\xff\xd9"], [1500, 4500])[0]
            row = one("""select content_type, bytes, sha256, video_codec, finish_state,
                                (select count(*) from incident_clip_chunks where request_id=r.id),
                                (select string_agg(encode(data,'escape'),'' order by sequence_no) from incident_clip_chunks where request_id=r.id),
                                expires_at > now() + interval '71 hours'
                           from incident_clip_requests r where id=%s""", c1["clip_id"])
            step(saved["ok"] and saved["reencoded"] and saved["frames"] == 2
                 and row[:5] == ("video/mp4", len(h264), hashlib.sha256(h264).hexdigest(), "h264", "done")
                 and row[5] == 2 and row[6] == h264.decode() and row[7],
                 "the finisher replaces the recorder's video with H.264 MP4, keeps frames, and the clip 3 days",
                 json.dumps([str(x) for x in row]))

            job2 = one("select wl_clip_finisher_next()")[0]
            if job2 and job2["request_id"] == c2["clip_id"]:
                one("select wl_clip_finisher_fail(%s,'RuntimeError: no video stream')", c2["clip_id"])
            row2 = one("select status, finish_state, bytes from incident_clip_requests where id=%s", c2["clip_id"])
            step(row2 == ("ready", "failed", len(b"hevc-two")), "a clip the finisher cannot finish stays as the recorder sent it")

            clips = {c["clip_id"]: c for c in one("select wl_review_requests(%s)", site)[0][0]["clips"]}
            step(clips[c1["clip_id"]]["status"] == "ready" and clips[c1["clip_id"]]["frames"] == 2
                 and clips[c2["clip_id"]]["status"] == "ready_no_frames" and clips[c3["clip_id"]]["status"] == "pending",
                 "the reviewer sees ready, ready without frames and pending clips", json.dumps(list(clips.values()), default=str))
            fr = one("select wl_review_clip_frame(%s,1)", c1["clip_id"])[0]
            step(fr["camera"] == "Armory Gate (ch 3)" and fr["image_b64"] and one("select wl_review_clip_frame(%s,7)", c1["clip_id"])[0] is None,
                 "the reviewer opens a clip's frames, with camera and time")

            bad = err("select wl_review_answer_request(%s,'x','{}',%s::uuid[])", req, [str(c3["clip_id"])])
            bad2 = err("select wl_review_answer_request(%s,'x','{}',%s::uuid[])", req, [str(ev_clip)])
            step("only ready clips of this request" in bad and "only ready clips of this request" in bad2,
                 "only ready clips of this request can be attached", bad)
            ans = one("""select wl_review_answer_request(%s,'One person walked through the armory gate at 20:01. The recorded video is attached.',
                         '{}',%s::uuid[])""", req, [str(c1["clip_id"])])[0]
            payload = one("select payload from ai_messages where id=%s", ans["message_id"])[0]
            step(ans["ok"] and ans["clips"] == 1 and payload["clips"][0]["request_id"] == str(c1["clip_id"])
                 and payload["clips"][0]["camera"] == "Armory Gate (ch 3)",
                 "the answer is posted in the conversation with the clip attached", json.dumps(payload))

            mine, msg = as_auth(owner, "select wl_my_clip(%s)", c1["clip_id"])
            step(mine and mine[0]["playable"] and mine[0]["status"] == "ready" and mine[0]["chunks"] == 2,
                 "the customer can play the clip", msg or json.dumps(mine[0] if mine else None, default=str))
            chunk, _ = as_auth(owner, "select wl_incident_clip_chunk(%s,1)", c1["clip_id"])
            step(chunk and chunk[0]["data_b64"], "the customer downloads the clip in chunks")
            theirs, _ = as_auth(other, "select wl_my_clip(%s)", c1["clip_id"])
            viewers, _ = as_auth(viewer, "select wl_my_clip(%s)", c1["clip_id"])
            evc, _ = as_auth(viewer, "select wl_my_clip(%s)", ev_clip)
            step(theirs[0] is None and viewers[0] is None and evc[0] is not None and evc[0]["playable"] is False,
                 "another account never sees it; a review clip is for the asker and owners; H.265 is not marked playable")

            step("incident_clip_link_chk" in err("""insert into incident_clip_requests(tenant_id,event_id,review_request_id,site_id,camera_id,start_at,end_at)
                                                   values (%s,%s,%s,%s,%s,now()-interval '2 minutes',now()-interval '1 minute')""",
                                                tenant, ev, req, site, cam),
                 "a clip links to exactly one of event, incident or request")
            denied = [as_auth(owner, sql, *a)[1] for sql, a in (
                ("select wl_review_request_clip(%s,'3',now()-interval '5 minutes',20)", (req,)),
                ("select wl_clip_finisher_next()", ()),
                ("select wl_review_clip_frame(%s,0)", (c1["clip_id"],)))]
            step(all("permission denied" in d for d in denied), "customers cannot call the reviewer or finisher functions",
                 json.dumps(denied))
            if one("select exists(select 1 from pg_roles where rolname='watchlog_reviewer')")[0]:
                step(one("""select bool_and(has_function_privilege('watchlog_reviewer', f, 'execute')) from unnest(array[
                              'public.wl_review_request_sites()', 'public.wl_review_request_clip(bigint,text,timestamptz,integer)',
                              'public.wl_review_clip_frame(uuid,integer)',
                              'public.wl_review_answer_request(bigint,text,bigint[],uuid[])']) f""")[0],
                     "the reviewer role may call the clip functions")
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
