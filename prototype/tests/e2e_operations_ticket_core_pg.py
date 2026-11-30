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
            print("PASS: WL-24 creation, dedupe, candidate denial, role denial, version guard, assignment, acknowledgment, resolution rejection, independent verification, closure, reopening, scope and audit")
        conn.rollback()
if __name__=="__main__":
    main()
