"""Isolated PG warehouse contract: no provider connection, all fixture writes rolled back."""
import os,json
import psycopg
from psycopg.types.json import Jsonb

def main():
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
        user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],
        dbname=os.environ["SUPABASE_DB_NAME"]) as conn, conn.cursor() as c:
        def one(sql,*args):
            return c.execute(sql,args or None).fetchone()[0]
        def role_call(role,uid,sql,*args,denied=False):
            c.execute("savepoint actor")
            c.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":str(uid),"role":role}) if uid else json.dumps({"role":role}),))
            assert role in ("authenticated","service_role","anon")
            c.execute("set local role "+role)
            try:
                result=one(sql,*args)
            except psycopg.Error:
                c.execute("rollback to savepoint actor")
                c.execute("release savepoint actor")
                if not denied: raise
                return None
            c.execute("reset role")
            c.execute("release savepoint actor")
            assert not denied,"unexpected allowed operation"
            return result
        def auth(uid,sql,*args,**kw):return role_call("authenticated",uid,sql,*args,**kw)
        def svc(sql,*args,**kw):return role_call("service_role",None,sql,*args,**kw)
        try:
            admin,a,b=[one("insert into auth.users(email) values(%s) returning id",x+"@warehouse.test") for x in ("admin","a","b")]
            c.execute("insert into platform_admins(user_id,role) values(%s,'platform_owner')",(admin,))
            t=auth(a,"select wl_bootstrap_tenant(%s,%s)","Warehouse A","Site A")
            u=auth(b,"select wl_bootstrap_tenant(%s,%s)","Warehouse B","Site B")
            tenant,other=t["tenant_id"],u["tenant_id"]
            site=one("select id from sites where tenant_id=%s",tenant)
            other_site=one("select id from sites where tenant_id=%s",other)
            config="select wl_platform_warehouse_configure(%s,%s,%s,%s)"
            claim="select wl_warehouse_claim(%s,%s)"
            commit="select wl_warehouse_commit(%s,%s,%s,%s,%s,%s,%s,%s)"
            fail="select wl_warehouse_fail(%s,%s,%s)"
            health="select wl_my_warehouse_health(%s)"
            inventory="select wl_platform_warehouse_sources(%s,%s)"
            stage="select wl_platform_warehouse_stage(%s,%s,%s,%s)"
            pause="select wl_platform_warehouse_pause(%s,%s,%s,%s)"
            auth(a,inventory,tenant,site,denied=True)
            role_call("anon",None,inventory,tenant,site,denied=True)
            svc(inventory,tenant,site,denied=True)
            auth(admin,inventory,tenant,other_site,denied=True)
            assert auth(admin,inventory,tenant,site)["sources"]==[]
            auth(admin,stage,tenant,site,"staged","approved staging",denied=True)
            c.execute("update sites set site_type='warehouse' where id=%s",(site,))
            auth(a,stage,tenant,site,"staged","approved staging",denied=True)
            auth(admin,stage,other,site,"staged","approved staging",denied=True)
            staged=auth(admin,stage,tenant,site,"staged","approved staging")
            assert staged["enabled"] is False and svc(claim,staged["id"],"staged") is None
            auth(admin,stage,tenant,site,"staged","duplicate staging",denied=True)
            auth(admin,pause,tenant,site,staged["id"],"already disabled",denied=True)
            auth(a,config,site,"fixture",True,"verified fixture",denied=True)
            x=auth(admin,config,site,"fixture",False,"configure fixture")
            key=x["id"]
            assert svc(claim,key,"fixture") is None
            auth(admin,config,site,"fixture",True,"authorize fixture")
            auth(a,claim,key,"fixture",denied=True)
            role_call("anon",None,health,site,denied=True)
            auth(b,health,site,denied=True)
            auth(a,"select count(*) from warehouse_source_records",denied=True)
            svc("select count(*) from warehouse_integrations",denied=True)
            assert svc(claim,key,"wrong") is None
            lease=svc(claim,key,"fixture")
            assert lease["site_id"]==str(site) and lease["tenant_id"]==str(tenant)
            assert svc(claim,key,"fixture") is None
            def rec(src="receipt-1",rev=1,qty="2.00",**kw):
                d=dict(source_id=src,revision=rev,kind="goods_received",occurred_at="2026-12-01T12:30:00+05:00",
                       state="received",zone_ref="loading-a",quantity=qty,unit="carton")
                d.update(kw);return d
            def send(l,rows,nxt,**kw):
                return svc(commit,key,kw.get("tenant",tenant),kw.get("site",site),l["lease_token"],l["cursor"],nxt,False,Jsonb(rows),denied=kw.get("denied",False))
            send(lease,[rec()],"c1",tenant=other,site=other_site,denied=True)
            send(lease,[rec(password="fixture")],"c1",denied=True)
            send(lease,[rec(occurred_at="2026-12-01T12:30:00")],"c1",denied=True)
            assert send(lease,[rec()],"c1")["inserted"]==1
            send(lease,[rec()],"c2",denied=True)
            l=svc(claim,key,"fixture")
            assert l["cursor"]=="c1"
            assert send(l,[rec(qty="2"),rec(rev=2,qty="3")],"c2")["inserted"]==1
            l=svc(claim,key,"fixture")
            send(l,[rec("receipt-2"),rec(qty="999")],"c3",denied=True)
            assert one("select count(*) from warehouse_source_records where integration_id=%s",key)==2
            assert one("select cursor from warehouse_integrations where id=%s",key)=="c2"
            send(l,[rec("receipt-3")],"c1",denied=True)
            send(l,[rec(rev=3,kind="dispatch")],"c3",denied=True)
            assert svc(fail,key,l["lease_token"],"retry") is True
            assert svc(claim,key,"fixture") is None
            assert one("select cursor from warehouse_integrations where id=%s",key)=="c2"
            c.execute("update warehouse_integrations set retry_at=clock_timestamp()-interval '1 second' where id=%s",(key,))
            l=svc(claim,key,"fixture")
            c.execute("update warehouse_integrations set lease_until=clock_timestamp()-interval '1 second' where id=%s",(key,))
            send(l,[rec("expired")],"c3",denied=True)
            replacement=svc(claim,key,"fixture")
            assert replacement["lease_token"]!=l["lease_token"]
            assert send(replacement,[rec("receipt-2")],"c3")["inserted"]==1
            h=next(x for x in auth(a,health,site) if x["id"]==key)
            inv=auth(admin,inventory,tenant,site)
            assert inv["tenant_id"]==str(tenant) and inv["site_id"]==str(site) and inv["site_type"]=="warehouse"
            row=next(x for x in inv["sources"] if x["id"]==key)
            assert set(row)=={"id","provider_ref","enabled","state","last_success"} and row["state"]=="ok"
            auth(a,pause,tenant,site,key,"not permitted",denied=True)
            auth(admin,pause,other,site,key,"wrong tenant",denied=True)
            assert h["state"]=="ok" and h["source_window_completeness"]=="unknown"
            assert not set(h)&{"cursor","lease_token","provider_ref","tenant_id"}
            assert auth(b,health,other_site)==[]
            l=svc(claim,key,"fixture")
            paused=auth(admin,pause,tenant,site,key,"disable fixture")
            assert paused["id"]==key and paused["enabled"] is False
            assert one("select state from warehouse_integrations where id=%s",key)=="ok"
            auth(admin,pause,tenant,site,key,"repeat pause",denied=True)
            send(l,[rec("disabled")],"c4",denied=True)
            assert one("select cursor from warehouse_integrations where id=%s",key)=="c3"
            assert one("select count(*) from warehouse_source_records where integration_id=%s",key)==3
            # Reconcile only the latest stored source revision in the exact completed site window.
            c.execute("update sites set timezone='UTC' where id=%s",(site,))
            c.execute("""insert into site_business_context(site_id,tenant_id,site_type,open_time,close_time,overnight,working_days)
            values(%s,%s,'warehouse','08:00','18:00',false,array[1,2,3,4,5,6,7])
            on conflict(site_id) do update set site_type='warehouse',open_time='08:00',close_time='18:00',overnight=false,working_days=array[1,2,3,4,5,6,7]""",(site,tenant))
            day=one("select current_date-7")
            read_day="select wl_my_warehouse_record_day(%s,%s)"
            assert auth(a,read_day,site,day)["source_window_completeness"]=="unknown"
            assert auth(a,read_day,site,one("select current_date+1"))["status"]=="calendar_unconfirmed"
            auth(b,read_day,site,day,denied=True)
            role_call("anon",None,read_day,site,day,denied=True)
            svc(read_day,site,day,denied=True)
            viewer=one("insert into auth.users(email) values('viewer@warehouse.test') returning id")
            c.execute("insert into memberships(user_id,tenant_id,role) values(%s,%s,'viewer')",(viewer,tenant))
            auth(viewer,read_day,site,day,denied=True)
            sk=auth(admin,config,site,"summary-fixture",True,"fixture summary")["id"]
            second=auth(admin,config,site,"second-source",True,"fixture summary")["id"]
            def write(source,provider,rows,cur):
                l=svc(claim,source,provider)
                assert l
                return svc(commit,source,tenant,site,l["lease_token"],l["cursor"],cur,False,Jsonb(rows))
            ts=str(day)+"T09:00:00+00:00"
            outside=str(day)+"T19:00:00+00:00"
            write(sk,"summary-fixture",[rec("same",occurred_at=ts),rec("moved",occurred_at=ts),rec("dispatch",kind="dispatch",occurred_at=ts)],"s1")
            write(sk,"summary-fixture",[rec("same",rev=2,occurred_at=ts),rec("moved",rev=2,occurred_at=outside),rec("boundary",occurred_at=str(day)+"T18:00:00+00:00")],"s2")
            write(second,"second-source",[rec("same",occurred_at=ts)],"b1")
            summary=auth(a,read_day,site,day)
            assert summary["status"]=="stored_records_only" and summary["source_window_completeness"]=="unknown"
            by_id={r["id"]:r for r in summary["sources"]}
            assert by_id[sk]["record_count"]==2 and by_id[sk]["kinds"]["goods_received"]==1 and by_id[sk]["kinds"]["dispatch"]==1
            assert by_id[second]["record_count"]==1
            assert by_id[staged["id"]]["state"]=="no_records" and by_id[staged["id"]]["record_count"] is None and by_id[staged["id"]]["kinds"] is None
            assert not any(k in json.dumps(summary) for k in ("source_id","provider_ref","receipt-1","loading-a","quantity","cursor","payload"))
            # Bounded fixture: oversize source revision set must not produce truncated counts.
            c.execute("""insert into warehouse_source_records(integration_id,tenant_id,site_id,source_id,revision,kind,occurred_at,payload)
            select %s,%s,%s,'limit-'||g,1,'goods_received',%s::timestamptz,'{}'::jsonb from generate_series(1,10001) g""",(sk,tenant,site,ts))
            oversized=auth(a,read_day,site,day)
            assert oversized["status"]=="limit_exceeded" and oversized["sources"]==[]
            print("PASS: stored record day, latest revision correction, exact window, provider separation, unknown empty, role/scope isolation and bounded scan")
            print("PASS: config authorization/audit path, tenant isolation, private grants, exclusive leases, cursor replay, strict record normalization, atomic conflicts, retry, expiry, disabled integration, customer-safe health")
        finally:
            conn.rollback()
if __name__=="__main__":
    main()
