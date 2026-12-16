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
            # Site quote is a proposal, not a payment, invoice, contract or feature grant.
            import uuid
            offer="select wl_platform_offer_site_quote(%s,%s,%s,%s,%s,%s,%s,%s)"
            accept="select wl_my_accept_site_quote(%s,%s)"
            withdraw="select wl_platform_withdraw_site_quote(%s,%s,%s,%s)"
            mine="select wl_my_site_quotes(%s)"
            platform="select wl_platform_site_quotes(%s,%s)"
            expiry=one("select now()+interval '7 days'")
            request=uuid.uuid4()
            features=[{"camera_id":str(a),"feature_key":"visitor_flow","rate_minor":25000},{"camera_id":str(b),"feature_key":"vehicle_flow","rate_minor":0}]
            def propose(actor=admin,ref=request,cameras=None,items=None,base=123000,until=expiry,**kw):
                return auth(actor,offer,tenant,site,ref,cameras if cameras is not None else [a,b],Jsonb(features if items is None else items),base,until,"fixture approved price",**kw)
            assert auth(owner,mine,site)["quotes"]==[]
            propose(actor=owner,denied="42501")
            propose(actor=support,denied="42501")
            propose(cameras=[a,foreign_cam],denied="42501")
            propose(cameras=[a,a],denied="22023")
            propose(items=[features[0],features[0]],denied="22023")
            propose(items=[{**features[0],"rate_minor":1.5}],denied="22023")
            propose(base=-1,denied="22023")
            propose(items=[{**features[0],"feature_key":"unapproved"}],denied="22023")
            propose(until=one("select now()-interval '1 day'"),denied="22023")
            tables=("subscriptions","payment_transactions","camera_feature_entitlements","camera_feature_entitlement_sites")
            baseline={t:one("select count(*) from "+t) for t in tables}
            q=propose()
            assert q["monthly_minor"]==271000 and q["currency"]=="PKR" and q["state"]=="offered"
            assert len(q["camera_labels"])==2 and "offered_by" not in q
            assert propose(cameras=[b,a],items=list(reversed(features)))["id"]==q["id"]
            propose(base=123001,denied="23505")
            auth(other,mine,site,denied="42501")
            call("anon",None,mine,site,denied="42501")
            call("service_role",None,mine,site,denied="42501")
            auth(owner,platform,tenant,site,denied="42501")
            auth(admin,platform,tenant,other_site,denied="42501")
            assert auth(support,platform,tenant,site)["quotes"][0]["id"]==q["id"]
            auth(other,accept,site,q["id"],denied="42501")
            auth(owner,accept,other_site,q["id"],denied="42501")
            customer_admin=one("insert into auth.users(email) values('quote-customer-admin@fixture.test') returning id")
            c.execute("insert into memberships(user_id,tenant_id,role) values(%s,%s,'admin')",(customer_admin,tenant))
            assert auth(customer_admin,mine,site)["quotes"][0]["id"]==q["id"]
            auth(customer_admin,accept,site,q["id"],denied="42501")
            accepted=auth(owner,accept,site,q["id"])
            assert accepted["state"]=="accepted" and accepted["monthly_minor"]==q["monthly_minor"]
            assert auth(owner,accept,site,q["id"])["resolved_at"]==accepted["resolved_at"]
            auth(admin,withdraw,tenant,site,q["id"],"fixture withdrawal",denied="55000")
            q2=propose(ref=uuid.uuid4(),items=[])
            auth(support,withdraw,tenant,site,q2["id"],"fixture withdrawal",denied="42501")
            assert auth(admin,withdraw,tenant,site,q2["id"],"fixture withdrawal")["state"]=="withdrawn"
            auth(owner,accept,site,q2["id"],denied="55000")
            q3=propose(ref=uuid.uuid4(),items=[])
            c.execute("update site_service_quotes set expires_at=now()-interval '1 second' where id=%s",(q3["id"],))
            assert any(x["id"]==q3["id"] and x["state"]=="expired" for x in auth(owner,mine,site)["quotes"])
            auth(owner,accept,site,q3["id"],denied="55000")
            assert baseline=={t:one("select count(*) from "+t) for t in tables}
            auth(owner,"select count(*) from site_service_quotes",denied="42501")
            print("PASS: approved scoped proposal, exact minor units, duplicate-safe publication, owner acknowledgment, withdrawal, expiry, role isolation, no billing or feature activation")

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
            # Fulfillment: synthetic signed agreement and exact manual settlement.
            c.execute("update sites set timezone='UTC' where id=%s",(site,))
            # Keep synthetic agreement dates and site-local activation date aligned at UTC midnight.
            c.execute("set local timezone to 'UTC'")
            c.execute("update cameras set is_configured=true,analytics_enabled=true where id=%s",(b,))
            start=one("select current_date")
            c.execute("update tenants set account_status='active' where id=%s",(tenant,))
            fulfill="select wl_platform_fulfill_site_quote(%s,%s,%s,%s,%s,%s,%s,%s,%s)"
            cancel="select wl_platform_cancel_site_fulfillment(%s,%s,%s,%s)"
            approved=propose(ref=uuid.uuid4(),cameras=[b],items=[{"camera_id":str(b),"feature_key":"vehicle_flow","rate_minor":0}])
            approved=auth(owner,accept,site,approved["id"])
            contract=one("insert into commercial_contracts(tenant_id,contract_number,title,status,starts_on,ends_on,value_minor,currency,signed_at) values(%s,'WL-FIXTURE-0297','Fixture agreement','signed',current_date,current_date+60,%s,'PKR',now()) returning id",tenant,approved["monthly_minor"])
            invoice=one("insert into commercial_invoices(tenant_id,invoice_number,status,due_date,currency,subtotal_minor,total_minor,paid_at) values(%s,'WL-FIXTURE-0297','paid',current_date,'PKR',%s,%s,now()) returning id",tenant,approved["monthly_minor"],approved["monthly_minor"])
            payment=one("insert into commercial_manual_payments(tenant_id,invoice_id,amount_minor,currency,method,reference) values(%s,%s,%s,'PKR','Fixture bank','fixture-unique-0297') returning id",tenant,invoice,approved["monthly_minor"])
            def fulfill_one(actor=admin,quote=approved["id"],cid=contract,iid=invoice,pid=payment,**kw):
                return auth(actor,fulfill,tenant,site,quote,cid,iid,pid,start,"verified fixture scope","fixture approval",**kw)
            fulfill_one(actor=owner,denied="42501")
            fulfill_one(actor=support,denied="42501")
            fulfill_one(pid=999999,denied="55000")
            fulfill_one(quote=q2["id"],denied="55000")
            c.execute("update commercial_invoices set status='sent' where id=%s",(invoice,))
            fulfill_one(denied="55000")
            c.execute("update commercial_invoices set status='paid' where id=%s",(invoice,))
            c.execute("update commercial_contracts set status='draft' where id=%s",(contract,))
            fulfill_one(denied="55000")
            c.execute("update commercial_contracts set status='signed' where id=%s",(contract,))
            duplicate=one("insert into commercial_manual_payments(tenant_id,invoice_id,amount_minor,currency,method,reference) values(%s,%s,1,'PKR','Fixture bank','fixture-unique-0297') returning id",tenant,invoice)
            fulfill_one(denied="55000")
            c.execute("delete from commercial_manual_payments where id=%s",(duplicate,))
            receipt=fulfill_one()
            assert receipt["state"]=="authorized"
            assert fulfill_one()==receipt
            assert one("select count(*) from site_quote_fulfillments where quote_id=%s",approved["id"])==1
            assert one("select count(*) from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow' and enabled",b)==1
            assert one("select authorization_ref from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)=="quote:"+approved["id"]
            assert next(x for x in auth(owner,mine,site)["quotes"] if x["id"]==approved["id"])["fulfillment"]==receipt
            grant(b,key="vehicle_flow",denied="55000")
            auth(owner,cancel,tenant,site,approved["id"],"fixture cancellation",denied="42501")
            c.execute("savepoint duplicate_after")
            try:
                c.execute("insert into commercial_manual_payments(tenant_id,invoice_id,amount_minor,currency,method,reference) values(%s,%s,1,'PKR','Fixture bank','another-reference')",(tenant,invoice))
                raise AssertionError("duplicate settlement accepted")
            except psycopg.Error as exc:
                assert exc.sqlstate=="23505"
                c.execute("rollback to savepoint duplicate_after")
            c.execute("release savepoint duplicate_after")
            # Renewal tests use a savepoint so first-period reversal coverage below is unchanged.
            c.execute("savepoint renewal_fixture")
            renewal=propose(ref=uuid.uuid4(),cameras=[b],items=[{"camera_id":str(b),"feature_key":"vehicle_flow","rate_minor":0}])
            renewal=auth(owner,accept,site,renewal["id"])
            ri=one("insert into commercial_invoices(tenant_id,invoice_number,status,due_date,currency,subtotal_minor,total_minor,paid_at) values(%s,'WL-FIXTURE-0304','paid',current_date,'PKR',%s,%s,now()) returning id",tenant,renewal["monthly_minor"],renewal["monthly_minor"])
            rp=one("insert into commercial_manual_payments(tenant_id,invoice_id,amount_minor,currency,method,reference) values(%s,%s,%s,'PKR','Fixture bank','fixture-unique-0304') returning id",tenant,ri,renewal["monthly_minor"])
            renew="select wl_platform_renew_site_quote(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)"
            def renew_one(actor=admin,quote=renewal["id"],prev=approved["id"],iid=ri,pid=rp,**kw):
                return auth(actor,renew,tenant,site,quote,prev,contract,iid,pid,start,"verified renewal scope","fixture renewal approval",**kw)
            renew_one(actor=owner,denied="42501")
            renew_one(actor=support,denied="42501")
            renew_one(denied="55000") # active predecessor cannot be preempted
            # Separate contiguous renewal keeps the current row untouched. Simulate an imminent
            # expiry in a rollback-only fixture, without changing the actual test clock.
            c.execute("savepoint advance_fixture")
            tomorrow=one("select current_date+1")
            c.execute("update site_quote_fulfillments set ends_at=(current_date+1)::timestamptz where quote_id=%s",(approved["id"],))
            c.execute("alter table camera_feature_entitlements disable trigger wl_fulfilled_quote_grant_guard")
            c.execute("update camera_feature_entitlements set ends_at=(current_date+1)::timestamptz where camera_id=%s and feature_key='vehicle_flow'",(b,))
            c.execute("alter table camera_feature_entitlements enable trigger wl_fulfilled_quote_grant_guard")
            def advance(**kw):
                return auth(admin,renew,tenant,site,renewal["id"],approved["id"],contract,ri,rp,tomorrow,"verified renewal scope","fixture renewal approval",**kw)
            scheduled=advance()
            assert scheduled["state"]=="scheduled" and scheduled["renewal_of"]==approved["id"]
            assert advance()==scheduled
            assert one("select authorization_ref from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)=="quote:"+approved["id"]
            assert one("select count(*) from wl_camera_feature_periods where camera_id=%s and feature_key='vehicle_flow'",b)==2
            assert one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',now())",site,b)
            assert one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',(current_date+1)::timestamptz)",site,b)
            assert not one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',(current_date+40)::timestamptz)",site,b)
            grant(b,key="vehicle_flow",denied="55000")
            auth(owner,"select count(*) from wl_camera_feature_periods",denied="42501")
            # Reversal of the predecessor must not revoke independently paid successor.
            c.execute("savepoint old_reversal")
            c.execute("update commercial_invoices set status='sent' where id=%s",(invoice,))
            assert not one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',now())",site,b)
            assert one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',(current_date+1)::timestamptz)",site,b)
            assert advance()["state"]=="scheduled"
            c.execute("rollback to savepoint old_reversal")
            c.execute("release savepoint old_reversal")
            # Reversal of the independently paid future term does not revoke today's grant.
            c.execute("update commercial_invoices set status='sent' where id=%s",(ri,))
            assert one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',now())",site,b)
            assert not one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',(current_date+1)::timestamptz)",site,b)
            assert advance()["state"]=="cancelled"
            c.execute("rollback to savepoint advance_fixture")
            c.execute("release savepoint advance_fixture")
            print("PASS: separately paid advance renewal, exact boundary, current grant preservation, private periods and independent future invoice reversal")
            # Simulate elapsed time solely in this disposable rollback fixture.
            c.execute("update site_quote_fulfillments set starts_at=now()-interval '32 days',ends_at=now()-interval '1 day' where quote_id=%s",(approved["id"],))
            c.execute("alter table camera_feature_entitlements disable trigger wl_fulfilled_quote_grant_guard")
            c.execute("update camera_feature_entitlements e set starts_at=f.starts_at,ends_at=f.ends_at from site_quote_fulfillments f where f.quote_id=%s and e.camera_id=%s and e.feature_key='vehicle_flow'",(approved["id"],b))
            c.execute("alter table camera_feature_entitlements enable trigger wl_fulfilled_quote_grant_guard")
            renew_one(prev=uuid.uuid4(),denied="55000")
            mismatch=propose(ref=uuid.uuid4(),cameras=[b],items=[{"camera_id":str(b),"feature_key":"visitor_flow","rate_minor":0}])
            mismatch=auth(owner,accept,site,mismatch["id"])
            renew_one(quote=mismatch["id"],denied="55000")
            # Explicit changed-scope reconciliation: newly purchased visitor flow replaces
            # the expired vehicle flow in the new term only. No unrelated override.
            c.execute("savepoint changed_scope_fixture")
            change="select wl_platform_reconcile_changed_quote(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)"
            def change_one(actor=admin,quote=mismatch["id"],prev=approved["id"],**kw):
                return auth(actor,change,tenant,site,quote,prev,contract,ri,rp,start,"verified changed scope","fixture scope approval",**kw)
            change_one(actor=owner,denied="42501")
            change_one(actor=support,denied="42501")
            change_one(quote=renewal["id"],denied="55000")
            c.execute("savepoint existing_new_grant")
            grant(b,key="visitor_flow")
            change_one(denied="55000")
            c.execute("rollback to savepoint existing_new_grant")
            c.execute("release savepoint existing_new_grant")
            changed=change_one()
            assert changed["scope_changed"] is True and changed["renewal_of"]==approved["id"] and changed["separate_period"] is False
            assert change_one()==changed
            assert not one("select wl_camera_feature_allowed(%s,%s,'vehicle_flow',now())",site,b)
            assert one("select wl_camera_feature_allowed(%s,%s,'visitor_flow',now())",site,b)
            assert one("select authorization_ref from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)=="quote:"+approved["id"]
            assert one("select authorization_ref from camera_feature_entitlements where camera_id=%s and feature_key='visitor_flow'",b)=="quote:"+mismatch["id"]
            renew_one(quote=mismatch["id"],denied="23505")
            c.execute("update commercial_invoices set status='sent' where id=%s",(invoice,))
            assert one("select wl_camera_feature_allowed(%s,%s,'visitor_flow',now())",site,b)
            c.execute("update commercial_invoices set status='sent' where id=%s",(ri,))
            assert not one("select wl_camera_feature_allowed(%s,%s,'visitor_flow',now())",site,b)
            assert change_one()["state"]=="cancelled"
            assert one("select enabled from camera_feature_entitlements where camera_id=%s and feature_key='boundary_monitoring'",a)
            c.execute("rollback to savepoint changed_scope_fixture")
            c.execute("release savepoint changed_scope_fixture")
            print("PASS: explicit expired scope change, new independent settlement, removed grant remains expired, protected existing grants and cancellation isolation")

            c.execute("savepoint changed_grant")
            grant(b,key="vehicle_flow")
            renew_one(denied="55000")
            c.execute("rollback to savepoint changed_grant")
            c.execute("release savepoint changed_grant")
            fulfill_one(quote=renewal["id"],iid=ri,pid=rp,denied="55000")
            renew_one(iid=invoice,pid=payment,denied="23505") # exact settlement already allocated
            renew_one(pid=999999,denied="55000")
            c.execute("update commercial_invoices set status='sent' where id=%s",(ri,))
            renew_one(denied="55000")
            c.execute("update commercial_invoices set status='paid' where id=%s",(ri,))
            renewed=renew_one()
            assert renewed["state"]=="authorized" and renewed["renewal_of"]==approved["id"]
            assert renew_one()==renewed
            assert one("select authorization_ref from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)=="quote:"+renewal["id"]
            assert one("select count(*) from site_quote_fulfillments where renewal_of=%s",approved["id"])==1
            another=propose(ref=uuid.uuid4(),cameras=[b],items=[{"camera_id":str(b),"feature_key":"vehicle_flow","rate_minor":0}])
            another=auth(owner,accept,site,another["id"])
            renew_one(quote=another["id"],denied="23505")

            c.execute("update commercial_invoices set status='sent' where id=%s",(invoice,))
            assert one("select enabled from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)
            c.execute("update commercial_invoices set status='sent' where id=%s",(ri,))
            assert not one("select enabled from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)
            assert renew_one()["state"]=="cancelled"
            assert one("select enabled from camera_feature_entitlements where camera_id=%s and feature_key='boundary_monitoring'",a)
            c.execute("rollback to savepoint renewal_fixture")
            c.execute("release savepoint renewal_fixture")
            print("PASS: expired paid renewal, exact new settlement, protected active grants, immutable lineage, idempotent retry and old/new evidence reversal isolation")
            # Evidence reversal automatically disables only the linked feature.
            c.execute("update commercial_contracts set status='terminated' where id=%s",(contract,))
            assert not one("select enabled from camera_feature_entitlements where camera_id=%s and feature_key='vehicle_flow'",b)
            assert one("select enabled from camera_feature_entitlements where camera_id=%s and feature_key='boundary_monitoring'",a)
            assert fulfill_one()["state"]=="cancelled"
            assert auth(admin,cancel,tenant,site,approved["id"],"fixture cancellation")["state"]=="cancelled"
            auth(owner,"select count(*) from site_quote_fulfillments",denied="42501")
            print("PASS: exact settlement fulfillment, no duplicate allocation, protected grants, signed/paid gates, cancellation and unrelated feature preservation")
            # Revisioned rates: no customer-supplied price, no stale revision, and historical retry.
            save_card="select wl_platform_save_rate_card(%s,%s,%s,%s,%s,%s,%s)"
            list_cards="select wl_platform_rate_cards()"
            card_quote="select wl_platform_offer_rate_card_quote(%s,%s,%s,%s,%s,%s,%s,%s,%s)"
            def save_rate(actor=admin,cid=None,rev=0,active=True,base=100000,rates=None,**kw):
                return auth(actor,save_card,cid,rev,"Synthetic approved package",active,base,Jsonb({"visitor_flow":12500,"vehicle_flow":0} if rates is None else rates),"fixture rate approval",**kw)
            assert auth(admin,list_cards)["cards"]==[]
            auth(owner,list_cards,denied="42501")
            save_rate(actor=support,denied="42501")
            save_rate(rates={"visitor_flow":1.2},denied="22023")
            save_rate(rates={"invalid":1},denied="22023")
            card=save_rate()
            assert card["revision"]==1
            assert auth(support,list_cards)["cards"][0]["id"]==card["id"]
            ref=uuid.uuid4()
            selected=[{"camera_id":str(a),"feature_key":"visitor_flow"}]
            def card_offer(actor=admin,request=ref,rev=1,items=None,cameras=None,**kw):
                return auth(actor,card_quote,tenant,site,request,card["id"],rev,[a,b] if cameras is None else cameras,Jsonb(selected if items is None else items),expiry,"fixture quote approval",**kw)
            card_offer(actor=owner,denied="42501")
            card_offer(items=[{**selected[0],"rate_minor":0}],denied="22023")
            card_offer(items=[{"camera_id":str(a),"feature_key":"occupancy"}],denied="22023")
            card_offer(cameras=[a,foreign_cam],denied="42501")
            card_offer(request=request,denied="23505")
            cq=card_offer()
            assert cq["monthly_minor"]==212500 and cq["rate_card_revision"]==1
            assert cq["features"][0]["rate_minor"]==12500
            assert card_offer()["id"]==cq["id"]
            assert next(x for x in auth(owner,mine,site)["quotes"] if x["id"]==cq["id"])["rate_card_revision"]==1
            updated=save_rate(cid=card["id"],rev=1,base=200000)
            assert updated["revision"]==2
            save_rate(cid=card["id"],rev=1,denied="40001")
            card_offer(request=uuid.uuid4(),denied="40001")
            assert card_offer()["monthly_minor"]==212500
            newer=card_offer(request=uuid.uuid4(),rev=2)
            assert newer["monthly_minor"]==412500
            save_rate(cid=card["id"],rev=2,active=False)
            card_offer(request=uuid.uuid4(),rev=3,denied="40001")
            assert one("select count(*) from commercial_rate_card_history where card_id=%s",card["id"])==3
            auth(owner,"select count(*) from commercial_rate_card_history",denied="42501")
            print("PASS: central approved rates, exact server calculation, revision fencing, immutable quote lineage, historical retry, retirement and access controls")
            public="select wl_public_pricing()"
            pub_state="select wl_platform_public_pricing()"
            pub="select wl_platform_publish_pricing(%s,%s,%s,%s,%s,%s)"
            assert call("anon",None,public)=={"available":False}
            assert auth(support,pub_state)["publication"] is None
            auth(owner,pub_state,denied="42501")
            auth(support,pub,card["id"],3,"Public rate",None,None,"fixture publish",denied="42501")
            auth(admin,pub,card["id"],3,"Public rate",None,None,"fixture publish",denied="40001")
            active=save_rate(cid=card["id"],rev=3,active=True)
            assert active["revision"]==4
            published=auth(admin,pub,card["id"],4,"Public rate",None,None,"fixture public approval")
            assert published["pricing"]["available"]
            public_data=call("anon",None,public)
            assert public_data["label"]=="Public rate" and public_data["revision"]==4 and public_data["base_rate_minor"]==100000
            assert set(public_data)=={"available","label","revision","currency","base_rate_minor","feature_rates","published_at"}
            auth(admin,pub,None,None,None,None,None,"fixture withdrawal",denied="40001")
            save_rate(cid=card["id"],rev=4,active=True,base=300000)
            assert call("anon",None,public)=={"available":False}
            auth(admin,pub,card["id"],5,"Updated rate",card["id"],4,"fixture publish update")
            assert call("anon",None,public)["base_rate_minor"]==300000
            auth(admin,pub,None,None,None,card["id"],5,"fixture withdrawal")
            assert call("anon",None,public)=={"available":False}
            call("anon",None,"select count(*) from commercial_public_rate_card",denied="42501")
            print("PASS: private by default, explicit public revision, no private metadata, revision invalidation, stale publication rejection and withdrawal")


            print("PASS: commercial roles, scope, enrollment reconciliation, direct/RPC activation, customer view, dated cache token, expiry, revocation, independent features, ingestion and deduplication")
        finally:
            conn.rollback()

if __name__=="__main__":
    main()
