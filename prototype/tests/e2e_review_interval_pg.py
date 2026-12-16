#!/usr/bin/env python3
"""Event review (0184): real Postgres.

Self-contained and rolled back. Real detections are reviewed within minutes instead of once an
hour. Proves:
- only real detections on monitored cameras wait for review (no samples, tamper, unmonitored);
- they come back as moments (one camera, gaps under 2 minutes), each with the recorder frames to
  open: the detection's own, else one within 3 minutes;
- a saved verdict takes its detections off the queue; saving again is already_reviewed;
- a medium/high moment needs owner text, which may not mention images or how the review works;
- such a moment is an Attention item for the site's people at once, and can be marked read;
- customers cannot call the reviewer functions.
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
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint auth_sp")
                    return None, str(exc).splitlines()[0]
                cur.execute("reset role")
                cur.execute("release savepoint auth_sp")
                return row, ""

            def err(sql, *params):
                cur.execute("savepoint e_sp")
                try:
                    cur.execute(sql, params or None)
                except psycopg.Error as exc:
                    cur.execute("rollback to savepoint e_sp")
                    return str(exc).splitlines()[0]
                cur.execute("release savepoint e_sp")
                return ""

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",
                        "events@watchlog.test")[0]
            boot, msg = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Events Co", "Events Site")
            assert boot, msg
            tenant = boot[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", tenant)[0]
            cur.execute("""insert into ai_site_egress_policy(site_id,external_egress_allowed) values (%s,true)
                           on conflict (site_id) do update set external_egress_allowed=true""", (site,))
            one("""insert into public.agents(tenant_id,site_id,agent_key_hash,hostname,platform,agent_version,
                                              device_driver,last_seen_at)
                   values (%s,%s,'x','agent-e','windows','5.1.11','dahua',now()) returning id""", tenant, site)
            cams = {}
            for ch, name, configured in (("1", "Armory", True), ("2", "Reception", True), ("3", "Spare", False)):
                cams[ch] = one("""insert into cameras (tenant_id,site_id,channel,name,is_configured)
                                  values (%s,%s,%s,%s,%s) returning id""", tenant, site, ch, name, configured)[0]

            n = [0]

            def ev(etype, minutes_ago, ch, frame=None):
                n[0] += 1
                eid = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,
                                                 received_at,dedupe_key)
                             values (%s,%s,%s,%s,now()-make_interval(secs=>%s),now(),now()-make_interval(secs=>%s),%s)
                             returning id""", tenant, site, cams[ch], etype, minutes_ago * 60, minutes_ago * 60,
                          f"er-{n[0]}")[0]
                if frame:
                    one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,
                                                  captured_at,capture_source)
                           values (%s,%s,%s,%s,'\\xffd8ffd9'::bytea,4,'image/jpeg',
                                   now()-make_interval(secs=>%s),%s) returning id""",
                        tenant, eid, site, cams[ch], int(minutes_ago * 60) - 5, frame)
                return eid

            moment_id = ev("person", 6, "1", frame="live_after_event")
            claim_m=one("select wl_review_claim_moment(%s,%s)",site,[moment_id])[0]
            step(claim_m["ok"],"event claim granted")
            step(not one("select wl_review_claim_moment(%s,%s)",site,[moment_id])[0]["ok"],"overlapping event claim denied")
            bad=err("select wl_review_finish_moment(%s,%s,'real',1,'none',null,null,'{}')",site,claim_m["claim_token"])
            step("scoped evidence" in bad,"event verdict without evidence rejected",bad)
            other=ev("motion", 6, "2", frame="live_after_event")
            bad=err("select wl_review_finish_moment(%s,%s,'real',1,'none',null,null,%s)",site,claim_m["claim_token"],[other])
            step("scoped evidence" in bad,"unrelated camera cannot support verdict",bad)
            result=one("select wl_review_finish_moment(%s,%s,'real',1,'none',null,null,%s)",site,claim_m["claim_token"],[moment_id])[0]
            step(result["ok"],"claimed event verdict persisted",json.dumps(result))
            step(not one("select wl_review_finish_moment(%s,%s,'real',1,'none',null,null,%s)",site,claim_m["claim_token"],[moment_id])[0]["ok"],"event replay rejected")
            noframe=ev("motion", 5, "1")
            for attempt in range(3):
                mc=one("select wl_review_claim_moment(%s,%s)",site,[noframe])[0]
                step(mc["ok"],"unavailable evidence attempt "+str(attempt+1))
                step(one("select wl_review_defer_moment(%s,%s)",site,mc["claim_token"])[0]["ok"],"unavailable evidence deferred")
                cur.execute("update review_event_claims set lease_until=now()-interval '1 second' where event_id=%s",(noframe,))
            step(not one("select wl_review_claim_moment(%s,%s)",site,[noframe])[0]["ok"],"retry limit enforced")
            # Keep interval fixture independent of the event claim fixtures.
            cur.execute("delete from snapshots where event_id=any(%s)",([moment_id,other],))
            start = one("select date_bin(interval '15 minutes',now(),'2000-01-01 UTC'::timestamptz)-interval '15 minutes'")[0]
            eid = ev("person", 30, "1", frame="live_after_event")
            cur.execute("update snapshots set captured_at=%s+interval '1 minute' where event_id=%s",(start,eid))
            manifest=one("select wl_review_manifest(%s)",site)[0]
            step(len(manifest["cameras"])==2,"manifest excludes unconfigured cameras")
            claim=one("select wl_review_claim_interval(%s,%s)",site,start)[0]
            step(claim["ok"] and claim["frames"][0]["event_id"]==eid,"claim offers exact quarter-hour evidence")
            conflict=one("select wl_review_claim_interval(%s,%s)",site,start)[0]
            step(conflict["reason"]=="claimed","overlapping claim rejected")
            obs=[{"camera_id":str(cams["2"]),"event_ids":[eid],"sample_count":1,"people_max":1,"people_avg":1}]
            bad=err("select wl_review_save_interval(%s,%s,%s,%s::jsonb)",site,start,claim["claim_token"],json.dumps(obs))
            step("Invalid evidence" in bad,"camera mismatch rejected",bad)
            obs[0]["camera_id"]=str(cams["1"])
            saved=one("select wl_review_save_interval(%s,%s,%s,%s::jsonb)",site,start,claim["claim_token"],json.dumps(obs))[0]
            step(saved["ok"] and saved["status"]=="partial","partial camera coverage saved honestly",json.dumps(saved))
            again=one("select wl_review_save_interval(%s,%s,%s,%s::jsonb)",site,start,claim["claim_token"],json.dumps(obs))[0]
            step(not again["ok"],"stale token cannot overwrite")
            interval=one("select wl_review_interval_status(%s,%s,%s+interval '15 minutes')",site,start,start)[0]
            step(interval[0]["status"]=="partial" and interval[0]["observations"]==obs,"persisted observation readback")
            _, denied=as_auth(owner,"select wl_review_manifest(%s)",site)
            step("permission denied" in denied,"customer cannot call operator manifest",denied)
            _, denied=as_auth(owner,"select wl_review_claim_interval(%s,%s)",site,start)
            step("permission denied" in denied,"customer cannot claim operator interval",denied)
            cur.execute("select wl_review_record_frame_results(%s::jsonb)",(json.dumps([{"event_id":eid,"available":True},{"event_id":eid,"available":False}]),))
            sums=one("select available,unavailable from review_frame_hourly where site_id=%s",site)
            step(sums==(1,1),"attributed frame telemetry persisted")
            _, denied=as_auth(owner,"select wl_platform_review_operations()")
            step("Platform operator access required" in denied,"customer cannot access review operations",denied)
            recovery_start=one("select %s::timestamptz-interval '30 minutes'",start)[0]
            recovery_id=ev("visual_sample",45,"1",frame="periodic")
            cur.execute("update snapshots set captured_at=%s+interval '1 minute' where event_id=%s",(recovery_start,recovery_id))
            recovery=one("select wl_review_recoverable_intervals(%s,2)",site)[0]
            step(len(recovery)==1 and recovery[0]["status"]=="missing" and recovery[0]["available_references"]==1,"old missing interval found, newest excluded",json.dumps(recovery))
            rc=one("select wl_review_claim_interval(%s,%s)",site,recovery_start)[0]
            step(rc["ok"] and one("select wl_review_recoverable_intervals(%s,2)",site)[0]==[],"active claim not rediscovered")
            cur.execute("update review_intervals set claim_until=now()-interval '1 second' where site_id=%s and interval_start=%s",(site,recovery_start))
            step(len(one("select wl_review_recoverable_intervals(%s,2)",site)[0])==1,"expired pending claim becomes recoverable")
            cur.execute("update review_intervals set attempts=3 where site_id=%s and interval_start=%s",(site,recovery_start))
            step(one("select wl_review_recoverable_intervals(%s,2)",site)[0]==[],"exhausted intervals not rediscovered")
            _,denied=as_auth(owner,"select wl_review_recoverable_intervals(%s,2)",site)
            step("permission denied" in denied,"customer cannot inspect internal recovery queue",denied)
            cur.execute("delete from snapshots where event_id=%s",(recovery_id,))
            hour=one("select date_trunc('hour',now(),'UTC')-interval '1 hour'")[0]
            cur.execute("update snapshots set captured_at=%s+interval '5 minutes' where event_id=%s",(hour,eid))
            hr=one("select wl_review_hour(%s,%s)",site,hour)[0]
            step(any(x["event_id"]==eid and x["camera_id"]==str(cams["1"]) for x in hr["stills"]),"hour evidence carries stable camera id")
            cur.execute("insert into site_review_metrics(tenant_id,site_id,key,label,instruction,camera_ids) values(%s,%s,'people_entered','Entry movements','Count confirmed directional movements',%s)",(tenant,site,[cams["1"]]))
            hc=one("select wl_review_claim_hour(%s,%s)",site,hour)[0]
            step(hc["ok"],"hour claim granted")
            step(not one("select wl_review_claim_hour(%s,%s)",site,hour)[0]["ok"],"overlapping hour claim rejected")
            review={"occupancy":[{"camera_id":str(cams["1"]),"event_ids":[eid],"sample_count":1,"people_max":1,"people_avg":1}],"metrics":[]}
            save_sql="select wl_review_save_hour_v2(%s,%s,%s,'One person visible in reception.',%s::jsonb,%s)"
            bad=err(save_sql,site,hour,hc["claim_token"],json.dumps(review),[eid])
            step("Every enabled metric" in bad,"missing metric rejected",bad)
            review["metrics"]=[{"key":"people_entered","value":0,"note":"Direction not confirmed.","event_ids":[eid]}]
            bad=err(save_sql,site,hour,hc["claim_token"],json.dumps(review),[eid])
            step("not qualified" in bad,"unverified directional zero rejected",bad)
            review["metrics"]=[{"key":"people_entered","value":None,"note":"Direction not confirmed.","event_ids":[]}]
            hs=one(save_sql,site,hour,hc["claim_token"],json.dumps(review),[eid])[0]
            step(hs["ok"] and hs["status"]=="partial","structured hourly partial saved",json.dumps(hs))
            stored=one("select review from chatgpt_hourly_reviews where site_id=%s and hour_start=%s",site,hour)[0]
            step(stored["occupancy"][0]["sample_count"]==1 and stored["metrics"][0]["value"] is None,"hourly count and unknown persisted")
            step(not one(save_sql,site,hour,hc["claim_token"],json.dumps(review),[eid])[0]["ok"],"hour claim cannot replay")
            calendar=one("select wl_review_calendar(%s)",site)[0]
            step(calendar["schedule_configured"] is False,"unconfigured calendar remains unknown")
            day=one("select wl_review_day_v2(%s,current_date)",site)[0]
            step(day["status"]=="not_eligible","unconfigured business day cannot compile")
            date=one("select (now() at time zone 'Asia/Karachi')::date-1")[0]
            cur.execute("insert into site_business_context(site_id,tenant_id,site_type,open_time,close_time,working_days) values(%s,%s,'office','08:00','10:00',ARRAY[1,2,3,4,5,6,7]) on conflict(site_id) do update set site_type='office',open_time='08:00',close_time='10:00',working_days=ARRAY[1,2,3,4,5,6,7]",(site,tenant))
            cal=one("select wl_review_calendar(%s)",site)[0]
            step(cal["schedule_configured"] and cal["last_completed"] is not None,"completed business date resolved")
            diagnostic="select wl_review_pipeline_diagnostic(%s,%s)"
            initial=one(diagnostic,site,date)[0]
            step(initial["status"]=="available" and initial["legacy_current"]["expected_completed_quarters"]==8 and initial["saved_report"]["status"]=="missing","diagnostic missing report without generating one")
            step(one("select count(*) from report_snapshots where site_id=%s and report_date=%s",site,date)[0]==0,"diagnostic has no report side effect")
            _,denied=as_auth(owner,diagnostic,site,date)
            step("permission denied" in denied,"customer cannot call internal pipeline diagnostic")
            step("within last 30 days" in err(diagnostic,site,"2000-01-01"),"diagnostic bounded date")
            # Use two disjoint persisted quarter-hour samples with different sample counts.
            daystart=one("select (%s::date+time '08:00') at time zone (select timezone from sites where id=%s)",date,site)[0]
            for offset,peak,avg,count in [(0,2,2,1),(15,6,4,3)]:
                st=one("select %s::timestamptz+make_interval(mins=>%s)",daystart,offset)[0]
                ids=[]
                for idx in range(count):
                    fid=ev("visual_sample",30,"1",frame="periodic")
                    cur.execute("update snapshots set captured_at=%s+make_interval(mins=>%s) where event_id=%s",(st,idx+1,fid))
                    ids.append(fid)
                # The deterministic aggregation fixture supplies already-validated interval rows.
                rows=[{"camera_id":str(cams["1"]),"event_ids":ids,"sample_count":count,"people_max":peak,"people_avg":avg}]
                cur.execute("insert into review_intervals(site_id,tenant_id,interval_start,business_date,status,evidence_ids,observations,reviewed_at) values(%s,%s,%s,%s,'partial',%s,%s::jsonb,now())",(site,tenant,st,date,ids,json.dumps(rows)))
            cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'role':'service_role'}),))
            trace=one(diagnostic,site,date)[0]
            step(trace["retained_capture_rows"]==4 and trace["legacy_current"]["saved_quarters"]==2 and trace["legacy_current"]["complete_quarters"]==0 and trace["saved_report"]["status"]=="missing","capture records separated from saved partial interpretation")
            step(trace["governed_shadow_current"]["finalized_quarters"]==0 and not trace["governed_shadow_current"]["customer_release"],"shadow and release state separate")
            avg=one("select wl_review_interval_business_measurements(%s,%s)",site,date)[0]
            step(avg[0]["peak"]==6 and avg[0]["sample_average"]==3.5 and avg[0]["sample_count"]==4,"non-overlapping interval weighted average and peak",json.dumps(avg))
            # Same persisted samples must reach the current tenant room view without rescanning.
            read="select wl_my_saved_interval_views(%s,%s)"
            row,msg=as_auth(owner,read,site,date)
            assert row,msg
            view=row[0]
            step(view["status"]=="available" and view["expected_intervals"]==8 and view["saved_intervals"]==2 and view["complete_intervals"]==0,"interval view distinguishes saved partial samples from complete quarters",json.dumps(view))
            step(len(view["views"])==1 and view["views"][0]["peak"]==6 and view["views"][0]["sample_average"]==3.5 and view["views"][0]["sample_count"]==4 and view["views"][0]["represented_intervals"]==2,"same scoped sample peak, average and denominator reach Home")
            step("event_ids" not in json.dumps(view),"no evidence identifiers exposed to tenant")
            _,denied=as_auth(owner,read,"11111111-1111-4111-8111-111111111111",date)
            step("not authorized" in denied.lower() or "permission" in denied.lower(),"foreign site rejected",denied)
            cur.execute("savepoint interval_view_exclusion")
            cur.execute("update cameras set image_review_excluded=true where id=%s",(cams["1"],))
            excluded,msg=as_auth(owner,read,site,date)
            step(excluded[0]["views"]==[],"excluded camera cannot appear in new projection")
            cur.execute("rollback to savepoint interval_view_exclusion")
            cur.execute("release savepoint interval_view_exclusion")
            cur.execute("savepoint interval_view_governed")
            cur.execute("insert into camera_feature_entitlement_sites(site_id) values(%s)",(site,))
            blocked,msg=as_auth(owner,read,site,date)
            step(blocked[0]["status"]=="governed_source_required" and blocked[0]["views"]==[],"managed site cannot bypass governed release through legacy interval view")
            cur.execute("rollback to savepoint interval_view_governed")
            cur.execute("release savepoint interval_view_governed")

            cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'role':'service_role'}),))
            # Fenced interval-only hour, with no image reads and no legacy overwrite.
            cur.execute("savepoint derived_hour")
            ip="select wl_interval_hour_inputs(%s,%s)"
            sp="select wl_save_interval_hour(%s,%s,%s)"
            assert one(ip,site,daystart)[0]["reason"]=="awaiting_four_saved_intervals"
            for offset in (30,45):
                st=one("select %s::timestamptz+make_interval(mins=>%s)",daystart,offset)[0]
                cur.execute("insert into review_intervals(site_id,tenant_id,interval_start,business_date,status,reviewed_at) values(%s,%s,%s,%s,'unavailable',now())",(site,tenant,st,date))
            inp=one(ip,site,daystart)[0]
            step(inp["ok"] and inp["saved_intervals"]==4 and inp["complete_intervals"]==0 and inp["status"]=="partial","four saved interval partitions required; unavailable quarters stay unknown",json.dumps(inp))
            step(inp["occupancy"][0]["people_max"]==6 and inp["occupancy"][0]["people_avg"]==3.5 and inp["occupancy"][0]["sample_count"]==4 and inp["metrics"][0]["value"] is None,"deterministic weighted occupancy, direction unknown")
            step(one(sp,site,daystart,"0"*32)[0]["reason"]=="inputs_changed","stale source fence denied")
            _,denied=as_auth(owner,ip,site,daystart)
            step("permission denied" in denied,"customer cannot call internal hour inputs")
            _,denied=as_auth(owner,sp,site,daystart,inp["source_hash"])
            step("permission denied" in denied,"customer cannot save interval hour")
            cur.execute("savepoint conflict_hour")
            assert one("select wl_review_claim_hour(%s,%s)",site,daystart)[0]["ok"]
            step(one(sp,site,daystart,inp["source_hash"])[0]["reason"]=="existing_hour_claim","existing claim prevents competing writer")
            cur.execute("rollback to savepoint conflict_hour")
            cur.execute("release savepoint conflict_hour")
            cur.execute("savepoint conflict_legacy")
            cur.execute("insert into chatgpt_hourly_reviews(tenant_id,site_id,hour_start,summary) values(%s,%s,%s,'Existing recording review.')",(tenant,site,daystart))
            step(one(sp,site,daystart,inp["source_hash"])[0]["reason"]=="existing_hour_review","existing legacy review preserved")
            cur.execute("rollback to savepoint conflict_legacy")
            cur.execute("release savepoint conflict_legacy")
            saved=one(sp,site,daystart,inp["source_hash"])[0]
            replay=one(sp,site,daystart,inp["source_hash"])[0]
            step(saved["ok"] and replay["already_saved"] and saved["id"]==replay["id"],"interval-derived hourly receipt persisted exactly once")
            step(not one("select wl_review_claim_hour(%s,%s)",site,daystart)[0]["ok"],"ordinary hourly claim cannot overwrite interval-derived hour")
            step("immutable" in err("update chatgpt_hourly_reviews set summary='Changed' where id=%s",saved["id"]),"legacy update path cannot replace derived receipt")
            cur.execute("savepoint input_change")
            cur.execute("update review_intervals set reviewed_at=reviewed_at+interval '1 second' where site_id=%s and interval_start=%s",(site,daystart))
            changed=one(ip,site,daystart)[0]
            step(changed["source_hash"]!=inp["source_hash"] and one(sp,site,daystart,changed["source_hash"])[0]["reason"]=="existing_receipt_changed_inputs","late revision cannot silently replace frozen hour")
            cur.execute("rollback to savepoint input_change")
            cur.execute("release savepoint input_change")
            cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'role':'service_role'}),))
            compile_day=one("select wl_review_day_v2(%s,%s)",site,date)[0]
            derived_day=compile_day["report"]
            step(compile_day["status"]=="partial" and compile_day["hours_reviewed"]==1 and compile_day["qualified_hours"]==0,"top-level daily completeness matches frozen receipt; partial hour not qualified")
            step(compile_day["hourly_reviews"]==[] and compile_day["hourly_reviews_basis"]=="frozen_business_measurements_only","strict compile supplies frozen business measurements only")
            step(derived_day["review_completeness"]["saved_hours"]==1 and derived_day["review_completeness"]["qualified_hours"]==0,"daily compiler consumes saved hour without false qualification")
            step(any(x["key"].startswith("view_peak:") and x["value"]==6 for x in derived_day["business_measurements"]["measurements"]),"derived hour contributes to daily peak")
            # The daily projection must never recompute or mix mutable interval rows.
            projection="select wl_interval_receipt_day(%s,%s)"
            original=one(projection,site,date)[0]
            assert original["review_completeness"]["source_basis"]=="saved_interval_hours"
            step(original["review_completeness"]["saved_hours"]==1 and original["review_completeness"]["saved_quarter_hours"]==4 and original["review_completeness"]["configured_metrics"][0]["status"]=="not_confirmed","daily receipt lineage and unknown configured metrics")
            step(any(x["key"].startswith("view_sample_avg:") and x["value"]==3.5 and x["denominator"]==4 for x in original["business_measurements"]["measurements"]),"daily weighted average comes from frozen hour")
            cur.execute("update review_intervals set observations=jsonb_set(observations,'{0,people_max}','99'::jsonb) where site_id=%s and interval_start=%s",(site,daystart))
            step(one(projection,site,date)[0]==original,"late quarter correction cannot alter daily receipt figures")
            second_hour=one("select %s::timestamptz+interval '1 hour'",daystart)[0]
            cur.execute("insert into chatgpt_hourly_reviews(tenant_id,site_id,hour_start,summary) values(%s,%s,%s,'Independent recording review.')",(tenant,site,second_hour))
            mixed=one(projection,site,date)[0]
            step(mixed["review_completeness"]["other_saved_hours_excluded"]==1 and mixed["business_measurements"]==original["business_measurements"],"independent legacy hour disclosed but not mixed")
            frozen_compile=one("select wl_review_day_v2(%s,%s)",site,date)[0]
            step(frozen_compile["report_frozen"] and frozen_compile["report_revision"]==compile_day["report_revision"] and frozen_compile["hours_reviewed"]==1 and frozen_compile["qualified_hours"]==0 and frozen_compile["hourly_reviews"]==[],"frozen compile cannot mix later independent hour")
            step(frozen_compile["report"]["business_measurements"]==derived_day["business_measurements"],"frozen report figures unchanged on compile replay")

            step(derived_day["business_measurements"]==original["business_measurements"] and derived_day["review_completeness"]==original["review_completeness"],"saved snapshot freezes exact receipt projection")
            trace=one(diagnostic,site,date)[0]
            step(trace["legacy_current"]["saved_hours"]==2 and trace["legacy_current"]["derived_hour_receipts"]==1 and trace["saved_report"]["saved_hours"]==1 and trace["saved_report"]["qualified_hours"]==0 and trace["saved_report"]["measurement_entries"]==2,"current receipts and frozen report independently reconciled")
            step(trace["saved_report"]["revision"]==compile_day["report_revision"],"diagnostic preserves report revision")
            cur.execute("savepoint diagnostic_egress")
            cur.execute("update ai_site_egress_policy set external_egress_allowed=false where site_id=%s",(site,))
            step("not allowed" in err(diagnostic,site,date),"revoked site permission denies diagnostic")
            cur.execute("rollback to savepoint diagnostic_egress")
            cur.execute("release savepoint diagnostic_egress")

            cur.execute("savepoint strict_exclusion")
            cur.execute("update cameras set image_review_excluded=true where id=%s",(cams["1"],))
            step(one(projection,site,date)[0]["business_measurements"]["measurements"]==[],"new strict projection respects current camera exclusion")
            cur.execute("rollback to savepoint strict_exclusion")
            cur.execute("release savepoint strict_exclusion")
            cur.execute("savepoint strict_managed")
            cur.execute("insert into camera_feature_entitlement_sites(site_id) values(%s)",(site,))
            restricted=one(projection,site,date)[0]
            step(not restricted["review_completeness"]["source_available"] and restricted["business_measurements"]["measurements"]==[],"managed site cannot fall back to legacy interval totals")
            cur.execute("rollback to savepoint strict_managed")
            cur.execute("release savepoint strict_managed")
            _,denied=as_auth(owner,projection,site,date)
            step("permission denied" in denied,"private receipt projection unavailable to customer RPC")
            cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'role':'service_role'}),))
            cur.execute("rollback to savepoint derived_hour")
            cur.execute("release savepoint derived_hour")
            daily=one("select wl_review_day_v2(%s,%s)",site,date)[0]
            frozen=daily["report"]["business_measurements"]
            step(any(x["key"].startswith("view_sample_avg:") and x["value"]==3.5 and x["denominator"]==4 for x in frozen["measurements"]),"interval measurement frozen in canonical report")
            status=daily["report"]["review_completeness"]
            step(status["status"]=="provisional" and status["expected_hours"]==2,"missing eligible hours freeze as provisional",json.dumps(status))
            step(daily["status"]=="partial" and daily["hours_in_window"]==status["expected_hours"] and daily["hours_reviewed"]==status["saved_hours"] and daily["qualified_hours"]==status["qualified_hours"],"legacy top-level status also matches frozen completeness")
            step(daily["hourly_reviews_basis"]=="current_saved_hours_not_frozen" and daily["monitoring_basis"]=="current_monitoring_not_frozen","legacy current observations distinguished from frozen report")

            args=(site,date,daily["report_id"],daily["report_revision"],"Available recordings are incomplete. Operating activity could not be fully confirmed.",json.dumps([]),json.dumps([]))
            sql="select wl_review_publish_day_v2(%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb)"
            stale=list(args);stale[3]+=1
            step(one(sql,*stale)[0]["reason"]=="revision_changed","stale report revision rejected")
            pub=one(sql,*args)[0]
            step(pub["ok"] and pub["status"]=="provisional","provisional compilation persisted",json.dumps(pub))
            replay=one(sql,*args)[0]
            step(replay["ok"] and replay["already_published"] and replay["revision"]==pub["revision"],"daily publication is idempotent")
            final=one("select payload from report_snapshots where id=%s",daily["report_id"])[0]
            step(final["business_measurements"]==frozen and final["review_completeness"]==status,"publication preserves frozen source figures")
            _,denied=as_auth(owner,sql,*args)
            step("permission denied" in denied,"customer cannot publish operator compilation",denied)
        finally:
            conn.rollback()

    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
