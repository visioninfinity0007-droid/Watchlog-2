"""Isolated PostgreSQL contract for the new industry profile configuration."""
import json
import os
import psycopg
from psycopg.types.json import Jsonb

def main():
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],
                          port=os.environ["SUPABASE_DB_PORT"],
                          user=os.environ["SUPABASE_DB_USER"],
                          password=os.environ["SUPABASE_DB_PASSWORD"],
                          dbname=os.environ["SUPABASE_DB_NAME"]) as conn, conn.cursor() as c:
        def one(q,*args):
            return c.execute(q,args or None).fetchone()[0]
        def auth(uid,q,*args,denied=False,role="authenticated"):
            c.execute("savepoint caller")
            c.execute("select set_config('request.jwt.claims',%s,true)",
                      (json.dumps({"sub":str(uid),"role":role}),))
            assert role in ("authenticated","anon")
            c.execute("set local role "+role)
            try:
                result=one(q,*args)
            except psycopg.Error:
                c.execute("rollback to savepoint caller")
                c.execute("release savepoint caller")
                if not denied: raise
                return None
            c.execute("reset role")
            c.execute("release savepoint caller")
            assert not denied,"unauthorized operation succeeded"
            return result
        try:
            a,b,admin=[one("insert into auth.users(email) values(%s) returning id",x+"@industry.test") for x in ("a","b","admin")]
            c.execute("insert into platform_admins(user_id,role) values(%s,'platform_owner')",(admin,))
            t=auth(a,"select wl_bootstrap_tenant(%s,%s)","Industry A","Site A")["tenant_id"]
            u=auth(b,"select wl_bootstrap_tenant(%s,%s)","Industry B","Site B")["tenant_id"]
            site=one("select id from sites where tenant_id=%s",t)
            other_site=one("select id from sites where tenant_id=%s",u)
            ctx="select wl_upsert_site_context(p_site_id=>%s,p_site_type=>%s,p_open_time=>'09:00'::time,p_close_time=>'18:00'::time,p_working_days=>array[1,2,3,4,5])"
            config="select wl_platform_set_site_profile(%s,%s,%s,'09:00'::time,'18:00'::time,false,array[1,2,3,4,5],'approved fixture')"
            discovery="select wl_save_business_discovery(%s,%s,%s,true)"
            period="select wl_site_period(%s,2,true)"
            for i,kind in enumerate(("dark_store","security_company","site_association")):
                auth(a,ctx,other_site,kind,denied=True)
                auth(a,ctx,site,kind,denied=True,role="anon")
                assert auth(a,ctx,site,kind)["ok"]
                assert one("select site_type from site_business_context where site_id=%s",site)==kind
                p=auth(a,period,site)
                assert p["enabled"] is True and p["schema"]=="site-period-v1" and p["site_type"]==kind,p
                auth(b,period,site,denied=True)
                auth(a,config,t,site,kind,denied=True)
                auth(admin,config,u,site,kind,denied=True)
                assert auth(admin,config,t,site,kind)["site_type"]==kind
                d=dict(industry=kind,open_time="09:00",close_time="18:00",working_days=[1,2,3,4,5],
                       schedule_confirmed=True,answers={"priorities":"approved aggregate operations fixture"},skipped=[])
                auth(b,discovery,site,i,Jsonb(d),denied=True)
                result=auth(a,discovery,site,i,Jsonb(d))
                assert result["context"]["site_type"]==kind and result["revision"]==i+1
            for role in ("packing","order_handover","guard_post","equipment_area","waste_collection","access_road","sales_floor","checkout","loading_dock","dining"):
                assert one("select wl_analytics_valid_purpose(%s)",role) is True
            assert one("select wl_analytics_valid_purpose(%s)","unapproved-role") is False
            auth(a,ctx,site,"invalid_industry",denied=True)
            assert one("select count(*) from monitoring_rules where site_id=%s",site)==0
            # Explicit eight-camera pilot; attestations never enable monitoring.
            import uuid
            viewer,manager=[one("insert into auth.users(email) values(%s) returning id",x+"@industry.test") for x in ("viewer","manager")]
            c.execute("insert into memberships(user_id,tenant_id,role) values(%s,%s,'viewer'),(%s,%s,'admin')",(viewer,t,manager,t))
            read="select wl_my_association_pilot(%s)"
            save="select wl_save_association_pilot(%s,%s,%s,%s,%s)"
            mapping={}
            for i in range(8):
                purpose=("common_area","waste_collection","access_road")[i%3]
                cid=one("insert into cameras(tenant_id,site_id,channel,name,purpose,is_configured,analytics_enabled) values(%s,%s,%s,'fixture',%s,true,false) returning id",t,site,i+1,purpose)
                mapping[str(cid)]=purpose
            checks=dict(permission=True,network=True,reporting=True,alerts=True,privacy=True,field_acceptance=False)
            ref=uuid.uuid4()
            def submit(actor=a,rev=0,m=mapping,ch=checks,**kw):return auth(actor,save,site,rev,Jsonb(m),Jsonb(ch),ref,**kw)
            # A matching industry is insufficient. No global pilot switch.
            assert auth(a,read,site)["applicable"] is False
            submit(denied=True)
            c.execute("insert into association_pilot_sites(tenant_id,site_id) values (%s,%s)",(t,site))
            auth(a,"select * from association_pilot_sites",denied=True)
            sibling=one("insert into sites(tenant_id,name,site_type) values(%s,'Other site','site_association') returning id",t)
            assert auth(a,read,sibling)["applicable"] is False
            auth(a,save,sibling,0,Jsonb(mapping),Jsonb(checks),ref,denied=True)
            assert auth(a,read,site)["status"]=="not_prepared"
            auth(b,read,site,denied=True)
            auth(viewer,read,site,denied=True)
            submit(actor=manager,denied=True)
            submit(m=dict(list(mapping.items())[:7]),denied=True)
            submit(m={**mapping,str(uuid.uuid4()):"common_area"},denied=True)
            bad=dict(mapping);bad.pop(next(iter(bad)));bad[str(uuid.uuid4())]="common_area"
            submit(m=bad,denied=True)
            submit(ch={**checks,"network":"true"},denied=True)
            first=submit()
            assert first["revision"]==1 and first["status"]=="preparation_incomplete" and first["activation"]=="not_performed"
            submit(denied=True)
            second=submit(rev=1,ch={**checks,"field_acceptance":True})
            assert second["status"]=="attested_ready" and second["revision"]==2
            assert auth(manager,read,site)["can_edit"] is False
            c.execute("update cameras set is_configured=false where id=%s",(next(iter(mapping)),))
            assert auth(a,read,site)["status"]=="mapping_changed"
            assert one("select count(*) from cameras where site_id=%s and analytics_enabled",site)==0
            assert one("select count(*) from monitoring_rules where site_id=%s",site)==0
            auth(a,"select count(*) from association_pilot_revisions",denied=True)
            board="select wl_recorder_board(%s)"
            auth(viewer,board,site,denied=True)
            auth(b,board,site,denied=True)
            auth(a,board,None,denied=True)
            assert any(row["site_id"]==str(site) for row in auth(admin,board,None)["sites"])
            camera=next(iter(mapping))
            rec=one("select recorder_id from cameras where id=%s",camera)
            second_rec=one("insert into recorders(tenant_id,site_id,local_key,display_name,is_primary,is_configured) values(%s,%s,'fixture-second','Second',false,true) returning id",t,site)
            for _ in range(2):
                one("select wl_sync_recorder_cameras_core(%s,%s,%s,%s)",t,site,second_rec,Jsonb([{"channel":"1","is_configured":False},{"channel":"1","is_configured":False}]))
            assert "1" in one("select wl_sync_recorder_cameras_core(%s,%s,%s,%s)",t,site,second_rec,Jsonb([]))
            inventory=auth(a,board,site)["sites"][0]["recorders"]
            assert len([r for r in inventory if r["id"]==str(second_rec) and r["discovered"]==1 and len(r["cameras"])==1])==1
            assert sum(c["channel"]=="1" for r in inventory for c in r["cameras"])==2
            # Exercise the actual Setup save RPC, with two physical channel 1 inputs.
            other=next(r for r in inventory if r["id"]==str(second_rec))["cameras"][0]["id"]
            setup="select wl_ai_setup_camera(%s,%s,%s,%s,%s)"
            def secondary():
                rows=auth(a,"select wl_ai_context(%s)",site)["cameras"]
                matches=[r for r in rows if r["id"]==other and r["recorder_id"]==str(second_rec)]
                assert len(matches)==1 and str(matches[0]["channel"])=="1"
                return matches[0]
            assert not secondary()["monitor"]
            for actor,place in [(viewer,site),(b,site),(a,sibling)]:
                auth(actor,setup,place,other,"Denied","entrance",True,denied=True)
            assert auth(manager,setup,site,other,"Secondary door","entrance",True)["camera"]["id"]==other
            for payload in [[],[{"channel":"1","name":"Reset","is_configured":False}]*2]:
                one("select wl_sync_recorder_cameras_core(%s,%s,%s,%s)",t,site,second_rec,Jsonb(payload))
                row=secondary()
                assert row["monitor"] and row["name"]=="Secondary door" and row["purpose"]=="entrance"
                assert not one("select is_configured from cameras where id=%s",camera)
            assert not auth(a,setup,site,other,None,None,False)["camera"]["monitor"]
            one("select wl_sync_recorder_cameras_core(%s,%s,%s,%s)",t,site,second_rec,Jsonb([{"channel":"1","is_configured":True}]))
            assert not secondary()["monitor"]
            print("PASS: secondary selection persists across empty and duplicate sync, owner and admin scope")
            event=one("insert into events(tenant_id,site_id,camera_id,recorder_id,event_type,device_ts,agent_ts,dedupe_key) values(%s,%s,%s,%s,'motion',now(),now(),'fixture-incident-event') returning id",t,site,camera,rec)
            one("insert into snapshots(tenant_id,site_id,camera_id,event_id,captured_at,capture_source,image,bytes,content_type) values(%s,%s,%s,%s,now(),'event_time',decode('010203','hex'),3,'image/jpeg') returning id",t,site,camera,event)
            incident=one("insert into operations_incidents(tenant_id,site_id,camera_id,incident_type,occurred_at,incident_started_at,last_activity_at,dedupe_key,detail) values(%s,%s,%s,'restricted_area_activity',now(),now(),now(),'fixture-incident',%s) returning id",t,site,camera,Jsonb({"event_ids":[event,event]}))
            media="select wl_incident_media(%s,%s,%s)"
            assert len(auth(a,media,site,incident,None)["frames"])==1
            assert auth(a,media,site,incident,event)["image_b64"]=="AQID"
            assert auth(a,media,site,incident,event+1) is None
            auth(b,media,site,incident,None,denied=True)
            auth(a,media,sibling,incident,None,denied=True)
            c.execute("update operations_incidents set status='open',detail=detail||jsonb_build_object('source','detection_rules') where id=%s",(incident,))
            report="select wl_my_daily_intelligence(%s,null)"
            auth(b,report,site,denied=True)
            def linked(uid):
                return [x for x in auth(uid,report,site)["incidents"] if x.get("operations_incident_id")==str(incident)]
            assert len(linked(a))==1
            c.execute("update operations_incidents set sensitive=true where id=%s",(incident,))
            assert not linked(a)
            c.execute("update operations_incidents set sensitive=false where id=%s",(incident,))
            print("PASS: daily incident identifier and sensitive exclusion")
            c.execute("update cameras set image_review_excluded=true where id=%s",(camera,))
            assert auth(a,media,site,incident,None)["restricted"]
            print("PASS: isolated pilot, overlapping recorder channels, repeated sync, scoped event-time media and exclusion")
            print("PASS: eight-camera association pilot, exact purpose scope, readiness attestations, immutable revisions, stale/foreign/role denial, mapping drift and no activation")
            print("PASS: three industry profiles, customer and platform configuration, discovery revisions, tenant isolation, period schema, camera-purpose allowlist, no automatic monitoring enablement")
        finally:
            conn.rollback()
if __name__=="__main__":
    main()
