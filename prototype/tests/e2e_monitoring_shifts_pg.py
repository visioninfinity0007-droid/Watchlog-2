"""Disposable PostgreSQL monitoring roster, role and coverage contract."""
import json,os
from datetime import timedelta
import psycopg
from psycopg.types.json import Jsonb

def main():
 with psycopg.connect(host=os.environ["SUPABASE_DB_HOST"],port=os.environ["SUPABASE_DB_PORT"],
    user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],
    dbname=os.environ["SUPABASE_DB_NAME"]) as conn,conn.cursor() as c:
  def one(q,*args):return c.execute(q,args or None).fetchone()[0]
  def auth(uid,q,*args,denied=False,role="authenticated"):
   c.execute("savepoint caller")
   c.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":str(uid),"role":role}),))
   assert role in ("authenticated","anon","service_role")
   c.execute("set local role "+role)
   try:result=one(q,*args)
   except psycopg.Error:
    c.execute("rollback to savepoint caller");c.execute("release savepoint caller")
    if not denied:raise
    return None
   c.execute("reset role");c.execute("release savepoint caller")
   assert not denied,"unexpected authorization"
   return result
  try:
   owner,other,admin,op,relief,sup=[one("insert into auth.users(email) values(%s) returning id",n+"@roster.test") for n in ("owner","other","admin","operator","relief","supervisor")]
   c.execute("insert into platform_admins(user_id,role) values(%s,'platform_owner')",(admin,))
   ta=auth(owner,"select wl_bootstrap_tenant(%s,%s)","Roster A","A")["tenant_id"]
   tb=auth(other,"select wl_bootstrap_tenant(%s,%s)","Roster B","B")["tenant_id"]
   site=one("select id from sites where tenant_id=%s",ta)
   siteb=one("select id from sites where tenant_id=%s",tb)
   staff="select wl_platform_ticket_staff_set(%s,%s,%s,%s)"
   for sid,uid,role in [(site,op,"operator"),(site,relief,"operator"),(site,sup,"supervisor"),(siteb,op,"operator")]:
    auth(admin,staff,sid,uid,role,"approved roster fixture")
   now=one("select now()")
   start=now-timedelta(minutes=1);end=now+timedelta(hours=2);mid=now+timedelta(hours=1)
   create="select wl_monitoring_shift_create(%s,%s,%s,%s,%s,%s,%s)"
   assign="select wl_monitoring_shift_assign(%s,%s,%s,%s,%s)"
   workspace="select wl_monitoring_workspace(%s,%s,%s)"
   action="select wl_monitoring_segment_action(%s,%s,%s,%s,%s,%s)"
   cancel="select wl_monitoring_shift_cancel(%s,%s)"
   def shift(uid,sid,st,en,required=1,denied=False):
    return auth(uid,create,sid,"Morning",st,en,required,"Contact duty supervisor","approved plan",denied=denied)
   def segment(uid,h,who,st,en,denied=False):
    return auth(uid,assign,h["id"],who,st,en,"approved coverage",denied=denied)
   def act(uid,a,name,check=None,tickets=None,denied=False):
    return auth(uid,action,a["id"],a["revision"],name,"review fixture",Jsonb(check) if check is not None else None,tickets,denied=denied)
   def view(uid,sid=site,denied=False,role="authenticated"):
    return auth(uid,workspace,sid,start-timedelta(hours=1),end+timedelta(days=1),denied=denied,role=role)
   shift(owner,site,start,end,denied=True);shift(op,site,start,end,denied=True)
   h=shift(sup,site,start,end,2)
   shift(sup,site,start,end,denied=True)
   h2=shift(admin,siteb,start,end)
   a=segment(sup,h,op,start,mid)
   segment(admin,h2,op,start,mid,denied=True)
   b=segment(sup,h,relief,start,end)
   assert view(sup)["shifts"][0]["coverage_gaps"][0]["planned"]==1
   assert view(sup)["shifts"][0]["current_declared_checkins"]==0
   assert len(view(op)["shifts"][0]["segments"])==1
   view(other,denied=True);view(owner,denied=True);view(op,denied=True,role="anon")
   auth(op,"select count(*) from monitoring_shift_segments",denied=True)
   act(relief,a,"check_in",denied=True)
   act(op,a,"check_in",{"camera_availability":"checked"},denied=True)
   checklist={"camera_availability":"checked","recorder_availability":"unknown","pending_work":"issue"}
   checked=act(op,a,"check_in",checklist)
   assert checked["checked_in_at"] and view(sup)["shifts"][0]["current_declared_checkins"]==1
   act(op,a,"check_in",checklist,denied=True)
   act(op,checked,"check_out",tickets=[999999],denied=True)
   t=auth(sup,"select wl_ticket_create_manual(%s,%s,%s,%s,%s,%s)",site,"service_fault","roster-test","Camera unavailable","attention","verified fixture")
   x=act(op,checked,"check_out",tickets=[t["id"]])
   assert x["handover_ticket_ids"]==[t["id"]]
   act(op,x,"accept_handover",denied=True)
   accepted=act(sup,x,"accept_handover")
   assert accepted["accepted_by"]==str(sup)
   assert view(sup)["open_tickets"]==1
   assert view(sup)["shifts"][0]["current_declared_checkins"]==0
   y=act(relief,b,"check_in",checklist)
   z=act(sup,y,"release_unclosed")
   assert z["released_at"] and z["checked_out_at"] is None
   assert view(sup)["shifts"][0]["current_declared_checkins"]==0
   # Relief segments can be consecutive; revoked assignments cannot count as planned coverage.
   future=shift(sup,site,end,end+timedelta(hours=2))
   f=segment(sup,future,op,end,end+timedelta(hours=2))
   auth(admin,staff,site,op,None,"revoked fixture access")
   assert view(sup)["shifts"][1]["coverage_gaps"][0]["planned"]==0
   view(op,denied=True)
   auth(sup,cancel,future["id"],"cancel future fixture")
   assert view(sup)["shifts"][1]["cancelled_at"]
   assert one("select count(*) from monitoring_shift_history where shift_id=%s",h["id"])>=8
   repeat="select wl_monitoring_shift_repeat(%s,%s,%s,%s,%s,%s)"
   def window(st,en):return {"from":st.isoformat(timespec="milliseconds").replace("+00:00","Z"),"to":en.isoformat(timespec="milliseconds").replace("+00:00","Z")}
   from datetime import timezone
   base=now.astimezone(timezone.utc)+timedelta(days=3)
   base=base.replace(microsecond=base.microsecond//1000*1000)
   wins=[window(base+timedelta(days=i),base+timedelta(days=i,hours=2)) for i in range(2)]
   def batch(uid,sid,windows,denied=False,role="authenticated"):
    return auth(uid,repeat,sid,"Repeated",Jsonb(windows),2,"Contact duty supervisor","approved repeated plan",denied=denied,role=role)
   batch(owner,site,wins,denied=True);batch(relief,site,wins,denied=True);batch(sup,siteb,wins,denied=True);batch(sup,site,wins,denied=True,role="anon")
   before=one("select count(*) from monitoring_shifts")
   batch(sup,site,[wins[0],wins[0]],denied=True)
   assert one("select count(*) from monitoring_shifts")==before
   batch(sup,site,[wins[0],{"from":"invalid","to":"invalid"}],denied=True)
   assert one("select count(*) from monitoring_shifts")==before
   receipt=batch(sup,site,wins);assert receipt["site_id"]==str(site) and len(receipt["shifts"])==2
   assert one("select count(*) from monitoring_shifts")==before+2
   for row in receipt["shifts"]:assert one("select count(*) from monitoring_shift_history where shift_id=%s and action='create_shift'",row["id"])==1
   batch(sup,site,wins,denied=True)
   assert one("select count(*) from monitoring_shifts")==before+2
   assign_batch="select wl_monitoring_assign_batch(%s,%s,%s,%s)"
   ids=[row["id"] for row in receipt["shifts"]]
   def bulk(uid,sid,operator,selected,denied=False,role="authenticated"):
    return auth(uid,assign_batch,sid,operator,selected,"approved batch coverage",denied=denied,role=role)
   bulk(owner,site,relief,ids,denied=True);bulk(sup,siteb,relief,ids,denied=True);bulk(sup,site,relief,ids,denied=True,role="anon")
   bulk(sup,site,op,ids,denied=True);bulk(sup,site,relief,[ids[0],ids[0]],denied=True)
   # Second shift already assigned: the first insert must roll back.
   r2=receipt["shifts"][1];segment(sup,r2,relief,base+timedelta(days=1),base+timedelta(days=1,hours=2))
   before_segments=one("select count(*) from monitoring_shift_segments")
   bulk(sup,site,relief,ids,denied=True);assert one("select count(*) from monitoring_shift_segments")==before_segments
   auth(admin,staff,site,op,"operator","restore fixture access")
   result=bulk(sup,site,op,ids);assert result["site_id"]==str(site) and len(result["segments"])==2
   assert {int(x["shift_id"]) for x in result["segments"]}==set(ids)
   for row in result["segments"]:assert one("select count(*) from monitoring_shift_history where segment_id=%s and action='assign'",int(row["id"]))==1
   print("PASS: atomic batch assignments, role/scope, conflict rollback and audit receipts")
   print("PASS: atomic recurring requirements, role/scope, duplicate and malformed rollback, audit receipts")
   print("PASS: scoped supervisor roster, cross-site overlap, planned gaps, explicit check-ins, stale revisions, unresolved ticket handover, independent acceptance, administrative release, revocation and cancellation")
  finally:conn.rollback()
if __name__=="__main__":main()
