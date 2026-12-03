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
            # Non-incident sources, configurable SLA, event references, and explicitly published resolution.
            policy="select wl_ticket_sla_set(%s,%s,%s,%s,%s)"
            call(supervisor,policy,site,"critical",7,35,"configure SLA",denied=True)
            call(a,policy,site,"critical",7,35,"configure SLA")
            assert next(x for x in call(supervisor,"select wl_ticket_sla_get(%s)",site) if x["severity"]=="critical")["ack_minutes"]==7
            call(other,"select wl_ticket_sla_get(%s)",site,denied=True)
            manual="select wl_ticket_create_manual(%s,%s,%s,%s,%s,%s)"
            args=(site,"service_fault","fault-123","Recorder unavailable","critical","Verified field fault")
            call(customer,manual,*args,denied=True)
            call(supervisor,manual,other_site,*args[1:],denied=True)
            m=call(supervisor,manual,*args)
            assert m["source_kind"]=="service_fault" and m["source_incident_id"] is None
            assert call(supervisor,manual,*args)["id"]==m["id"]
            call(supervisor,manual,site,"service_fault","fault-123","Different fault","critical","test reason",denied=True)
            mid=m["id"]
            assert one("select extract(epoch from (ack_due_at-created_at))/60 from operations_tickets where id=%s",mid)==7
            event=one("insert into events(tenant_id,site_id,event_type,device_ts,agent_ts,dedupe_key) values(%s,%s,'motion',now(),now(),'ticket-evidence') returning id",tenant,site)
            foreign=one("insert into events(tenant_id,site_id,event_type,device_ts,agent_ts,dedupe_key) values(%s,%s,'motion',now(),now(),'foreign-ticket-evidence') returning id",second["tenant_id"],other_site)
            add="select wl_ticket_evidence_add(%s,%s,%s)"
            call(supervisor,add,mid,foreign,"outside site",denied=True)
            call(other,add,mid,event,"outside ticket",denied=True)
            assert call(supervisor,add,mid,event,"Recorder fault sample")
            assert not call(supervisor,add,mid,event,"duplicate sample")
            assert len(call(supervisor,"select wl_ticket_evidence_list(%s)",mid))==1
            call(other,"select wl_ticket_evidence_list(%s)",mid,denied=True)
            assert "evidence" not in next(x for x in call(customer,"select wl_my_ticket_status(%s)",site) if x["id"]==mid)
            c.execute("delete from events where id=%s",(event,))
            assert call(supervisor,"select wl_ticket_evidence_list(%s)",mid)[0]["available"] is False
            pub="select wl_ticket_publish_resolution(%s,%s,%s,%s)"
            call(supervisor,pub,mid,m["revision"],"Service restored","reviewed summary",denied=True)
            m=call(supervisor,trans,mid,m["revision"],"assign","assign fault",b)
            for action in ("acknowledge","start","submit"):
                m=call(b,trans,mid,m["revision"],action,"test action",None)
            m=call(supervisor,trans,mid,m["revision"],"verify","verify fault",None)
            m=call(supervisor,trans,mid,m["revision"],"close","close fault",None)
            call(b,pub,mid,m["revision"],"Service restored","reviewed summary",denied=True)
            call(supervisor,pub,mid,1,"Service restored","reviewed summary",denied=True)
            m=call(supervisor,pub,mid,m["revision"],"Service restored","reviewed summary")
            assert next(x for x in call(customer,"select wl_my_ticket_status(%s)",site) if x["id"]==mid)["resolution"]=="Service restored"
            m=call(supervisor,trans,mid,m["revision"],"reopen","fault returned",None)
            assert next(x for x in call(customer,"select wl_my_ticket_status(%s)",site) if x["id"]==mid)["resolution"] is None
            # Exact deep link remains available after 200 newer rows; never crosses site scope.
            c.execute("update operations_tickets set updated_at=now()-interval '2 days' where id=%s",(mid,))
            c.execute("""insert into operations_tickets(tenant_id,site_id,source_kind,source_key,title,severity,ack_due_at,resolution_due_at)
                select %s,%s,'service_fault','link-fixture-'||g,'Synthetic queue row','info',now()+interval '1 hour',now()+interval '2 hours'
                from generate_series(1,201) g""",(tenant,site))
            assert len(call(supervisor,"select wl_platform_tickets(%s,200)",site))==200
            assert all(x['id']!=mid for x in call(supervisor,"select wl_platform_tickets(%s,200)",site))
            lookup="select wl_ticket_link_detail(%s,%s)"
            detail=call(supervisor,lookup,site,mid)
            assert detail['id']==str(mid) and detail['site_id']==str(site) and detail['title']==m['title']
            assert 'assignee' not in detail and 'customer_resolution' not in detail and 'source_key' not in detail
            assert call(a,lookup,other_site,mid) is None
            assert call(supervisor,lookup,site,9223372036854775807) is None
            for actor,sid in ((customer,site),(other,site),(supervisor,other_site)):
                call(actor,lookup,sid,mid,denied=True)
            call(supervisor,lookup,site,0,denied=True)
            call(a,staff_set,site,supervisor,None,"revoke detail scope")
            call(supervisor,lookup,site,mid,denied=True)
            for role in ('anon','service_role'):
                assert not one("select has_function_privilege(%s,'public.wl_ticket_link_detail(uuid,bigint)','EXECUTE')",role)
            assert one("select has_function_privilege('authenticated','public.wl_ticket_link_detail(uuid,bigint)','EXECUTE')")
            print("PASS: exact out-of-queue ticket lookup, site binding, limited projection, missing ID, revocation and grants")
            print("PASS: manual ticket idempotency, site SLA, evidence lineage and retention, independent resolution publication and reopening")
            print("PASS: scoped operator/supervisor, revocation, cross-tenant denial, customer projection and retention")
            print("PASS: WL-24 creation, dedupe, candidate denial, role denial, version guard, assignment, acknowledgment, resolution rejection, independent verification, closure, reopening, scope and audit")
        conn.rollback()
if __name__=="__main__":
    main()
