"""Actual connector + restricted reviewer DB integration with synthetic images.
Only the explicit WL36 disposable loopback cluster is accepted. Never use production credentials.
"""
import asyncio
import base64
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path
from uuid import uuid4
from unittest.mock import patch

import httpx
import psycopg
from psycopg.conninfo import make_conninfo

assert os.environ.get("WL36_DISPOSABLE")=="1"
assert os.environ.get("SUPABASE_DB_HOST")=="127.0.0.1"
assert os.environ.get("SUPABASE_DB_PORT")=="55439"
assert os.environ.get("SUPABASE_DB_USER")=="wl36_test"
assert os.environ.get("SUPABASE_DB_NAME")=="wl36_combined"
DSN=make_conninfo(host="127.0.0.1",port=55439,user="wl36_test",dbname="wl36_combined")
os.environ.update(PUBLIC_URL="http://127.0.0.1:18080",DATABASE_URL=make_conninfo(DSN,options="-c role=watchlog_reviewer"),
                  AUTH_URL="https://fixture.invalid/auth/v1",AUTH_ANON_KEY="fixture-only")
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"review_connector"))
# Never open the production OAuth volume, including when the fixture fails.
_OAUTH_FIXTURE = tempfile.TemporaryDirectory(prefix="wl36-oauth-fixture-")
os.environ["DATA_DIR"] = _OAUTH_FIXTURE.name
import server

JPEG=base64.b64decode("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKAAH//Z")

async def main():
    checks=0
    def check(value,label):
        nonlocal checks
        assert value,label
        checks+=1
        print("PASS",label,flush=True)
    uid=uuid4()
    tenant=None
    with psycopg.connect(DSN) as db:
        def one(sql,*args):
            return db.execute(sql,args or None).fetchone()[0]
        try:
            one("insert into auth.users(id,email) values(%s,%s) returning id",uid,f"{uid}@wl36-runtime.test")
            db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":str(uid),"role":"authenticated"}),))
            db.execute("set local role authenticated")
            label="WL36-runtime-"+str(uid)[:8]
            tenant=one("select wl_bootstrap_tenant(%s,%s)",label,label)["tenant_id"]
            db.execute("reset role")
            site=str(one("select id from sites where tenant_id=%s limit 1",tenant))
            db.execute("insert into ai_site_egress_policy(site_id,external_egress_allowed) values(%s,true) on conflict(site_id) do update set external_egress_allowed=true",(site,))
            db.execute("insert into agents(tenant_id,site_id,agent_key_hash,hostname,platform,agent_version,device_driver,last_seen_at) values(%s,%s,%s,'fixture','windows','5.1.11','dahua',now())",(tenant,site,"fixture-"+str(uid)))
            db.execute("update sites set timezone='Asia/Karachi' where id=%s",(site,))
            db.execute("""insert into site_business_context(site_id,tenant_id,site_type,open_time,close_time,working_days)
                values(%s,%s,'warehouse','08:00','09:00',ARRAY[1,2,3,4,5,6,7])
                on conflict(site_id) do update set site_type='warehouse',open_time='08:00',close_time='09:00',working_days=ARRAY[1,2,3,4,5,6,7]""",(site,tenant))
            cam=str(one("insert into cameras(tenant_id,site_id,channel,name,is_configured) values(%s,%s,'1','Fixture loading dock',true) returning id",tenant,site))
            day=one("select (now() at time zone 'Asia/Karachi')::date-1")
            hour=one("select (%s::date+time '08:00') at time zone 'Asia/Karachi'",day)
            frames=[]
            for i in range(4):
                slot=one("select %s::timestamptz+make_interval(mins=>%s)",hour,i*15)
                capture=one("select %s::timestamptz+interval '1 minute'",slot)
                eid=one("""insert into events(tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                    values(%s,%s,%s,'visual_sample',%s,now(),now(),%s) returning id""",tenant,site,cam,capture,str(uid)+"-"+str(i))
                db.execute("""insert into snapshots(tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                    values(%s,%s,%s,%s,%s,%s,'image/jpeg',%s,'periodic')""",(tenant,eid,site,cam,JPEG,len(JPEG),capture))
                frames.append((server._wl36_utc(slot),eid))
            db.commit()
            token="fixture-"+str(uuid4())+"-"+str(uuid4())
            env={"WL36_SHADOW_ENABLED":"1","WL36_PILOT_SITE_IDS":site,"WL36_DISPATCH_ENABLED":"1",
                 "WL36_DISPATCH_SITE_IDS":site,"WL36_DISPATCH_TOKEN_SHA256":hashlib.sha256(token.encode()).hexdigest()}
            with patch.dict(os.environ,env):
                check(await server._call("select current_user")=="watchlog_reviewer","actual connector calls use restricted database role")
                rule=await server.get_rules(site)
                check(rule["analytics_manifest"]["business_type"]=="warehouse","actual tenant category is retrieved")
                headers={"Authorization":"Bearer "+token}
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app),base_url="http://127.0.0.1:18080") as client:
                    plan=await client.get("/wl36/dispatch/plan",params={"stage":"interval"},headers=headers)
                    check(plan.status_code==200,"actual mounted planner reads recovery inventory")
                    jobs=plan.json()["jobs"]
                    check(len(jobs)==3 and all(x["siteId"]==site for x in jobs),"actual planner offers current interval and two oldest missing intervals only")
                    check([x["startUtc"] for x in jobs[1:]]==[x[0] for x in frames[:2]],"actual planner orders eligible missed intervals")
                    check(all("afterReceiptId" not in x for x in jobs),"initial missing intervals have no historical receipt fence")
                receipts=[]
                for slot,eid in frames:
                    claim=await server.wl36_claim(site,slot)
                    check(claim["ok"] and claim["expected_frames"]==1,"interval claimed with exact synthetic evidence")
                    j,t=claim["job_id"],claim["claim_token"]
                    views=await server.wl36_next_images(site,j,t)
                    check(any(isinstance(v,server.Image) for v in views),"actual connector returns JPEG image content")
                    saved=await server.wl36_save_image_observations(site,j,t,[{"event_id":eid,"people":0}])
                    check(saved["ok"] and saved["saved"]==1,"empty synthetic view recorded as confirmed zero")
                    done=await server.wl36_finalize_interval(site,j,t,"No people visible in the camera view.",[],[],[])
                    check(done["ok"] and done["intelligence_saved"],"actual connector finalizes receipt")
                    receipts.append(done["receipt_id"])
                original=server.get_stills
                async def forbid_images(*args,**kwargs):
                    raise AssertionError("hour/day attempted image retrieval")
                with patch.object(server,"get_stills",forbid_images):
                    h=await server.wl36_hour_inputs(site,server._wl36_utc(hour))
                    check(h["coverage"]["complete_quarters"]==4 and h["occupancy"][0]["observed_peak"]==0,"hour compiles all four reviewed intervals without image retrieval")
                    hs=await server.wl36_save_hour_summary(site,server._wl36_utc(hour),h["source_hash"],"No people visible in the reviewed camera views.")
                    check(hs["ok"],"hour receipt persisted through connector")
                    d=await server.wl36_day_inputs(site,str(day))
                    check(d["coverage"]["saved_quarters"]==4 and d["occupancy"][0]["sample_count"]==4,"day compiles exact business window")
                    ds=await server.wl36_save_day_summary(site,str(day),d["source_hash"],"No people visible in the represented camera views.")
                    check(ds["ok"],"daily receipt persisted through connector")
                    p=await server.wl36_report_preview(site,str(day))
                    check(p["ok"] and p["business_measurements"]["measurements"][0]["value"]==0,"canonical report projection preserves real confirmed zero")
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app),base_url="http://127.0.0.1:18080") as client:
                    params={"site_id":site,"stage":"day","business_date":str(day)}
                    r=await client.get("/wl36/dispatch/receipt",params=params)
                    check(r.status_code==403,"actual mounted HTTP app rejects unauthenticated receipt")
                    r=await client.get("/wl36/dispatch/receipt",params=params,headers={"Authorization":"Bearer "+token})
                    check(r.status_code==200 and r.json()["receipt"]["receiptId"]==ds["receipt_id"],"actual mounted HTTP app returns real persisted daily receipt")
                    # A late synthetic frame is inserted after the first four receipts and daily save.
                    # Real plan must name the prior receipt, not treat it as completion of the new job.
                    capture=one("select %s::timestamptz+interval '2 minutes'",frames[0][0])
                    late=one("""insert into events(tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                        values(%s,%s,%s,'visual_sample',%s,now(),now(),%s) returning id""",tenant,site,cam,capture,str(uid)+"-late")
                    db.execute("""insert into snapshots(tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at,capture_source)
                        values(%s,%s,%s,%s,%s,%s,'image/jpeg',%s,'periodic')""",(tenant,late,site,cam,JPEG,len(JPEG),capture))
                    db.commit()
                    plan=await client.get("/wl36/dispatch/plan",params={"stage":"interval"},headers=headers)
                    check(plan.status_code==200,"actual late-evidence planner response")
                    revisions=[x for x in plan.json()["jobs"] if x["startUtc"]==frames[0][0]]
                    check(len(revisions)==1 and revisions[0]["afterReceiptId"]==receipts[0],"actual planner fences late revision against exact prior receipt")
                    prior=await client.get("/wl36/dispatch/receipt",params={"stage":"interval","site_id":site,"start_utc":frames[0][0]},headers=headers)
                    check(prior.status_code==200 and prior.json()["receipt"]["receiptId"]==receipts[0],"prior receipt remains unchanged until new evidence is finalized")
                    claim=await server.wl36_claim(site,frames[0][0])
                    check(claim["ok"] and claim["revision"]==2 and claim["remaining"]==1,"late revision offers only the new frame")
                    j,t=claim["job_id"],claim["claim_token"]
                    await server.wl36_next_images(site,j,t)
                    await server.wl36_save_image_observations(site,j,t,[{"event_id":late,"people":0}])
                    revised=await server.wl36_finalize_interval(site,j,t,"No people visible in the represented camera views.",[],[],[])
                    check(revised["ok"] and revised["receipt_id"]!=receipts[0],"new receipt is actually saved after inspecting new synthetic frame")
                    plan=await client.get("/wl36/dispatch/plan",params={"stage":"hour"},headers=headers)
                    check(plan.status_code==200 and any(x.get("afterReceiptId")==hs["receipt_id"] for x in plan.json()["jobs"]),"actual planner discovers changed downstream hour receipt")

            print(f"{checks}/{checks} actual connector PostgreSQL checks passed")
        finally:
            db.rollback()
            if tenant:
                db.execute("delete from tenants where id=%s",(tenant,))
            db.execute("delete from auth.users where id=%s",(uid,))
            db.commit()
if __name__=="__main__":
    if sys.platform=="win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    asyncio.run(main())
