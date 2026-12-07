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
            met=r["register_reviewed_days"]
            auth(owner,request,site,met["id"],met["revision"],met["period_end"],denied="55000")
            setgoal(revision=1,active=False)
            assert rows()["register_closed_days"]["status"]=="paused" and rows()["register_closed_days"]["actual"] is None
            setgoal(revision=2,active=True)
            assert rows()["register_closed_days"]["status"]=="collecting"
            assert one("select count(*) from site_management_goal_history where site_id=%s",site)==4
            auth(owner,"select count(*) from site_management_goal_history",denied="42501")
            assert auth(other,read,outside)["goals"]==[]
            print("PASS: scoped goal definitions, optimistic revisions, immutable audit history, scheduled completed dates, no retroactive success, closeout vs reviewed records, unknown calendar, below-target, pause/resume, verified goal ticket, deduplication, scoped supervisor routing and SLA escalation")
        finally:conn.rollback()
if __name__=="__main__":main()
