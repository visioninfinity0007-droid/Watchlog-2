"""Disposable PG contract: commercial grants are not customer-configurable rules."""
import json
import os
import psycopg
from psycopg.types.json import Jsonb

def main():
    assert os.environ.get("WATCHLOG_CI_PLAIN_POSTGRES") == "1", "disposable database only"
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
        user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],
        dbname=os.environ["SUPABASE_DB_NAME"]) as conn, conn.cursor() as c:
        def one(sql,*args):
            return c.execute(sql,args or None).fetchone()[0]
        def call(role,uid,sql,*args,denied=None):
            c.execute("savepoint actor")
            c.execute("select set_config('request.jwt.claims',%s,true)",
                (json.dumps({"role":role,"sub":str(uid)} if uid else {"role":role}),))
            assert role in ("authenticated","anon","service_role")
            c.execute("set local role "+role)
            try:
                result=one(sql,*args)
            except psycopg.Error as exc:
                c.execute("rollback to savepoint actor")
                c.execute("release savepoint actor")
                if denied is None or exc.sqlstate != denied: raise
                return None
            c.execute("reset role")
            c.execute("release savepoint actor")
            assert denied is None,"unexpected authorization"
            return result
        def auth(uid,sql,*args,**kw):
            return call("authenticated",uid,sql,*args,**kw)
        try:
            owner,other,admin,support=[one("insert into auth.users(email) values(%s) returning id",x+"@feature-fixture.test") for x in ("owner","other","admin","support")]
            c.execute("insert into platform_admins(user_id,role) values(%s,'platform_owner'),(%s,'platform_support')",(admin,support))
            tenant=auth(owner,"select wl_bootstrap_tenant(%s,%s)","Features A","Site A")["tenant_id"]
            foreign=auth(other,"select wl_bootstrap_tenant(%s,%s)","Features B","Site B")["tenant_id"]
            site=one("select id from sites where tenant_id=%s",tenant)
            other_site=one("select id from sites where tenant_id=%s",foreign)
            def cam(t,s,ch):
                return one("insert into cameras(tenant_id,site_id,channel,name,analytics_enabled) values(%s,%s,%s,'fixture',true) returning id",t,s,ch)
            a,b,foreign_cam=cam(tenant,site,"1"),cam(tenant,site,"2"),cam(foreign,other_site,"1")
            rule_sql="""insert into monitoring_rules(tenant_id,site_id,camera_id,name,rule_type,analytic_key,object_classes,enabled)
                         values(%s,%s,%s,'fixture','line_crossing',%s,array['person'],%s) returning id"""
            rule=one(rule_sql,tenant,site,a,"visitor_flow",True)
            enroll="select wl_platform_enroll_camera_entitlements(%s,%s,%s)"
            write="select wl_platform_set_camera_feature(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)"
            read="select wl_my_camera_features(%s)"
            starts=one("select now()-interval '1 day'")
            ends=one("select now()+interval '1 day'")
            def grant(camera,key="visitor_flow",enabled=True,start=starts,end=ends,actor=admin,**kw):
                return auth(actor,write,tenant,site,camera,key,start,end,enabled,"purchase","fixture-order-1","fixture authorization",**kw)
            assert auth(owner,read,site)=={"site_id":str(site),"managed":False,"features":[]}
            auth(other,read,site,denied="42501")
            call("anon",None,read,site,denied="42501")
            auth(owner,write,tenant,site,a,"visitor_flow",starts,ends,True,"purchase","fixture-order-1","fixture authorization",denied="42501")
            grant(a,actor=support,denied="42501")
            grant(foreign_cam,denied="42501")
            grant(a,key="not-a-feature",denied="22023")
            grant(a,start=ends,end=starts,denied="22023")
            auth(owner,enroll,tenant,site,"fixture enrollment",denied="42501")
            auth(admin,enroll,foreign,site,"fixture enrollment",denied="42501")
            auth(admin,enroll,tenant,site,"fixture enrollment",denied="55000")
            inventory="select wl_platform_camera_features(%s,%s)"
            auth(owner,inventory,tenant,site,denied="42501")
            call("anon",None,inventory,tenant,site,denied="42501")
            call("service_role",None,inventory,tenant,site,denied="42501")
            auth(admin,inventory,tenant,other_site,denied="42501")
            pending=auth(support,inventory,tenant,site)
            assert pending["managed"] is False and len(pending["cameras"])==2
            assert pending["features"]==[] and pending["unreconciled"][0]["rule_id"]==str(rule)
            assert grant(a)["enabled"] is True
            staged=auth(admin,inventory,tenant,site)
            assert not staged["managed"] and staged["unreconciled"]==[]
            assert staged["features"][0]["authorization_ref"]=="fixture-order-1"
            assert auth(admin,enroll,tenant,site,"fixture enrollment")["changed"]
            assert not auth(admin,enroll,tenant,site,"fixture enrollment")["changed"]
            assert auth(admin,inventory,tenant,site)["managed"]
            features=auth(owner,read,site)
            assert features["managed"] and features["features"][0]["effective"]
            assert "authorization_ref" not in features["features"][0]
            assert one("select count(*) from platform_admin_audit where tenant_id=%s and action like 'camera_feature_entitlement%%'",tenant)==2
            call("service_role",None,"select count(*) from camera_feature_entitlements",denied="42501")
            auth(owner,"select count(*) from camera_feature_entitlements",denied="42501")
            # Real customer rule RPC: same paid feature on A allowed; B or another feature denied.
            upsert="""select wl_upsert_monitoring_rule_v2(p_id=>null,p_camera_id=>%s,p_analytic_key=>%s,
              p_name=>'fixture',p_rule_type=>'line_crossing',p_object_classes=>array['person'],p_geometry=>%s,p_enabled=>%s)"""
            geometry=Jsonb({"type":"line","points":[[0.1,0.2],[0.8,0.8]]})
            auth(owner,upsert,b,"visitor_flow",geometry,True,denied="42501")
            auth(owner,upsert,a,"boundary_monitoring",geometry,True,denied="42501")
            assert auth(owner,upsert,a,"visitor_flow",geometry,True)["id"]
            disabled=auth(owner,upsert,b,"visitor_flow",geometry,False)["id"]
            c.execute("savepoint direct_rule")
            try:
                c.execute("update monitoring_rules set enabled=true where id=%s",(disabled,))
                raise AssertionError("direct write bypass")
            except psycopg.Error as exc:
                assert exc.sqlstate=="42501"
                c.execute("rollback to savepoint direct_rule")
            c.execute("release savepoint direct_rule")
            # Agent protocol: identical token preserves cache; revoked/expired grants never reach config.
            key="fixture-entitlement-agent"
            agent=one("insert into agents(tenant_id,site_id,agent_key_hash) values(%s,%s,encode(sha256(%s::bytea),'hex')) returning id",tenant,site,key)
            config="select wl_agent_analytics_config(%s,%s,%s)"
            def poll(version=0):
                return call("anon",None,config,agent,key,version)
            def rule_ids(payload):
                return {r["id"] for cam in payload["config"]["cameras"] for r in cam["rules"]}
            first=poll()
            assert str(rule) in rule_ids(first)
            assert not poll(first["version"])["changed"]
            ingest="select wl_ingest_analytic_events(%s,%s,%s)"
            recorder=one("select recorder_id from cameras where id=%s",a)
            assert recorder is not None
            c.execute("update recorders set is_configured=true where id=%s",(recorder,))
            def event(dedupe,at=None):
                return {"rule_id":str(rule),"recorder_id":str(recorder),"channel":"1",
                    "event_type":"line_crossing","object_class":"person","direction":"in",
                    "occurred_at":str(at or one("select now()")),"dedupe_key":dedupe}
            def send(*events):
                return call("anon",None,ingest,agent,key,Jsonb(list(events)))
            assert send(event("paid-event"))["inserted"]==1
            assert send(event("paid-event"))["inserted"]==0
            assert send(event("before-contract",one("select now()-interval '3 days'")))["inserted"]==0
            # Model a date boundary without sleeping or writing the site version.
            c.execute("update camera_feature_entitlements set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where camera_id=%s and feature_key='visitor_flow'",(a,))
            expired=poll(first["version"])
            assert expired["changed"] and str(rule) not in rule_ids(expired)
            assert not auth(owner,read,site)["features"][0]["effective"]
            assert send(event("expired-event"))["inserted"]==0
            grant(a)
            assert str(rule) in rule_ids(poll(expired["version"]))
            grant(a,enabled=False)
            assert str(rule) not in rule_ids(poll())
            assert send(event("revoked-event"))["inserted"]==0
            # A different feature on the same camera can be purchased independently.
            grant(a,key="boundary_monitoring")
            assert auth(owner,upsert,a,"boundary_monitoring",geometry,True)["id"]
            assert auth(other,read,other_site)["managed"] is False
            print("PASS: commercial roles, scope, enrollment reconciliation, direct/RPC activation, customer view, dated cache token, expiry, revocation, independent features, ingestion and deduplication")
        finally:
            conn.rollback()

if __name__=="__main__":
    main()
