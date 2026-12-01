"""Disposable PG notification delivery checks; no external provider used."""
import os,json
import psycopg
from datetime import timedelta

def main():
 with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
    user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],
    dbname=os.environ["SUPABASE_DB_NAME"]) as conn,conn.cursor() as c:
  def one(q,*a):return c.execute(q,a or None).fetchone()[0]
  def as_role(uid,role,q,*args,denied=False):
   c.execute("savepoint actor")
   c.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":str(uid),"role":role}) if uid else json.dumps({"role":role}),))
   assert role in ("authenticated","service_role","anon")
   c.execute("set local role "+role)
   try:r=one(q,*args)
   except psycopg.Error:
    c.execute("rollback to savepoint actor");c.execute("release savepoint actor")
    if not denied:raise
    return None
   c.execute("reset role");c.execute("release savepoint actor")
   assert not denied,"unexpected allowed access"
   return r
  def auth(uid,q,*args,**kw):return as_role(uid,"authenticated",q,*args,**kw)
  def svc(q,*args,**kw):return as_role(None,"service_role",q,*args,**kw)
  try:
   owner,admin,op,other=[one("insert into auth.users(email) values(%s) returning id",n+"@delivery.test") for n in ("owner","admin","operator","other")]
   c.execute("insert into platform_admins(user_id,role) values(%s,'platform_owner')",(admin,))
   tid=auth(owner,"select wl_bootstrap_tenant(%s,%s)","Delivery A","Site A")["tenant_id"]
   site=one("select id from sites where tenant_id=%s",tid)
   staff="select wl_platform_ticket_staff_set(%s,%s,%s,%s)"
   auth(admin,staff,site,op,"operator","fixture approval")
   auth(admin,staff,site,other,"supervisor","fixture approval")
   prefs="select wl_my_ticket_delivery_preferences(%s,%s,%s,%s,%s,%s)"
   register="select wl_ticket_delivery_register(%s,%s,%s)"
   claim="select wl_ticket_delivery_claim(%s,%s)"
   prepare="select wl_ticket_delivery_prepare(%s,%s)"
   finish="select wl_ticket_delivery_finish(%s,%s,%s)"
   status="select wl_my_ticket_delivery_status()"
   auth(owner,prefs,True,"info",None,None,"UTC",False,denied=True)
   assert auth(op,status)["preferences"]["enabled"] is False
   auth(op,register,op,"fixture","device-a",denied=True)
   device=svc(register,op,"fixture","device-a")
   assert svc(register,op,"fixture","device-a")==device
   svc(register,other,"fixture","device-a",denied=True)
   assert "device_ref" not in auth(op,status)["devices"][0]
   auth(op,prefs,True,"info",None,None,"UTC",False)
   def ticket(key,sev="attention"):
    t=auth(admin,"select wl_ticket_create_manual(%s,%s,%s,%s,%s,%s)",site,"service_fault",key,"Verified service fixture",sev,"fixture approval")
    return auth(admin,"select wl_platform_ticket_transition(%s,%s,%s,%s,%s)",t["id"],t["revision"],"assign","fixture assignment",op)
   def take():
    rows=svc(claim,"fixture",20);assert len(rows)==1,rows;return rows[0]
   def prep(j):return svc(prepare,j["job_id"],j["lease_token"])
   def done(j,outcome):return svc(finish,j["job_id"],j["lease_token"],outcome)
   a=ticket("one");j=take()
   assert svc(claim,"fixture",20)==[]
   auth(op,prepare,j["job_id"],j["lease_token"],denied=True)
   assert done(j,"provider_accepted") is False
   body=prep(j);assert body["device_ref"]=="device-a" and body["path"].endswith("&ticket="+str(a["id"]))
   assert body["body"]=="Open WatchLog to review your notifications."
   assert prep(j) is None
   assert done(j,"retry") is True and svc(claim,"fixture",20)==[]
   c.execute("update ticket_delivery_jobs set available_at=now()-interval '1 second' where id=%s",(j["job_id"],))
   k=take();assert k["job_id"]==j["job_id"] and k["lease_token"]!=j["lease_token"]
   assert prep(k)["idempotency_key"]==body["idempotency_key"]
   assert done(k,"provider_accepted") is True
   assert done(k,"provider_accepted") is False
   assert auth(op,status)["history"][0]["state"]=="provider_accepted"
   assert auth(other,status)["history"]==[]
   # Later critical alert should not storm the same device in the cooldown.
   b=ticket("two","critical")
   assert svc(claim,"fixture",20)==[]
   c.execute("update ticket_delivery_jobs set updated_at=now()-interval '61 seconds' where id=%s",(j["job_id"],))
   m=take()
   # Acknowledgment makes the pending assignment stale before dispatch.
   auth(op,"select wl_platform_ticket_transition(%s,%s,%s,%s,%s)",b["id"],b["revision"],"acknowledge","fixture acknowledgment",None)
   assert prep(m) is None
   assert one("select state from ticket_delivery_jobs where id=%s",m["job_id"])=="suppressed"
   # Quiet hours, including overnight: use a deterministic all-but-one-minute window.
   now=one("select now() at time zone 'UTC'")
   qs=(now-timedelta(hours=1)).time();qe=(now+timedelta(hours=1)).time()
   auth(op,prefs,True,"info",qs,qe,"UTC",False)
   ticket("quiet")
   assert svc(claim,"fixture",20)==[]
   auth(op,prefs,True,"info",qs,qe,"UTC",True)
   ticket("urgent","critical")
   urgent=take();assert prep(urgent)
   assert done(urgent,"invalid_device") is True
   assert auth(op,status)["devices"][0]["enabled"] is False
   svc(register,op,"fixture","device-a",denied=True)
   newdev=svc(register,op,"fixture","device-b")
   auth(op,prefs,True,"info",None,None,"UTC",False)
   ticket("expired")
   e=take();assert prep(e)
   c.execute("update ticket_delivery_jobs set lease_until=now()-interval '1 second' where id=%s",(e["job_id"],))
   svc(claim,"fixture",20)
   assert one("select state from ticket_delivery_jobs where id=%s",e["job_id"])=="unconfirmed"
   assert done(e,"provider_accepted") is False
   auth(other,"select wl_my_ticket_delivery_revoke(%s)",newdev)
   assert auth(op,status)["devices"][-1]["enabled"] is True
   assert auth(op,"select wl_my_ticket_delivery_revoke(%s)",newdev) is True
   auth(op,"select count(*) from ticket_delivery_devices",denied=True)
   svc("select count(*) from ticket_delivery_jobs",denied=True)
   as_role(None,"anon",status,denied=True)
   print("PASS: default opt-out, trusted registration, device ownership, private grants, lease deduplication, bounded retry, cooldown, stale acknowledgment suppression, quiet hours, urgent override, invalid device, uncertain expiry and scoped status")
  finally:conn.rollback()
if __name__=="__main__":main()
