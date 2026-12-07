"""Non-biometric visit register; run only in disposable Postgres."""
import os,json,uuid
import psycopg
def main():
    assert os.environ.get("WATCHLOG_CI_PLAIN_POSTGRES")=="1"
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
        user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],
        dbname=os.environ["SUPABASE_DB_NAME"]) as conn, conn.cursor() as c:
        def one(sql,*args):return c.execute(sql,args or None).fetchone()[0]
        def call(role,uid,sql,*args,denied=None):
            c.execute("savepoint actor")
            c.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"role":role,"sub":str(uid)} if uid else {"role":role}),))
            assert role in ("authenticated","anon","service_role")
            c.execute("set local role "+role)
            try:result=one(sql,*args)
            except psycopg.Error as exc:
                c.execute("rollback to savepoint actor");c.execute("release savepoint actor")
                if denied!=exc.sqlstate:raise
                return None
            c.execute("reset role");c.execute("release savepoint actor")
            assert denied is None,"unexpected authorization"
            return result
        def auth(uid,sql,*args,**kw):return call("authenticated",uid,sql,*args,**kw)
        try:
            owner,other,viewer,admin=[one("insert into auth.users(email) values(%s) returning id",x+"@visit-fixture.test") for x in ("owner","other","viewer","admin")]
            t=auth(owner,"select wl_bootstrap_tenant(%s,%s)","Visit A","Site A")["tenant_id"]
            foreign=auth(other,"select wl_bootstrap_tenant(%s,%s)","Visit B","Site B")["tenant_id"]
            site=one("select id from sites where tenant_id=%s",t)
            other_site=one("select id from sites where tenant_id=%s",foreign)
            c.execute("insert into memberships(user_id,tenant_id,role) values(%s,%s,'viewer'),(%s,%s,'admin')",(viewer,t,admin,t))
            read="select wl_my_visit_day(%s,%s)"
            register="select wl_register_visit(%s,%s,%s,%s)"
            depart="select wl_depart_visit(%s,%s)"
            close="select wl_close_visit_day(%s,%s,%s)"
            auth(other,read,site,None,denied="42501")
            auth(viewer,read,site,None,denied="42501")
            call("anon",None,read,site,None,denied="42501")
            call("service_role",None,read,site,None,denied="42501")
            auth(owner,"select count(*) from people_visit_register",denied="42501")
            initial=auth(owner,read,site,None)
            assert initial["can_register"] and initial["recorded_visits"]==0
            assert initial["attendance_status"]=="not_integrated"
            request=uuid.uuid4()
            date=initial["date"]
            auth(owner,register,site,uuid.uuid4(),"visitor","2000-01-01",denied="40001")
            auth(viewer,register,site,request,"visitor",date,denied="42501")
            auth(owner,register,other_site,request,"visitor",date,denied="42501")
            auth(owner,register,site,request,"staff",date,denied="22023")
            created=auth(admin,register,site,request,"recruitment",date)
            assert not created["duplicate"]
            assert auth(owner,register,site,request,"recruitment",date)["duplicate"]
            auth(owner,register,site,request,"visitor",date,denied="23505")
            for cat in ("visitor","temporary_worker","contractor","other"):
                auth(owner,register,site,uuid.uuid4(),cat,date)
            current=auth(owner,read,site,None)
            assert current["recorded_visits"]==5 and current["open_visits"]==5
            assert {r["category"] for r in current["records"]}=={"visitor","temporary_worker","contractor","recruitment","other"}
            assert set(current["records"][0])=={"id","category","arrived_at","departed_at"}
            auth(other,depart,site,created["id"],denied="42501")
            auth(owner,depart,other_site,created["id"],denied="42501")
            assert auth(owner,depart,site,created["id"])["changed"]
            assert not auth(owner,depart,site,created["id"])["changed"]
            assert auth(owner,read,site,None)["open_visits"]==4
            future=one("select current_date+3")
            auth(owner,read,site,future,denied="22023")
            # Isolated historical fixtures, not a backdating feature.
            old=one("select current_date-3")
            old2=one("select current_date-4")
            p=one("insert into people_visit_register(tenant_id,site_id,business_date,request_id,category,arrived_at) values(%s,%s,%s,%s,'contractor',now()-interval '3 days') returning id",t,site,old,uuid.uuid4())
            assert auth(owner,read,site,old)["can_close"]
            auth(owner,close,site,old,"reviewed",denied="55000")
            closed=auth(admin,close,site,old,"incomplete")
            assert closed["status"]=="closed" and closed["completeness"]=="incomplete" and closed["open_visits"]==1
            auth(owner,depart,site,p,denied="55000")
            auth(owner,close,site,old,"reviewed",denied="55000")
            assert auth(owner,close,site,old,"incomplete")["closed_at"]==closed["closed_at"]
            assert auth(owner,close,site,old2,"reviewed")["status"]=="closed"
            def saved(d,partial=False):
                payload={"schema":"daily_intelligence.v4","meta":{"site_id":str(site),"date":str(d),"partial_day":partial},"business_measurements":{"schema":"business-measurements-v1","site_id":str(site),"date":str(d),"measurements":[]}}
                return one("insert into report_snapshots(tenant_id,site_id,report_date,payload,payload_schema) values(%s,%s,%s,%s::jsonb,'daily_intelligence.v4') returning payload",t,site,d,json.dumps(payload))
            incomplete=saved(old)["visit_register"]
            assert incomplete["status"]=="incomplete" and incomplete["recorded_visits"]==1 and incomplete["open_visits"]==1 and incomplete["categories"]["contractor"]==1
            assert set(incomplete)=={"schema","site_id","date","status","recorded_visits","open_visits","categories"}
            zero=saved(old2)["visit_register"]
            assert zero["status"]=="reviewed" and zero["recorded_visits"]==0 and all(v==0 for v in zero["categories"].values())
            old3=one("select current_date-5")
            unknown=saved(old3)["visit_register"]
            assert unknown["status"]=="not_confirmed" and unknown["recorded_visits"] is None
            auth(owner,close,site,old3,"reviewed")
            assert one("update report_snapshots set payload=payload-'visit_register' where site_id=%s and report_date=%s returning payload",site,old3)["visit_register"]==unknown
            old4=one("select current_date-6")
            assert saved(old4,True)["visit_register"]["status"]=="not_confirmed"
            auth(owner,close,site,old4,"reviewed")
            refreshed=one("update report_snapshots set payload=jsonb_set(payload,'{meta,partial_day}','false'::jsonb),revision=revision+1 where site_id=%s and report_date=%s returning payload",site,old4)["visit_register"]
            assert refreshed["status"]=="reviewed" and refreshed["recorded_visits"]==0
            assert auth(owner,"select wl_my_report_snapshot(%s,%s)",site,old)["payload"]["visit_register"]==incomplete
            auth(other,"select wl_my_report_snapshot(%s,%s)",site,old,denied="42501")
            auth(owner,"select wl_report_visit_register(%s,%s,%s)",t,site,old,denied="42501")
            print("PASS: frozen report register: incomplete, reviewed zero, unknown, immutable completed snapshot, partial-to-final refresh, scoped projection and private helper")
            assert auth(other,read,other_site,None)["recorded_visits"]==0
            # Deterministic overnight test: choose a real fixed-offset zone where now is early morning.
            zone=one("select name from pg_timezone_names where name like 'Etc/GMT%%' and extract(hour from now() at time zone name) between 0 and 5 order by name limit 1")
            assert zone
            c.execute("update sites set timezone=%s where id=%s",(zone,other_site))
            c.execute("""insert into site_business_context(site_id,tenant_id,open_time,close_time,overnight,working_days)
                values(%s,%s,'18:00','08:00',true,array[1,2,3,4,5,6,7])
                on conflict(site_id) do update set open_time='18:00',close_time='08:00',overnight=true,working_days=array[1,2,3,4,5,6,7]""",(other_site,foreign))
            yesterday=one("select (now() at time zone %s)::date-1",zone)
            overnight=auth(other,read,other_site,None)
            assert overnight["date"]==str(yesterday) and overnight["calendar_phase"]=="partial"
            assert overnight["can_register"] and not overnight["can_close"]
            assert auth(other,register,other_site,uuid.uuid4(),"contractor",yesterday)["date"]==str(yesterday)
            auth(other,close,other_site,yesterday,"incomplete",denied="55000")
            print("PASS: owner/admin scope, viewer/foreign/anonymous denial, five categories, request idempotency and stale-date protection, recorded departures, date isolation, immutable reviewed/incomplete closure, overnight business date, no identity or attendance inference")
        finally:conn.rollback()
if __name__=="__main__":main()
