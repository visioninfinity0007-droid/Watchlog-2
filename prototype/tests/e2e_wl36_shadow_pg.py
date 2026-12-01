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

def main():
    checks = []
    def check(value, label):
        assert value, label
        checks.append(label)
        print("PASS", label, flush=True)
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"], port=55439,
                         user="wl36_test", dbname="postgres", autocommit=False) as conn:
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
            r=one("select wl36_read_hour(%s,%s)",site,hour)
            check(r["status"]=="provisional" and r["occupancy"][0]["observed_peak"]==7 and r["occupancy"][0]["observed_sample_average"]==4 and not r["occupancy_review_complete"],"hour computes peak/weighted counts; missing quarters provisional")
            slot=one("select %s::timestamptz+interval '15 minutes'",hour)
            zero=one("select wl36_claim_interval(%s,%s)",site,slot)
            empty=one("select wl36_finish_interval(%s,%s,%s)",site,zero["job_id"],zero["claim_token"])
            check(empty["status"]=="unavailable" and empty["qualified_frames"]==0,"no evidence never converted to zero occupancy")
            execute("select set_config('request.jwt.claims',%s,true)",json.dumps({"sub":str(uid),"role":"authenticated"}))
            execute("set local role authenticated")
            check(denied("select wl36_claim_interval(%s,%s)",site,hour),"customer cannot invoke reviewer claims")
            check(denied("select count(*) from wl36_interval_jobs"),"direct table read denied")
            execute("reset role")
            print(f"{len(checks)}/{len(checks)} WL36 integration checks passed",flush=True)
        finally:
            conn.rollback()
if __name__=="__main__":
    main()
