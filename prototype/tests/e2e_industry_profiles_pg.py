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
            print("PASS: three industry profiles, customer and platform configuration, discovery revisions, tenant isolation, period schema, camera-purpose allowlist, no automatic monitoring enablement")
        finally:
            conn.rollback()
if __name__=="__main__":
    main()
