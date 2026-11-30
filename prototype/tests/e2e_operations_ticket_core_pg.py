"""WL-24 isolated PostgreSQL ticket lifecycle and access contract."""
import os
import json
import psycopg

def main():
    with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
                          user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],
                          dbname=os.environ["SUPABASE_DB_NAME"]) as conn:
        with conn.cursor() as c:
            def one(q,*args):
                return c.execute(q,args or None).fetchone()[0]
            def call(uid,q,*args,denied=False):
                c.execute("savepoint actor")
                c.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":str(uid),"role":"authenticated"}),))
                c.execute("set local role authenticated")
                try:
                    result=one(q,*args)
                except psycopg.Error:
                    c.execute("rollback to savepoint actor")
                    c.execute("release savepoint actor")
                    if not denied: raise
                    return None
                c.execute("reset role")
                c.execute("release savepoint actor")
                assert not denied, "unauthorized or illegal operation succeeded"
                return result
            a,b,customer=[one("insert into auth.users(email) values(%s) returning id",x+"@ticket.test") for x in ("a","b","customer")]
            c.execute("insert into platform_admins(user_id,role) values(%s,'platform_owner'),(%s,'platform_admin')",(a,b))
            t=call(customer,"select wl_bootstrap_tenant(%s,%s)","Ticket test","Ticket site")
            tenant=t["tenant_id"]
            site=one("select id from sites where tenant_id=%s limit 1",tenant)
            incident=one("insert into operations_incidents(tenant_id,site_id,incident_type,status,occurred_at,dedupe_key) values(%s,%s,'test','open',now(),'wl24-test') returning id",tenant,site)
            candidate=one("insert into operations_incidents(tenant_id,site_id,incident_type,status,occurred_at,dedupe_key) values(%s,%s,'test','candidate',now(),'wl24-candidate') returning id",tenant,site)
            create="select wl_platform_ticket_create(%s,%s,10,60)"
            call(customer,create,incident,"valid reason",denied=True)
            call(a,create,candidate,"valid reason",denied=True)
            ticket=call(a,create,incident,"valid reason")
            assert call(a,create,incident,"valid reason")["id"]==ticket["id"]
            key=ticket["id"]
            trans="select wl_platform_ticket_transition(%s,%s,%s,%s,%s)"
            def move(actor,action,assignee=None,denied=False,rev=None):
                nonlocal ticket
                result=call(actor,trans,key,ticket["revision"] if rev is None else rev,action,"test reason",assignee,denied=denied)
                if result: ticket=result
            move(a,"assign",customer,denied=True)
            move(a,"assign",b)
            move(a,"acknowledge",denied=True)
            move(b,"acknowledge",rev=1,denied=True)
            move(b,"acknowledge")
            move(b,"start")
            move(b,"close",denied=True)
            move(b,"submit")
            move(b,"verify",denied=True)
            move(a,"reject")
            move(b,"submit")
            move(a,"verify")
            move(a,"close")
            assert ticket["state"]=="closed"
            move(a,"reopen")
            assert ticket["state"]=="reopened" and ticket["assignee"] is None
            assert len(call(a,"select wl_platform_tickets(%s)",site))==1
            call(customer,"select wl_platform_tickets(%s)",site,denied=True)
            call(customer,"select count(*) from operations_ticket_history",denied=True)
            assert one("select count(*) from operations_ticket_history where ticket_id=%s",key)==ticket["revision"]
            assert one("select status from operations_incidents where id=%s",incident)=="open"
            # Site-scoped roles are independent of platform administration.
            staff,supervisor,other=[one("insert into auth.users(email) values(%s) returning id",x+"@ticket.test") for x in ("staff","supervisor","other")]
            second=call(other,"select wl_bootstrap_tenant(%s,%s)","Other tenant","Other site")
            other_site=one("select id from sites where tenant_id=%s limit 1",second["tenant_id"])
            staff_set="select wl_platform_ticket_staff_set(%s,%s,%s,%s)"
            call(customer,staff_set,site,staff,"operator","test reason",denied=True)
            call(a,staff_set,site,staff,"operator","test reason")
            call(a,staff_set,site,supervisor,"supervisor","test reason")
            assert len(call(staff,"select wl_ticket_workspace()")["sites"])==1
            call(staff,"select wl_ticket_workspace(%s)",other_site,denied=True)
            call(staff,create,candidate,"valid reason",denied=True)
            move(supervisor,"assign",staff)
            move(supervisor,"assign",staff,denied=True)
            alerts=call(staff,"select wl_my_ticket_alerts()")
            assert len(alerts)==1 and alerts[0]["kind"]=="assigned"
            alert_id=alerts[0]["id"]
            assert not call(other,"select wl_my_ticket_alert_read(%s)",alert_id)
            assert call(staff,"select wl_my_ticket_alert_read(%s)",alert_id)
            assert call(staff,"select wl_my_ticket_alerts()")[0]["read_at"] is not None
            c.execute("update operations_tickets set ack_due_at=now()-interval '2 minutes',resolution_due_at=now()-interval '1 minute' where id=%s",(key,))
            call(staff,"select wl_ticket_scan_sla()",denied=True)
            assert one("select wl_ticket_scan_sla()")==2
            assert one("select wl_ticket_scan_sla()")==0
            replacement=one("insert into auth.users(email) values('replacement@ticket.test') returning id")
            call(a,staff_set,site,replacement,"supervisor","test escalation reroute")
            assert one("select wl_ticket_scan_sla()")==2
            assert one("select wl_ticket_scan_sla()")==0
            assert {"ack_overdue","resolution_overdue"} <= {x["kind"] for x in call(replacement,"select wl_my_ticket_alerts()")}

            assert {"ack_overdue","resolution_overdue"} <= {x["kind"] for x in call(supervisor,"select wl_my_ticket_alerts()")}
            assert not call(other,"select wl_my_ticket_alerts()")

            move(staff,"assign",supervisor,denied=True)
            move(staff,"acknowledge")
            assert not call(staff,"select wl_my_ticket_alerts()")
            assert "ack_overdue" not in {x["kind"] for x in call(supervisor,"select wl_my_ticket_alerts()")}

            move(staff,"start")
            move(staff,"submit")
            assert "resolution_submitted" in {x["kind"] for x in call(supervisor,"select wl_my_ticket_alerts()")}

            move(staff,"verify",denied=True)
            move(supervisor,"verify")
            move(supervisor,"close")
            assert ticket["state"]=="closed"
            assert len(call(staff,"select wl_ticket_history(%s)",key))==ticket["revision"]
            call(other,"select wl_ticket_history(%s)",key,denied=True)
            public=call(customer,"select wl_my_ticket_status(%s)",site)
            assert public[0]["state"]=="closed" and "assignee" not in public[0] and "reason" not in public[0]
            call(other,"select wl_my_ticket_status(%s)",site,denied=True)
            call(a,staff_set,site,staff,None,"revoke test")
            call(staff,"select wl_ticket_workspace(%s)",site,denied=True)
            assert not call(staff,"select wl_my_ticket_alerts()")
            assert not call(staff,"select wl_my_ticket_alert_read(%s)",alert_id)
            print("PASS: scoped assignment alerts, recipient read authorization, bounded SLA escalation, deduplication, stale alert suppression and revocation")

            c.execute("delete from operations_incidents where id=%s",(incident,))
            assert one("select incident_id is null from operations_tickets where id=%s",key)
            assert one("select count(*) from operations_ticket_history where ticket_id=%s",key)==ticket["revision"]
            c.execute("delete from auth.users where id=%s",(staff,))
            assert one("select count(*) from operations_ticket_history where ticket_id=%s",key)==ticket["revision"]
            print("PASS: scoped operator/supervisor, revocation, cross-tenant denial, customer projection and retention")
            print("PASS: WL-24 creation, dedupe, candidate denial, role denial, version guard, assignment, acknowledgment, resolution rejection, independent verification, closure, reopening, scope and audit")
        conn.rollback()
if __name__=="__main__":
    main()
