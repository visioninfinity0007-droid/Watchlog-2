#!/usr/bin/env python3
"""WL-36 shadow candidate acceptance against an explicitly disposable database.
No production credentials are read, no external media is accessed, fixtures roll back.
"""
import json
import os
import psycopg

assert os.environ.get("WL36_DISPOSABLE") == "1", "Explicit disposable database required"
assert os.environ.get("SUPABASE_DB_HOST") in ("127.0.0.1", "localhost"), "Loopback only"
assert os.environ.get("SUPABASE_DB_USER") == "wl36_test", "Dedicated fixture user required"
assert os.environ.get("SUPABASE_DB_PORT") == "55439", "Dedicated fixture port required"
assert os.environ.get("SUPABASE_DB_NAME") in ("postgres", "wl36_combined"), "Dedicated fixture database required"

def main():
    checks = []
    def check(value, label):
        assert value, label
        checks.append(label)
        print("PASS", label, flush=True)
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"], port=55439,
                         user="wl36_test", dbname=os.environ["SUPABASE_DB_NAME"], autocommit=False) as conn:
        try:
            def one(sql, *args):
                return conn.execute(sql, args or None).fetchone()[0]
            def execute(sql, *args):
                return conn.execute(sql, args or None)
            def denied(sql,*args):
                try:
                    with conn.transaction():
                        one(sql,*args)
                    return False
                except psycopg.Error:
                    return True
            def site_fixture(label):
                uid=one("insert into auth.users(id,email) values(gen_random_uuid(),%s) returning id",label+"@wl36.test")
                execute("select set_config('request.jwt.claims',%s,true)",json.dumps({"sub":str(uid),"role":"authenticated"}))
                execute("set local role authenticated")
                boot=one("select wl_bootstrap_tenant(%s,%s)",label,label)
                execute("reset role")
                tid=boot["tenant_id"]
                site=one("select id from sites where tenant_id=%s limit 1",tid)
                execute("insert into ai_site_egress_policy(site_id,external_egress_allowed) values(%s,true) on conflict(site_id) do update set external_egress_allowed=true",site)
                execute("insert into agents(tenant_id,site_id,agent_key_hash,hostname,platform,agent_version,device_driver,last_seen_at) values(%s,%s,%s,'fixture','windows','5.1.11','dahua',now())",tid,site,'fixture-'+label)
                execute("""insert into site_business_context(site_id,tenant_id,site_type,open_time,close_time,working_days)
                    values(%s,%s,'office','08:00','19:00',ARRAY[1,2,3,4,5,6,7])
                    on conflict(site_id) do update set site_type='office',open_time='08:00',close_time='19:00',working_days=ARRAY[1,2,3,4,5,6,7]""",site,tid)
                cam=one("insert into cameras(tenant_id,site_id,channel,name,is_configured) values(%s,%s,'1','Reception',true) returning id",tid,site)
                return uid,tid,site,cam
            uid,tid,site,cam=site_fixture("WL36A")
            _,tid_b,site_b,cam_b=site_fixture("WL36B")
            execute("select set_config('request.jwt.claims','{}',true)")
            hour=one("select date_trunc('hour',now(),'UTC')-interval '2 hours'")
            def frame(t,s,c,start,idx):
                captured=one("select %s::timestamptz+make_interval(secs=>%s)",start,idx+1)
                eid=one("""insert into events(tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                    values(%s,%s,%s,'visual_sample',%s,now(),now(),%s) returning id""",t,s,c,captured,"wl36-"+str(c)+"-"+str(start)+"-"+str(idx))
                execute("""insert into snapshots(tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                    values(%s,%s,%s,%s,'\\xffd8ffd9'::bytea,4,'image/jpeg',%s,'periodic')""",t,eid,s,c,captured)
                return eid
            ids=[frame(tid,site,cam,hour,i) for i in range(7)]
            foreign=frame(tid_b,site_b,cam_b,hour,0)
            load=one("select wl36_interval_workload(%s,%s)",site,hour)
            check(load["state"]=="new" and load["eligible_references"]==7 and load["minimum_image_batches"]==2,"preflight counts all scoped references without a claim")
            check(one("select count(*) from wl36_interval_jobs where site_id=%s",site)==0,"preflight has no job write side effect")
            claim=one("select wl36_claim_interval(%s,%s)",site,hour)
            check(claim["ok"] and claim["expected_frames"]==7,"all seven eligible frames captured; foreign site excluded")
            j,tok=claim["job_id"],claim["claim_token"]
            check(one("select wl36_claim_interval(%s,%s)",site,hour)["reason"]=="claimed","duplicate claim denied")
            page=one("select wl36_next_frames(%s,%s,%s)",site,j,tok)
            check(len(page)==6 and [r["event_id"] for r in page]==ids[:6],"first bounded chronological page")
            check(denied("select wl36_next_frames(%s,%s,%s)",site_b,j,tok),"wrong site cannot access manifest")
            check(denied("select wl36_save_frames(%s,%s,%s,%s::jsonb)",site,j,tok,json.dumps([{"event_id":ids[0],"people":1}])),"cannot save undelivered reference")
            check(denied("select wl36_note_delivery(%s,%s,%s,%s::jsonb)",site,j,tok,json.dumps([{"event_id":foreign,"available":True}])),"foreign evidence rejected")
            def deliver(refs):
                return one("select wl36_note_delivery(%s,%s,%s,%s::jsonb)",site,j,tok,json.dumps([{"event_id":v,"available":True} for v in refs]))
            def save(refs,counts):
                return one("select wl36_save_frames(%s,%s,%s,%s::jsonb)",site,j,tok,json.dumps([{"event_id":v,"people":n,"note":"Reception occupancy observed."} for v,n in zip(refs,counts)]))
            check(deliver(ids[:6])["processed"]==6,"delivery checkpointed")
            check(save(ids[:3],[1,2,3])["saved"]==3,"first three inspected views saved")
            load=one("select wl36_interval_workload(%s,%s)",site,hour)
            check(load["state"]=="claimed" and load["already_inspected_references"]==3 and load["remaining_references"]==4 and load["minimum_image_batches"]==1,"preflight preserves unfinished workload and active claim")
            execute("set local role watchlog_reviewer")
            check(denied("select wl36_finish_interval(%s,%s,%s)",site,j,tok),"reviewer cannot bypass atomic intelligence finalizer")
            execute("reset role")
            check(one("select wl36_finish_interval(%s,%s,%s)",site,j,tok)["reason"]=="pending_frames","early finalization refused")
            execute("update wl36_interval_jobs set lease_until=now()-interval '1 second' where id=%s",j)
            recovered=one("select wl36_claim_interval(%s,%s)",site,hour)
            old=tok;tok=recovered["claim_token"]
            check(recovered["remaining"]==4 and old!=tok,"expired claim resumes only unfinished frames")
            check(denied("select wl36_next_frames(%s,%s,%s)",site,j,old),"old token denied")
            page=one("select wl36_next_frames(%s,%s,%s)",site,j,tok)
            check([r["event_id"] for r in page]==ids[3:],"checkpoint retained")
            check(deliver(ids[3:])["processed"]==4,"second page delivered")
            check(denied("select wl36_save_frames(%s,%s,%s,%s::jsonb)",site,j,tok,json.dumps([{"event_id":ids[3],"people":1.5}])),"fractional people count rejected")
            check(save(ids[3:],[4,5,6,7])["saved"]==4,"remaining counts saved")
            done=one("select wl36_finish_interval(%s,%s,%s)",site,j,tok)
            check(done["ok"] and done["status"]=="complete" and done["qualified_frames"]==7,"receipt after all seven frames")
            check(one("select wl36_claim_interval(%s,%s)",site,hour)["receipt_id"]==done["receipt_id"],"completed receipt immutable")
            load=one("select wl36_interval_workload(%s,%s)",site,hour)
            check(load["state"]=="already_finalized" and load["remaining_references"]==0,"completed interval needs no new image batches")
            r=one("select wl36_read_hour(%s,%s)",site,hour)
            check(r["status"]=="provisional" and r["occupancy"][0]["observed_peak"]==7 and r["occupancy"][0]["observed_sample_average"]==4 and not r["occupancy_review_complete"],"hour computes peak/weighted counts; missing quarters provisional")
            slot=one("select %s::timestamptz+interval '15 minutes'",hour)
            zero=one("select wl36_claim_interval(%s,%s)",site,slot)
            empty=one("select wl36_finish_interval(%s,%s,%s)",site,zero["job_id"],zero["claim_token"])
            check(empty["status"]=="unavailable" and empty["qualified_frames"]==0,"no evidence never converted to zero occupancy")
            # End-to-end rich shadow chain using the last completed business date.
            day=one("select (now() at time zone 'Asia/Karachi')::date-1")
            start=one("select (%s::date+time '08:00') at time zone 'Asia/Karachi'",day)
            execute("insert into site_review_metrics(tenant_id,site_id,key,label,instruction,camera_ids) values(%s,%s,'people_entered','Entry movements','Count confirmed directional movements',%s)",tid,site,[cam])
            def rich_slot(st,count,idx):
                fid=frame(tid,site,cam,st,idx)
                c=one("select wl36_claim_interval(%s,%s)",site,st)
                check(c["ok"],"rich interval claimed")
                job,token=c["job_id"],c["claim_token"]
                one("select wl36_note_delivery(%s,%s,%s,%s::jsonb)",site,job,token,json.dumps([{"event_id":fid,"available":True}]))
                one("select wl36_save_frames(%s,%s,%s,%s::jsonb)",site,job,token,json.dumps([{"event_id":fid,"people":count}]))
                sql="select wl36_finalize_intelligence(%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb)"
                metrics=[{"key":"people_entered","value":None,"note":"Direction not confirmed."}]
                obs=[{"event_id":fid,"note":"Reception occupancy observed."}]
                attention=[{"event_id":fid,"note":"Reception view requires follow-up.","severity":"low"}]
                check(denied(sql,site,job,token,"Reception occupancy observed.",json.dumps([{"event_id":foreign,"note":"Outside scope."}]),"[]",json.dumps(metrics)),"foreign qualitative evidence rejected")
                check(denied(sql,site,job,token,"Reception occupancy observed.",json.dumps(obs),"[]",json.dumps([{"key":"people_entered","value":1,"note":"Direction not confirmed."}])),"unsupported custom metric number rejected")
                result=one(sql,site,job,token,"Reception occupancy observed.",json.dumps(obs),json.dumps(attention),json.dumps(metrics))
                check(result["ok"] and result["intelligence_saved"],"rich interval receipt persisted atomically")
                again=one(sql,site,job,token,"Reception occupancy observed.",json.dumps(obs),json.dumps(attention),json.dumps(metrics))
                check(again["receipt_id"]==result["receipt_id"] and again["already_finalized"],"rich interval replay idempotent")
                return fid
            first=rich_slot(start,2,0)
            h=one("select wl36_prepare_hour(%s,%s)",site,start)
            check(h["quarters"][0]["summary"]=="Reception occupancy observed." and len(h["quarters"])==4,"hour consumes frozen interval intelligence")
            check(one("select wl36_save_hour(%s,%s,%s,%s)",site,start,"stale","Reception activity observed.")["reason"]=="inputs_changed","stale hour inputs refused")
            h1=one("select wl36_save_hour(%s,%s,%s,%s)",site,start,h["source_hash"],"Reception activity observed.")
            check(h1["ok"] and h1["revision"]==1,"first hour receipt saved")
            check(one("select wl36_save_hour(%s,%s,%s,%s)",site,start,h["source_hash"],"Reception activity observed.")["receipt_id"]==h1["receipt_id"],"hour replay idempotent")
            second=one("select %s::timestamptz+interval '15 minutes'",start)
            rich_slot(second,6,1)
            updated=one("select wl36_prepare_hour(%s,%s)",site,start)
            check(updated["source_hash"]!=h["source_hash"],"upstream recovery changes hourly dependency fingerprint")
            execute("set local timezone to 'Asia/Karachi'")
            check(one("select wl36_prepare_hour(%s,%s)",site,start)["source_hash"]==updated["source_hash"],"hour fingerprint independent of session timezone")
            execute("set local timezone to 'America/New_York'")
            check(one("select wl36_prepare_hour(%s,%s)",site,start)["source_hash"]==updated["source_hash"],"hour fingerprint stable across timezones")
            execute("set local timezone to 'UTC'")
            h2=one("select wl36_save_hour(%s,%s,%s,%s)",site,start,updated["source_hash"],"Reception activity observed.")
            check(h2["ok"] and h2["revision"]==2 and h2["receipt_id"]!=h1["receipt_id"],"hour revision appended, prior retained")
            d=one("select wl36_prepare_day(%s,%s)",site,day)
            check(d["status"]=="provisional" and len(d["quarters"])==44,"day uses exact 11-hour calendar")
            check(d["occupancy"][0]["observed_peak"]==6 and d["occupancy"][0]["observed_sample_average"]==4,"day uses newest hour receipt and weighted observations")
            # A late arrival after a finalized receipt must not rescan prior views or double count.
            old_receipt=h["quarters"][0]["receipt_id"]
            late=frame(tid,site,cam,start,15)
            queue=one("select wl36_recovery_intervals(%s,4)",site)
            check(any(x["reason"]=="late_evidence" and x["next_revision"]==2 for x in queue),"bounded queue discovers late evidence")
            load=one("select wl36_interval_workload(%s,%s)",site,start)
            check(load["state"]=="late_evidence" and load["remaining_references"]==1,"preflight estimates only late evidence for new revision")
            revise=one("select wl36_claim_interval(%s,%s)",site,start)
            check(revise["ok"] and revise["revision"]==2 and revise["remaining"]==1,"late arrival opens immutable revision with one new frame")
            check(revise["previous_intelligence"]["receipt_id"]==old_receipt,"prior narrative supplied for delta review")
            job,token=revise["job_id"],revise["claim_token"]
            check([v["event_id"] for v in one("select wl36_next_frames(%s,%s,%s)",site,job,token)]==[late],"prior reviewed evidence is not reoffered")
            one("select wl36_note_delivery(%s,%s,%s,%s::jsonb)",site,job,token,json.dumps([{"event_id":late,"available":True}]))
            one("select wl36_save_frames(%s,%s,%s,%s::jsonb)",site,job,token,json.dumps([{"event_id":late,"people":4}]))
            finalize="select wl36_finalize_intelligence(%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb)"
            old_obs={"event_id":first,"note":"Reception occupancy observed."}
            new_obs={"event_id":late,"note":"Further occupancy observed."}
            old_attention={"event_id":first,"note":"Reception view requires follow-up.","severity":"low"}
            metric_json=json.dumps([{"key":"people_entered","value":None,"note":"Direction not confirmed."}])
            check(denied(finalize,site,job,token,"Reception activity observed.",json.dumps([new_obs]),json.dumps([old_attention]),metric_json),"late revision cannot erase prior observation")
            check(denied(finalize,site,job,token,"Reception activity observed.",json.dumps([old_obs,new_obs]),"[]",metric_json),"late revision cannot erase prior attention")
            check(one("select finalized_at is null and receipt_id is null from wl36_interval_jobs where id=%s",job),"rejected revision leaves claim and receipt unfinalized")
            result=one(finalize,site,job,token,"Reception activity observed.",json.dumps([old_obs,new_obs]),json.dumps([old_attention]),metric_json)
            check(result["ok"] and result["receipt_id"]!=old_receipt and result["qualified_frames"]==2,"new receipt preserves prior count and adds late evidence")
            check(one("select count(*) from wl36_interval_jobs where site_id=%s and interval_start=%s and finalized_at is not null",site,start)==2,"historical receipt retained")
            dirty=one("select wl36_recovery_hours(%s,4)",site)
            check(any(x["reason"]=="changed_inputs" for x in dirty),"recovery discovers stale hourly dependencies")
            stale_day=one("select wl36_prepare_day(%s,%s)",site,day)
            check(stale_day["coverage"]["stale_quarters"]==1 and stale_day["occupancy"][0]["sample_count"]==1,"day withholds stale hourly partition without rereading images")
            new_h=one("select wl36_prepare_hour(%s,%s)",site,start)
            check(new_h["quarters"][0]["receipt_id"]==result["receipt_id"] and new_h["occupancy"][0]["sample_count"]==3,"latest-only rollup avoids double counting")
            check(one("select wl36_save_hour(%s,%s,%s,%s)",site,start,updated["source_hash"],"Reception activity observed.")["reason"]=="inputs_changed","late evidence invalidates earlier hour input")
            h2=one("select wl36_save_hour(%s,%s,%s,%s)",site,start,new_h["source_hash"],"Reception activity observed.")
            check(h2["revision"]==3,"late revision produces new hour receipt")
            check(new_h["configuration_consistent"] and new_h["coverage"]["saved_quarters"]==2 and new_h["quarters"][0]["camera_manifest"][0]["camera_id"]==str(cam),"hour preserves camera role mapping and explicit coverage")
            original=one("select manifest_hash from wl36_interval_jobs where site_id=%s and interval_start=%s",site,second)
            execute("update wl36_interval_jobs set manifest_hash=%s where site_id=%s and interval_start=%s", "fixture-different-configuration",site,second)
            mixed=one("select wl36_prepare_hour(%s,%s)",site,start)
            check(not mixed["configuration_consistent"] and mixed["occupancy"]==[],"mixed configuration cannot produce blended occupancy")
            execute("update wl36_interval_jobs set manifest_hash=%s where site_id=%s and interval_start=%s", original,site,second)
            days=one("select wl36_recovery_days(%s,4)",site)
            check(any(x["business_date"]==str(day) for x in days),"recovery discovers missing completed business date")
            old_d=d
            d=one("select wl36_prepare_day(%s,%s)",site,day)
            check(d["source_hash"]!=old_d["source_hash"] and d["occupancy"][0]["sample_count"]==3,"day depends on newest hour with no repeat evidence")
            execute("set local timezone to 'Asia/Karachi'")
            check(one("select wl36_prepare_day(%s,%s)",site,day)["source_hash"]==d["source_hash"],"business day fingerprint independent of session timezone")
            execute("set local timezone to 'America/New_York'")
            check(one("select wl36_prepare_day(%s,%s)",site,day)["source_hash"]==d["source_hash"],"business day fingerprint stable across timezones")
            execute("set local timezone to 'UTC'")
            # Day calculation must not read the raw frame table: remove a fixture row and prove identical frozen source.
            execute("delete from wl36_interval_frames where event_id=%s",first)
            after=one("select wl36_prepare_day(%s,%s)",site,day)
            check(after["source_hash"]==d["source_hash"],"daily inputs independent of raw frame rereads")
            check(one("select wl36_save_day(%s,%s,%s,%s)",site,day,"stale","Available observations are incomplete.")["reason"]=="inputs_changed","stale daily source denied")
            ds=one("select wl36_save_day(%s,%s,%s,%s)",site,day,d["source_hash"],"Available observations are incomplete.")
            check(ds["ok"] and ds["revision"]==1 and ds["status"]=="provisional","daily shadow receipt saved")
            check(one("select wl36_save_day(%s,%s,%s,%s)",site,day,d["source_hash"],"Available observations are incomplete.")["receipt_id"]==ds["receipt_id"],"daily replay idempotent")
            check(not any(x["business_date"]==str(day) for x in one("select wl36_recovery_days(%s,4)",site)),"saved day excluded from recovery queue")
            rec=one("select wl36_dispatch_receipt(%s,'hour',%s,null)",site,start)
            check(rec["found"] and rec["receiptId"]==h2["receipt_id"] and rec["status"]=="partial" and rec["shadow"],"dispatcher receives latest real provisional hourly receipt")
            dayrec=one("select wl36_dispatch_receipt(%s,'day',null,%s)",site,day)
            check(dayrec["found"] and dayrec["receiptId"]==ds["receipt_id"] and dayrec["businessDate"]==str(day),"dispatcher receives exact business-date receipt")
            check(not one("select wl36_dispatch_receipt(%s,'hour',%s,null)",site_b,start)["found"],"foreign site cannot receive another site's receipt")
            check(denied("select wl36_dispatch_receipt(%s,'day',%s,%s)",site,start,day),"invalid stage scope rejected")
            check("summary" not in dayrec and "inputs" not in dayrec and "observations" not in dayrec,"dispatcher receipt contains no customer content")
            p=one("select wl36_preview_business_measurements(%s,%s)",site,day)
            check(p["ok"] and p["shadow"] and p["status"]=="provisional" and p["receipt_id"]==ds["receipt_id"],"preview tied to current saved daily receipt")
            bm=p["business_measurements"]
            check(bm["schema"]=="business-measurements-v1" and bm["site_id"]==str(site) and bm["date"]==str(day),"canonical customer report schema and exact scope")
            rows={row["key"]:row for row in bm["measurements"]}
            check(rows["view_peak:"+str(cam)]["value"]==6 and rows["view_sample_avg:"+str(cam)]["value"]==4 and rows["view_peak:"+str(cam)]["denominator"]==3,"canonical measurements use frozen weighted observations")
            check(not bm["coverage"]["known"] and bm["coverage"]["coverage_ratio"] is None,"review sample count never converted into monitoring coverage")
            check(p["custom_metrics"][0]["value"] is None,"unsupported customer analytics remain unknown")
            # The existing customer portal parser must accept the actual SQL projection, not a hand-built mock.
            import subprocess
            from pathlib import Path
            root=Path(__file__).resolve().parents[2]
            consumer=(root/"portal/app/reports/frozen-business-measurements.mjs").as_uri()
            script="""import {frozenBusinessMeasurements} from %s;
import fs from 'node:fs';import assert from 'node:assert/strict';
const b=JSON.parse(fs.readFileSync(0,'utf8'));
const snapshot={report_date:b.date,payload:{meta:{date:b.date},business_measurements:b}};
const parsed=frozenBusinessMeasurements(snapshot,b.site_id);
assert.equal(parsed.date,b.date);assert.equal(parsed.rows.length,b.measurements.length);
assert.equal(parsed.rows[0].denominator,b.measurements[0].denominator);
assert.equal(parsed.coverage,null);
assert.equal(frozenBusinessMeasurements(snapshot,'other-site'),null);
assert.equal(frozenBusinessMeasurements({...snapshot,report_date:'2020-01-01'},b.site_id),null);
""" % json.dumps(consumer)
            parsed=subprocess.run(["node","--input-type=module","-e",script],input=json.dumps(bm),text=True,capture_output=True)
            check(parsed.returncode==0,"existing customer report consumer accepts actual database projection: "+parsed.stderr[:300])

            check(not one("select wl36_preview_business_measurements(%s,%s)",site_b,day)["ok"],"preview cannot retrieve foreign site receipt")
            execute("update cameras set image_review_excluded=true where id=%s",cam)
            check(one("select wl36_preview_business_measurements(%s,%s)",site,day)["reason"]=="configuration_changed_or_mixed","camera permission change invalidates preview")
            execute("update cameras set image_review_excluded=false where id=%s",cam)
            check(one("select wl36_preview_business_measurements(%s,%s)",site,day)["ok"],"unchanged configuration preserves canonical preview")


            # Explicit service-only release into the existing saved report path.
            approval="fixture-acceptance-0297"
            publish_sql="select wl36_publish_pilot_day(%s,%s,%s,%s)"
            execute("insert into report_snapshots(tenant_id,site_id,report_date,payload,payload_schema) values(%s,%s,%s,'{}'::jsonb,'fixture')",tid,site,day)
            check(one(publish_sql,site,day,ds["receipt_id"],approval)["reason"]=="existing_report_preserved","pilot refuses to replace an existing historical report")
            execute("delete from report_snapshots where site_id=%s and report_date=%s",site,day)
            execute("set local role watchlog_reviewer")
            check(denied(publish_sql,site,day,ds["receipt_id"],approval),"ChatGPT reviewer cannot release customer reports")
            execute("reset role")
            execute("set local role service_role")
            check(denied(publish_sql,site,day,ds["receipt_id"],""),"explicit acceptance reference required")
            check(one(publish_sql,site,day,h2["receipt_id"],approval)["reason"]=="receipt_changed","wrong receipt refused")
            execute("reset role")
            execute("insert into people_visit_day_closures(site_id,tenant_id,business_date,completeness) values(%s,%s,%s,'reviewed')",site,tid,day)
            execute("set local role service_role")
            release=one(publish_sql,site,day,ds["receipt_id"],approval)
            check(release["ok"] and release["status"]=="provisional","service-only release freezes exact provisional receipt")
            check(one(publish_sql,site,day,ds["receipt_id"],approval)["report_id"]==release["report_id"],"same receipt release is idempotent")
            execute("reset role")
            check(denied("update report_snapshots set payload='{}'::jsonb where id=%s returning id",release["report_id"]),"legacy writer cannot overwrite released snapshot")
            check(one("select count(*) from wl36_customer_releases where site_id=%s",site)==1,"exactly one released source per date")
            execute("select set_config('request.jwt.claims',%s,true)",json.dumps({"sub":str(uid),"role":"authenticated"}))
            execute("set local role authenticated")
            check(denied("select wl36_claim_interval(%s,%s)",site,hour),"customer cannot invoke reviewer claims")
            check(denied("select wl36_interval_workload(%s,%s)",site,hour),"customer cannot invoke operator workload preflight")
            check(denied("select count(*) from wl36_interval_jobs"),"direct table read denied")
            check(denied("select wl36_preview_business_measurements(%s,%s)",site,day),"unreleased shadow preview not customer accessible")
            check(denied(publish_sql,site,day,ds["receipt_id"],approval),"customer cannot self-publish")
            check(denied("select count(*) from wl36_customer_releases"),"release internals not readable directly")
            snap=one("select wl_my_report_snapshot(%s,%s)",site,day)
            check(snap["report_id"]==release["report_id"] and snap["payload"]["business_measurements"]==bm,"existing customer report RPC serves identical frozen measurements")
            import sys
            from pathlib import Path
            sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"reporter"))
            from report_metrics import headline_metrics,measurement_lines
            from intelligence_pdf import render_html,render_pdf_html
            from intelligence_whatsapp import render_whatsapp
            payload=snap["payload"]
            check(payload["visit_register"]["status"]=="reviewed" and payload["visit_register"]["recorded_visits"]==0,"pilot release freezes reviewed register independently of camera observations")
            check(all("Recorded visits: 0" in render(payload) for render in (render_html,render_pdf_html,render_whatsapp)),"actual released visit register identical across report surfaces")

            check(headline_metrics(payload)["incidents_total"] is None,"released qualitative concerns never imply a numeric incident total")
            lines=measurement_lines(payload)
            check(len(lines)==2,"both frozen measurement rows retained in delivery")
            for renderer in (render_html,render_pdf_html,render_whatsapp):
                body=renderer(payload)
                check(all(x in body for x in lines),"actual published receipt measurement parity: "+renderer.__name__)
                check("Reception view requires follow-up." in body and "Reception occupancy observed." in body and "No concern recorded" not in body,"actual published receipt preserves concern and operating observation: "+renderer.__name__)

            period=one("select wl_my_saved_report_period(%s,%s,%s)",site,7,day)
            check(period["schema"]=="saved-report-period-v1" and period["site_id"]==str(site) and len(period["days"])==7,"saved period exact site and seven dates")
            check(period["saved_days"]==1 and period["qualified_days"]==1,"saved period distinguishes missing from qualified days")
            latest=period["days"][0]
            check(latest["status"]=="provisional" and latest["report_id"]==release["report_id"],"saved period retains provisional receipt lineage")
            check({r["key"]:r["value"] for r in latest["measurements"]}=={r["key"]:r["value"] for r in bm["measurements"]},"period retains exact daily values without aggregation")
            check(all(r["status"]=="missing" and r["measurements"]==[] for r in period["days"][1:]),"missing dates never become zero")
            check(denied("select wl_my_saved_report_period(%s,%s,%s)",site_b,7,day),"foreign period denied")
            check(denied("select wl_my_saved_report_period(%s,%s,%s)",site,8,day),"unsupported period denied")
            check(denied("select wl_my_saved_report_period(%s,%s,current_date+2)",site,7),"future period denied")
            room=one("select wl_my_room_occupancy_v2(%s,%s)",site,day)
            room_hours=list(room["rooms"][0]["hours"].values())
            check(room["source"]=="wl36" and len(room["hour_slots"])==11 and len(room_hours)==1,"existing dashboard reads released hourly source; quarters are not hours")
            check(room_hours[0]["max"]==6 and room_hours[0]["avg"]==4 and room_hours[0]["sample_count"]==3,"dashboard and report agree on peak, average and sample denominator")
            check(denied("select wl_my_report_snapshot(%s,%s)",site_b,day),"foreign tenant report denied")
            check(denied("select wl_my_room_occupancy_v2(%s,%s)",site_b,day),"foreign tenant dashboard denied")
            execute("reset role")
            # Managed-site occupancy gate: distinct site, paid camera and unpaid camera.
            execute("select set_config('request.jwt.claims','{}',true)")
            execute("insert into camera_feature_entitlement_sites(site_id) values(%s)",site_b)
            execute("update cameras set analytics_enabled=true where id=%s",cam_b)
            other_cam=one("insert into cameras(tenant_id,site_id,channel,name,is_configured,analytics_enabled) values(%s,%s,'2','Unlicensed camera',true,true) returning id",tid_b,site_b)
            unpaid=frame(tid_b,site_b,other_cam,hour,4)
            check(one("select wl36_interval_workload(%s,%s)",site_b,hour)["reason"]=="no_authorized_occupancy_cameras","managed site without grants has no eligible workload")
            check(one("select wl36_claim_interval(%s,%s)",site_b,hour)["reason"]=="no_authorized_occupancy_cameras","managed site without grants cannot claim images")
            execute("insert into camera_feature_entitlements(camera_id,feature_key,starts_at,enabled,authorization_ref,source) values(%s,'visitor_flow',%s,true,'fixture other feature','purchase')",other_cam,hour)
            check(one("select wl36_claim_interval(%s,%s)",site_b,hour)["reason"]=="no_authorized_occupancy_cameras","unrelated feature does not authorize occupancy")
            execute("insert into camera_feature_entitlements(camera_id,feature_key,starts_at,enabled,authorization_ref,source) values(%s,'occupancy',%s+interval '1 minute',true,'fixture scope','purchase')",cam_b,hour)
            check(one("select wl36_claim_interval(%s,%s)",site_b,hour)["reason"]=="no_authorized_occupancy_cameras","partially authorized slot fails closed")
            execute("update camera_feature_entitlements set starts_at=%s where camera_id=%s and feature_key='occupancy'",hour,cam_b)
            load=one("select wl36_interval_workload(%s,%s)",site_b,hour)
            check(load["eligible_references"]==1 and load["configured_cameras"]==1,"managed preflight counts authorized camera only")
            c=one("select wl36_claim_interval(%s,%s)",site_b,hour)
            check(c["ok"] and c["expected_frames"]==1 and len(c["manifest"]["cameras"])==1 and c["manifest"]["cameras"][0]["camera_id"]==str(cam_b),"managed claim excludes unlicensed camera")
            check(c["manifest"]["custom_metrics"]==[] and c["manifest"]["active_monitoring_rules"]==[],"no unqualified higher-level analytics in managed manifest")
            job,token=c["job_id"],c["claim_token"]
            check([x["event_id"] for x in one("select wl36_next_frames(%s,%s,%s)",site_b,job,token)]==[foreign],"only authorized evidence offered")
            check(denied("select wl36_note_delivery(%s,%s,%s,%s::jsonb)",site_b,job,token,json.dumps([{"event_id":unpaid,"available":True}])),"unpaid evidence denied")
            one("select wl36_note_delivery(%s,%s,%s,%s::jsonb)",site_b,job,token,json.dumps([{"event_id":foreign,"available":True}]))
            one("select wl36_save_frames(%s,%s,%s,%s::jsonb)",site_b,job,token,json.dumps([{"event_id":foreign,"people":2}]))
            done=one("select wl36_finalize_intelligence(%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb)",site_b,job,token,"Two people seen.","[]","[]","[]")
            check(done["ok"],"authorized managed interval finalized")
            check(one("select wl36_prepare_hour(%s,%s)",site_b,hour)["occupancy"][0]["observed_peak"]==2,"authorized managed occupancy reaches hourly input")
            execute("update camera_feature_entitlements set enabled=false where camera_id=%s and feature_key='occupancy'",cam_b)
            stale=one("select wl36_prepare_hour(%s,%s)",site_b,hour)
            check(stale["occupancy"]==[] and stale["coverage"]["saved_quarters"]==0,"revoked grant suppresses saved shadow occupancy without overwriting receipt")
            check(one("select count(*) from wl36_interval_intelligence where job_id=%s",job)==1,"historic receipt retained")
            print(f"{len(checks)}/{len(checks)} WL36 integration checks passed",flush=True)
        finally:
            conn.rollback()
if __name__=="__main__":
    main()
