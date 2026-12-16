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
            # Approved aggregate attendance source, unrelated to camera recognition.
            c.execute("savepoint attendance_fixture")
            c.execute("update sites set timezone='UTC' where id=%s",(site,))
            c.execute("""insert into site_business_context(site_id,tenant_id,open_time,close_time,overnight,working_days)
            values(%s,%s,'00:00','23:59',false,array[1,2,3,4,5,6,7])
            on conflict(site_id) do update set open_time='00:00',close_time='23:59',overnight=false,working_days=array[1,2,3,4,5,6,7]""",(site,t))
            d=one("select current_date-7")
            staff_read="select wl_my_staff_attendance_day(%s,%s)"
            approve="select wl_approve_staff_attendance_source(%s,%s,%s,%s,%s,%s)"
            record="select wl_record_staff_attendance_day(%s,%s,%s,%s,%s,%s,%s,%s,%s)"
            ref=uuid.uuid4()
            def approval(actor=owner,rev=0,kind="attendance_system",enabled=True,**kw):
                return auth(actor,approve,site,rev,kind,enabled,d,uuid.uuid4(),**kw)
            def entry(actor=admin,rev=0,srev=1,key=ref,counts=(10,6,2,2),when=d,**kw):
                return auth(actor,record,site,when,srev,rev,key,*counts,**kw)
            assert auth(owner,staff_read,site,d)["attendance"]["status"]=="not_confirmed"
            assert not auth(owner,staff_read,site,d)["can_record"]
            auth(other,staff_read,site,d,denied="42501")
            auth(viewer,staff_read,site,d,denied="42501")
            entry(denied="55000")
            approval(actor=admin,denied="42501")
            approval(kind="camera_recognition",denied="22023")
            assert approval()["source_revision"]==1
            approval(denied="40001")
            assert auth(admin,staff_read,site,d)["can_record"]
            assert not auth(admin,staff_read,site,d)["can_approve"]
            entry(counts=(10,6,2,1),denied="22023")
            entry(when=one("select current_date+1"),denied="55000")
            entry(actor=viewer,denied="42501")
            entry(srev=2,denied="40001")
            first=entry()
            assert first["status"]=="incomplete" and first["unresolved"]==2
            assert first==entry()
            entry(counts=(10,7,2,1),denied="23505")
            assert saved(d)["staff_attendance"]==first
            second=entry(rev=1,key=uuid.uuid4(),counts=(10,8,2,0))
            assert second["status"]=="reconciled" and second["revision"]==2
            entry(key=uuid.uuid4(),denied="40001")
            assert one("update report_snapshots set payload=payload-'staff_attendance' where site_id=%s and report_date=%s returning payload",site,d)["staff_attendance"]==first
            assert auth(owner,"select wl_my_report_snapshot(%s,%s)",site,d)["payload"]["staff_attendance"]==first
            auth(owner,"select count(*) from staff_attendance_day_history",denied="42501")
            auth(owner,"select wl_attendance_day_projection(%s,%s,%s)",t,site,d,denied="42501")
            assert approval(rev=1,enabled=False)["source_revision"]==2
            entry(rev=2,srev=2,key=uuid.uuid4(),denied="55000")
            assert auth(owner,staff_read,site,d)["attendance"]==second
            # POS aggregate source approval and source receipt, using the exact completed business window.
            from psycopg.types.json import Jsonb
            source=uuid.uuid4()
            posread="select wl_my_pos_source(%s,%s)"
            posapprove="select wl_approve_pos_source(%s,%s,%s,%s,%s,%s)"
            poswrite="select wl_record_pos_window(%s,%s,%s,%s,%s,%s,%s,%s)"
            window=one("select wl_goal_day_internal(%s,%s,%s)",t,site,d)
            result={"scope":[str(t),str(site),str(source)],"start":window["from"],"end":window["to"],"currency":"PKR","state":"source_complete","pages":1,"sale_records":2,"refund_records":1,"gross_sales_minor":12345,"refund_minor":500}
            request=uuid.uuid4()
            def posentry(rev=1,expected=0,key=request,data=result,**kw):
                return call("service_role",None,poswrite,t,site,source,rev,d,expected,key,Jsonb(data),**kw)
            assert auth(owner,posread,site,d)["receipt"] is None
            auth(viewer,posread,site,d,denied="42501")
            auth(other,posread,site,d,denied="42501")
            posentry(denied="55000")
            auth(admin,posapprove,site,source,"PKR",True,0,"fixture approval",denied="42501")
            assert auth(owner,posapprove,site,source,"PKR",True,0,"fixture approval")["enabled"]
            auth(owner,poswrite,t,site,source,1,d,0,request,Jsonb(result),denied="42501")
            posentry(data={**result,"scope":[str(t),str(other_site),str(source)]},denied="22023")
            posentry(data={**result,"customer_name":"fixture forbidden"},denied="22023")
            firstpos=posentry()
            assert firstpos["state"]=="source_complete" and firstpos==posentry()
            posentry(data={**result,"gross_sales_minor":999},denied="23505")
            assert auth(admin,posread,site,d)["receipt"]["gross_sales_minor"]==12345
            # Save a partial report while the first receipt is complete, then confirm
            # its independent, private financial supplement. No general payload disclosure.
            supp="select wl_my_pos_report_supplement(%s,%s)"
            # Attendance already saved a report for d earlier in this fixture.
            # A completed report saved before POS approval must not be backfilled.
            assert auth(owner,supp,site,d)["report_revision"] is None
            c.execute("savepoint pos_report_fixture")
            c.execute("delete from report_snapshots where site_id=%s and report_date=%s",(site,d))
            payload=saved(d,True)
            assert "pos" not in payload and "pos_financials" not in payload
            frozen=auth(owner,supp,site,d)
            assert frozen["receipt"]["gross_sales_minor"]==12345 and frozen["report_revision"]==1
            assert auth(admin,supp,site,d)==frozen
            auth(viewer,supp,site,d,denied="42501")
            auth(other,supp,site,d,denied="42501")
            auth(owner,"select count(*) from pos_report_supplements",denied="42501")
            assert "12345" not in json.dumps(auth(viewer,"select wl_my_report_snapshot(%s,%s)",site,d)["payload"])

            unknown={**result,"state":"incomplete","sale_records":None,"refund_records":None,"gross_sales_minor":None,"refund_minor":None}
            assert posentry(expected=1,key=uuid.uuid4(),data=unknown)["revision"]==2
            assert auth(owner,posread,site,d)["receipt"]["gross_sales_minor"] is None
            assert auth(owner,supp,site,d)==frozen
            c.execute("update report_snapshots set payload=jsonb_set(payload,'{meta,partial_day}','false'::jsonb),revision=revision+1 where site_id=%s and report_date=%s",(site,d))
            final=auth(owner,supp,site,d)
            assert final["receipt"]["state"]=="incomplete" and final["receipt"]["gross_sales_minor"] is None and final["report_revision"]==2
            c.execute("update report_snapshots set payload=payload,revision=revision+1 where site_id=%s and report_date=%s",(site,d))
            assert auth(owner,supp,site,d)==final
            c.execute("rollback to savepoint pos_report_fixture")
            c.execute("release savepoint pos_report_fixture")
            # Reapply the second receipt after rolling back the isolated report fixture.
            posentry(expected=1,key=uuid.uuid4(),data=unknown)
            print("PASS: private POS report supplement, no shared financial payload, no backfill, immutable completed report and partial finalization")

            posentry(expected=1,key=uuid.uuid4(),denied="40001")
            auth(owner,posapprove,site,source,"PKR",False,1,"fixture revoke")
            posentry(rev=2,expected=2,key=uuid.uuid4(),denied="55000")
            auth(owner,"select count(*) from pos_window_receipts",denied="42501")
            assert one("select count(*) from pos_source_approval_history where site_id=%s",site)==2
            print("PASS: POS approved source, exact completed window, aggregate revisions, scope denial, incomplete unknown, idempotent reference, revocation and private history")
            c.execute("rollback to savepoint attendance_fixture")
            c.execute("release savepoint attendance_fixture")
            print("PASS: explicit approved attendance source, completed-date reconciliation, role/scope, count balance, immutable revisions, report snapshot, source revocation and no camera inference")
            # Deterministic prior week/month; only the private DB-owner seam accepts a test clock.
            c.execute("savepoint period_delivery")
            c.execute("update sites set timezone='UTC' where id=%s",(site,))
            c.execute("update tenants set account_status='active' where id=%s",(t,))
            end=one("select date_trunc('week',current_date-7)::date-1")
            due=one("select (%s::date+1)::timestamptz+interval '12 hours'",end)
            rid=one("insert into report_recipients(tenant_id,site_id,channel,destination,email_destination) values(%s,%s,'email','qa@example.invalid','qa@example.invalid') returning id",t,site)
            read_period="select wl_my_period_delivery(%s)"
            pref="select wl_set_period_delivery(%s,%s,%s,%s,%s)"
            stage="select wl_stage_period_delivery(%s,%s)"
            stage_test="select wl_stage_period_delivery_internal(%s,%s,%s)"
            claim="select wl_period_delivery_claim(%s,%s)"
            mark="select wl_period_delivery_mark(%s,%s,%s)"
            verify="select wl_period_delivery_check(%s,%s)"
            assert auth(owner,read_period,site)["preferences"]==[]
            auth(other,read_period,site,denied="42501")
            auth(admin,pref,site,rid,"weekly",True,0,denied="42501")
            auth(owner,stage,site,"weekly",denied="42501")
            call("service_role",None,stage_test,site,"weekly",due,denied="42501")
            assert one(stage_test,site,"weekly",due)["enqueued"]==0
            assert auth(owner,pref,site,rid,"weekly",True,0)["preferences"][0]["enabled"]
            assert one(stage_test,site,"weekly",due)["enqueued"]==0
            c.execute("update period_report_preferences set approved_at=%s-interval '8 days' where site_id=%s",(due,site))
            assert one(stage_test,site,"weekly",due)["enqueued"]==1
            assert one(stage_test,site,"weekly",due)["enqueued"]==0
            batch=call("service_role",None,claim,site,10)
            assert len(batch)==1 and batch[0]["payload"]["days_requested"]==7 and batch[0]["payload"]["end_date"]==str(end)
            assert batch[0]["destination"]=="qa@example.invalid"
            assert call("service_role",None,verify,batch[0]["id"],batch[0]["claim_token"])
            assert call("service_role",None,claim,site,10)==[]
            assert not call("service_role",None,mark,batch[0]["id"],uuid.uuid4(),"wrong")
            assert call("service_role",None,mark,batch[0]["id"],batch[0]["claim_token"],"fixture-receipt")
            assert not call("service_role",None,mark,batch[0]["id"],batch[0]["claim_token"],"duplicate")
            assert auth(owner,read_period,site)["history"][0]["provider_accepted"]==1
            auth(owner,"select count(*) from period_report_outbox",denied="42501")
            # Monthly fixture uses leap-year February; no actual sends.
            month_due=one("select '2024-03-01T12:00:00Z'::timestamptz")
            auth(owner,pref,site,rid,"monthly",True,0)
            c.execute("update period_report_preferences set approved_at='2024-01-01T00:00:00Z' where site_id=%s and cadence='monthly'",(site,))
            assert one(stage_test,site,"monthly",month_due)["enqueued"]==1
            m=call("service_role",None,claim,site,10)[0]
            assert m["payload"]["days_requested"]==29 and m["payload"]["end_date"]=="2024-02-29"
            assert m["payload"]["days"][-1]["date"]=="2024-02-01"
            auth(owner,pref,site,rid,"monthly",False,1)
            assert not call("service_role",None,verify,m["id"],m["claim_token"])
            c.execute("update period_report_outbox set claimed_at=now()-interval '11 minutes' where id=%s",(m["id"],))
            assert call("service_role",None,claim,site,10)==[]
            assert any(x["cadence"]=="monthly" and x["unconfirmed"]==1 for x in auth(owner,read_period,site)["history"])
            c.execute("update period_report_outbox set status='pending',claim_token=null,provider_id=null,completed_at=null where id=%s",(batch[0]["id"],))
            auth(owner,pref,site,rid,"weekly",False,1)
            assert call("service_role",None,claim,site,10)==[]
            assert any(x["cadence"]=="weekly" and x["cancelled"]==1 for x in auth(owner,read_period,site)["history"])
            c.execute("rollback to savepoint period_delivery")
            c.execute("release savepoint period_delivery")
            print("PASS: period delivery opt-in, no retroactive send, frozen week/leap month, dedupe, scoped claims, receipt fencing, revocation and no ambiguous retry")
            # Availability is a separate scoped diagnostic, not a substitute for counts.
            c.execute("savepoint room_availability")
            c.execute("update sites set timezone='UTC' where id=%s",(site,))
            c.execute("""insert into site_business_context(site_id,tenant_id,open_time,close_time,overnight,working_days)
            values(%s,%s,'08:00','19:00',false,array[1,2,3,4,5,6,7])
            on conflict(site_id) do update set open_time='08:00',close_time='19:00',overnight=false,working_days=array[1,2,3,4,5,6,7]""",(site,t))
            d=one("select current_date-7")
            room="select wl_my_room_occupancy_v2(%s,%s)"
            data=auth(owner,room,site,d)
            av=data["availability"]
            assert av["expected_hours"]==11 and av["saved_hours"]==0 and av["qualified_room_hours"]==0
            assert data["rooms"]==[]
            auth(other,room,site,d,denied="42501")
            cid=one("insert into cameras(tenant_id,site_id,channel,name,purpose,is_configured) values(%s,%s,'71','Fixture office','custom',true) returning id",t,site)
            c.execute("insert into site_review_metrics(tenant_id,site_id,key,label,instruction,camera_ids) values(%s,%s,'people_entered','Entry movements','Only confirmed direction',%s)",(t,site,[cid]))
            av=auth(owner,room,site,d)["availability"]
            assert av["eligible_cameras"]>=1 and av["generic_role_cameras"]>=1 and any(m["key"]=="people_entered" for m in av["configured_metrics"])
            c.execute("rollback to savepoint room_availability")
            c.execute("release savepoint room_availability")
            print("PASS: exact scoped room availability, no saved counts, generic camera role and configured metric visibility")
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
