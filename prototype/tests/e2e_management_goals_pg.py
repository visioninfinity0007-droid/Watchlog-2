"""Management goal contract on a disposable database, no attendance inference."""
import json, os
import psycopg

def main():
    assert os.environ.get("WATCHLOG_CI_PLAIN_POSTGRES")=="1"
    assert os.environ["SUPABASE_DB_HOST"] in ("127.0.0.1","localhost")
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
        user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],dbname=os.environ["SUPABASE_DB_NAME"]) as conn, conn.cursor() as c:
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
            owner,other,viewer,admin=[one("insert into auth.users(email) values(%s) returning id",x+"@goal-fixture.test") for x in ("owner","other","viewer","admin")]
            tenant=auth(owner,"select wl_bootstrap_tenant(%s,%s)","Goals A","Site A")["tenant_id"]
            foreign=auth(other,"select wl_bootstrap_tenant(%s,%s)","Goals B","Site B")["tenant_id"]
            site=one("select id from sites where tenant_id=%s",tenant)
            outside=one("select id from sites where tenant_id=%s",foreign)
            c.execute("insert into memberships(user_id,tenant_id,role) values(%s,%s,'viewer'),(%s,%s,'admin')",(viewer,tenant,admin,tenant))
            read="select wl_my_management_goals(%s)"
            save="select wl_save_management_goal(%s,%s,%s,%s,%s,%s,%s,%s)"
            def rows(uid=owner):return {g["metric"]:g for g in auth(uid,read,site)["goals"]}
            def setgoal(metric="register_closed_days",revision=0,period=7,target=7,actor=owner,active=True,**kw):
                return auth(actor,save,site,metric,revision,period,target,"owner",active,"fixture approval",**kw)
            assert not rows()
            for role,uid in (("anon",None),("service_role",None),("authenticated",other),("authenticated",viewer)):
                call(role,uid,read,site,denied="42501")
            setgoal(actor=viewer,denied="42501")
            setgoal(actor=other,denied="42501")
            setgoal(metric="staff_productivity",denied="22023")
            setgoal(target=8,denied="22023")
            setgoal(period=3,target=2,denied="22023")
            setgoal(actor=admin)
            a=rows()["register_closed_days"]
            assert a["actual"] is None and a["status"]=="calendar_unconfirmed"
            assert a["revision"]==1
            setgoal(revision=0,denied="40001")
            setgoal(metric="register_reviewed_days",period=1,target=1)
            # Fixture a genuine schedule and a matured goal. No public API allows backdating.
            c.execute("update sites set timezone='UTC' where id=%s",(site,))
            c.execute("""insert into site_business_context(site_id,tenant_id,open_time,close_time,overnight,working_days)
            values(%s,%s,'00:00','23:59',false,array[1,2,3,4,5,6,7])
            on conflict(site_id) do update set open_time='00:00',close_time='23:59',overnight=false,working_days=array[1,2,3,4,5,6,7]""",(site,tenant))
            r=rows()
            assert all(g["status"]=="collecting" and g["actual"] is None for g in r.values())
            c.execute("update site_management_goals set starts_on=current_date-10 where site_id=%s",(site,))
            r=rows()
            assert r["register_closed_days"]["actual"]==0 and r["register_closed_days"]["status"]=="below_target"
            assert r["register_reviewed_days"]["actual"]==0
            goal=r["register_closed_days"]
            request="select wl_my_goal_ticket(%s,%s,%s,%s)"
            status="select wl_my_goal_ticket_status(%s)"
            def review(actor=owner,revision=goal["revision"],end=goal["period_end"],**kw):
                return auth(actor,request,site,goal["id"],revision,end,**kw)
            review(viewer,denied="42501")
            review(other,denied="42501")
            review(revision=99,denied="40001")
            review(end="2000-01-01",denied="40001")
            review(denied="55000") # no authorized supervisor configured
            supervisor=one("insert into auth.users(email) values('goal-supervisor@fixture.test') returning id")
            c.execute("insert into operations_ticket_staff(site_id,user_id,role) values(%s,%s,'supervisor')",(site,supervisor))
            c.execute("insert into operations_ticket_sla(site_id,severity,ack_minutes,resolution_minutes) values(%s,'attention',20,90)",(site,))
            created=review()
            ticket=int(created["ticket_id"])
            assert created["created"] and created["state"]=="created"
            assert not review(admin)["created"] and review()["ticket_id"]==str(ticket)
            assert one("select count(*) from management_goal_ticket_sources where ticket_id=%s",ticket)==1
            assert one("select source_kind from operations_tickets where id=%s",ticket)=="goal_exception"
            assert one("select severity from operations_tickets where id=%s",ticket)=="attention"
            assert one("select incident_id is null from operations_tickets where id=%s",ticket)
            assert one("select extract(epoch from ack_due_at-created_at)/60 from operations_tickets where id=%s",ticket)==20
            assert one("select count(*) from operations_ticket_alerts where ticket_id=%s and recipient=%s and kind='goal_exception_created'",ticket,supervisor)==1
            alerts=auth(supervisor,"select wl_my_ticket_alerts()")
            assert any(a["ticket_id"]==ticket for a in alerts)
            assert auth(other,status,outside)["tickets"]==[]
            auth(viewer,status,site,denied="42501")
            assert auth(owner,status,site)["tickets"][0]["ticket_id"]==str(ticket)
            auth(owner,"select count(*) from management_goal_ticket_sources",denied="42501")
            # Due dates are explicit, and existing SLA scanner routes overdue work once.
            c.execute("update operations_tickets set ack_due_at=now()-interval '1 minute',resolution_due_at=now()+interval '1 hour' where id=%s",(ticket,))
            assert one("select wl_ticket_scan_sla()")==1
            assert one("select wl_ticket_scan_sla()")==0
            assert one("select count(*) from operations_ticket_alerts where ticket_id=%s and kind='ack_overdue'",ticket)==1
            day=one("select (wl_my_business_dates_v2(%s,1,null)->'days'->0->>'date')::date",site)
            c.execute("insert into people_visit_day_closures(site_id,tenant_id,business_date,completeness) values(%s,%s,%s,'incomplete')",(site,tenant,day))
            r=rows()
            assert r["register_closed_days"]["actual"]==1 and r["register_reviewed_days"]["actual"]==0
            c.execute("update people_visit_day_closures set completeness='reviewed' where site_id=%s and business_date=%s",(site,day))
            r=rows()
            assert r["register_reviewed_days"]["actual"]==1 and r["register_reviewed_days"]["status"]=="met"
            # Historical definition fixtures use an approval time preceding the completed date.
            c.execute("update site_management_goal_history h set recorded_at=now()-interval '11 days',definition=to_jsonb(g) from site_management_goals g where h.goal_id=g.id and h.revision=g.revision and h.site_id=%s",(site,))
            payload={"schema":"daily_intelligence.v4","meta":{"site_id":str(site),"date":str(day),"partial_day":False},"business_measurements":{"schema":"business-measurements-v1","site_id":str(site),"date":str(day),"measurements":[]}}
            frozen=one("insert into report_snapshots(tenant_id,site_id,report_date,payload,payload_schema) values(%s,%s,%s,%s::jsonb,'daily_intelligence.v4') returning payload",tenant,site,day,json.dumps(payload))["management_goals"]
            assert frozen["status"]=="saved"
            goals={g["metric"]:g for g in frozen["goals"]}
            assert goals["register_closed_days"]["actual"]==1 and goals["register_closed_days"]["target"]==7 and goals["register_closed_days"]["status"]=="below_target"
            assert goals["register_reviewed_days"]["actual"]==1 and goals["register_reviewed_days"]["status"]=="met"
            assert all(g["period_end"]==str(day) and g["revision"]==1 for g in goals.values())
            assert all(set(g)=={"metric","revision","target","period_days","actual","status","observed_days","period_start","period_end"} for g in goals.values())
            auth(owner,"select wl_report_management_goals(%s,%s,%s)",tenant,site,day,denied="42501")
            assert auth(owner,"select wl_my_report_snapshot(%s,%s)",site,day)["payload"]["management_goals"]==frozen
            auth(other,"select wl_my_report_snapshot(%s,%s)",site,day,denied="42501")
            c.execute("update people_visit_day_closures set completeness='incomplete' where site_id=%s and business_date=%s",(site,day))
            assert one("update report_snapshots set payload=payload-'management_goals' where site_id=%s and report_date=%s returning payload",site,day)["management_goals"]==frozen
            c.execute("update people_visit_day_closures set completeness='reviewed' where site_id=%s and business_date=%s",(site,day))
            print("PASS: frozen goal reports preserve approved revision, exact date and closeout measurement; no private goal metadata; historical payload cannot silently change")
            met=r["register_reviewed_days"]
            auth(owner,request,site,met["id"],met["revision"],met["period_end"],denied="55000")
            setgoal(revision=1,active=False)
            assert rows()["register_closed_days"]["status"]=="paused" and rows()["register_closed_days"]["actual"] is None
            setgoal(revision=2,active=True)
            assert rows()["register_closed_days"]["status"]=="collecting"
            assert one("select count(*) from site_management_goal_history where site_id=%s",site)==4
            auth(owner,"select count(*) from site_management_goal_history",denied="42501")
            assert auth(other,read,outside)["goals"]==[]
            # Automatic routing defaults off, uses the same verification and ticket source,
            # and cannot act for a revoked approver or an obsolete goal revision.
            policy="select wl_set_goal_automation(%s,%s,%s,%s,%s,%s,%s)"
            get_policy="select wl_my_goal_automation(%s)"
            scan="select wl_scan_goal_automation(%s)"
            def run_scan():return call("service_role",None,scan,25)
            def getp():return next(p for p in auth(owner,get_policy,site)["policies"] if p["goal_id"]==met["id"])
            def opt(rev=0,enabled=True,grace=60,actor=owner,**kw):
                return auth(actor,policy,site,met["id"],met["revision"],rev,enabled,grace,"fixture approval",**kw)
            assert not getp()["enabled"] and getp()["revision"]==0
            assert run_scan()=={"checked":0,"created":0}
            auth(owner,scan,25,denied="42501")
            call("anon",None,scan,25,denied="42501")
            opt(actor=viewer,denied="42501")
            opt(actor=other,denied="42501")
            opt(grace=0,denied="22023")
            opt()
            assert getp()["current"] and getp()["revision"]==1
            opt(denied="40001")
            # Fixture a missed latest completed date, and an approval that preceded it.
            c.execute("update site_business_context set close_time='12:00' where site_id=%s",(site,))
            c.execute("delete from people_visit_day_closures where site_id=%s",(site,))
            assert rows()["register_reviewed_days"]["status"]=="below_target"
            assert run_scan()=={"checked":1,"created":0} # cannot create for pre-approval period
            c.execute("update management_goal_automation set authorized_at=now()-interval '3 days',last_checked_at=null,grace_minutes=1440 where goal_id=%s",(met["id"],))
            assert run_scan()["created"]==0 # latest completed period is within 24h
            # Force a clock-independent eligible date: use a 15-minute grace and a
            # schedule ending two hours before current UTC time (or previous date).
            c.execute("update site_business_context set open_time='00:00',close_time=((now() at time zone 'UTC')::time-interval '2 hours')::time where site_id=%s",(site,))
            c.execute("update management_goal_automation set last_checked_at=null,grace_minutes=15 where goal_id=%s",(met["id"],))
            c.execute("delete from operations_ticket_staff where site_id=%s",(site,))
            assert run_scan()["created"]==0 and getp()["last_outcome"]=="routing_unavailable"
            c.execute("insert into operations_ticket_staff(site_id,user_id,role) values(%s,%s,'supervisor')",(site,supervisor))
            c.execute("update management_goal_automation set last_checked_at=null where goal_id=%s",(met["id"],))
            assert run_scan()=={"checked":1,"created":1}
            auto_ticket=one("select ticket_id from management_goal_ticket_sources where goal_id=%s and automatic",met["id"])
            assert one("select requested_by from management_goal_ticket_sources where ticket_id=%s",auto_ticket)==owner
            assert one("select count(*) from operations_ticket_alerts where ticket_id=%s and recipient=%s and kind='goal_exception_created'",auto_ticket,supervisor)==1
            assert run_scan()=={"checked":0,"created":0}
            c.execute("update management_goal_automation set last_checked_at=null where goal_id=%s",(met["id"],))
            assert run_scan()=={"checked":1,"created":0}
            latest=rows()["register_reviewed_days"]
            assert auth(owner,request,site,met["id"],latest["revision"],latest["period_end"])["ticket_id"]==str(auto_ticket)
            assert one("select count(*) from management_goal_ticket_sources where goal_id=%s",met["id"])==1
            c.execute("update memberships set role='viewer' where user_id=%s and tenant_id=%s",(owner,tenant))
            c.execute("update management_goal_automation set last_checked_at=null where goal_id=%s",(met["id"],))
            assert run_scan()["created"]==0
            assert one("select last_outcome from management_goal_automation where goal_id=%s",met["id"])=="authorization_unavailable"
            c.execute("update memberships set role='owner' where user_id=%s and tenant_id=%s",(owner,tenant))
            setgoal(metric="register_reviewed_days",revision=met["revision"],period=1,target=1,active=False)
            c.execute("update management_goal_automation set last_checked_at=null where goal_id=%s",(met["id"],))
            assert run_scan()["created"]==0 and not getp()["current"]
            assert getp()["last_outcome"]=="reauthorization_required"
            assert one("select count(*) from management_goal_automation_history where goal_id=%s",met["id"])==1
            auth(owner,"select count(*) from management_goal_automation_history",denied="42501")
            print("PASS: automation default off, prospective approval, grace, bounded scans, unavailable routing, automatic audit, manual dedupe, membership revocation, stale revision")
            print("PASS: scoped goal definitions, optimistic revisions, immutable audit history, scheduled completed dates, no retroactive success, closeout vs reviewed records, unknown calendar, below-target, pause/resume, verified goal ticket, deduplication, scoped supervisor routing and SLA escalation")
        finally:conn.rollback()
if __name__=="__main__":main()
