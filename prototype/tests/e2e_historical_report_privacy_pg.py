#!/usr/bin/env python3
"""Counts-only historical customer projection, preserving the original frozen revision."""
import json,os,uuid
import psycopg

def main():
 assert os.environ.get('SUPABASE_DB_HOST') in ('127.0.0.1','localhost')
 dsn=dict(host=os.environ['SUPABASE_DB_HOST'],port=int(os.environ['SUPABASE_DB_PORT']),user=os.environ['SUPABASE_DB_USER'],password=os.environ['SUPABASE_DB_PASSWORD'],dbname=os.environ.get('SUPABASE_DB_NAME','postgres'),connect_timeout=10)
 n=0
 with psycopg.connect(**dsn) as conn,conn.cursor() as cur:
  def check(ok,label):
   nonlocal n
   assert ok,label
   n+=1;print('PASS',label,flush=True)
  def user():return cur.execute('insert into auth.users(id,email) values(gen_random_uuid(),%s) returning id',(uuid.uuid4().hex+'@fixture.invalid',)).fetchone()[0]
  def auth(uid,sql,*params,denied=False):
   cur.execute('savepoint privacy_sp')
   try:
    cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'sub':str(uid),'role':'authenticated'}),));cur.execute('set local role authenticated')
    result=cur.execute(sql,params).fetchone()[0]
   except psycopg.Error as e:
    cur.execute('rollback to savepoint privacy_sp');cur.execute('release savepoint privacy_sp')
    if denied:return str(e)
    raise
   cur.execute('reset role');cur.execute('release savepoint privacy_sp')
   assert not denied,'unexpected authorization'
   return result
  def tenant(uid):
   t=auth(uid,'select wl_bootstrap_tenant(%s,%s)','Privacy fixture','Privacy site')['tenant_id'];s=cur.execute('select id from sites where tenant_id=%s',(t,)).fetchone()[0];return t,s
  try:
   owner,viewer,other=user(),user(),user();t,s=tenant(owner);tenant(other);cur.execute("insert into memberships(user_id,tenant_id,role) values(%s,%s,'viewer')",(viewer,t))
   day='2026-01-05';payload={'schema':'fixture','meta':{'date':day},'coverage':{'coverage_ratio':0.75},'staff':{'date':day,'present':2,'on_list':3,'visitors':0,'to_confirm':None,'late':None,'left_early':None,'stayed_late':[{'name':'PRIVATE_FIXTURE_STAFF','until':'18:00','minutes_after':30,'person_id':'PRIVATE_FIXTURE_ID'}]}}
   rid=cur.execute("insert into report_snapshots(tenant_id,site_id,report_date,payload,payload_schema,revision,pdf_sha256,pdf_bytes) values(%s,%s,%s::date,%s::jsonb,'fixture',4,'original-hash',321) returning id",(t,s,day,json.dumps(payload))).fetchone()[0]
   for uid in (owner,viewer):
    for sql,params in [('select wl_my_report_snapshot(%s,%s::date)',(s,day)),('select wl_my_latest_report_snapshot(%s)',(s,))]:
     r=auth(uid,sql,*params);st=r['payload']['staff'];check(st['stayed_late_count']==1 and 'stayed_late' not in st and 'PRIVATE_FIXTURE' not in json.dumps(r),'customer read is counts only')
     check(r['revision']==4 and r['report_id']==str(rid) and r['payload']['coverage']==payload['coverage'] and st['visitors']==0 and st['to_confirm'] is None,'identity, zero, unknown and original coverage preserved')
     check(r['staff_privacy_projection'] is True and r['pdf_available'] is False,'old unverified PDF not advertised')
   check(bool(auth(other,'select wl_my_report_snapshot(%s,%s::date)',s,day,denied=True)),'cross-tenant snapshot denied')
   check(bool(auth(other,'select wl_my_latest_report_snapshot(%s)',s,denied=True)),'cross-tenant latest denied')
   raw=cur.execute('select payload,revision,pdf_sha256,pdf_bytes from report_snapshots where id=%s',(rid,)).fetchone();check(raw==(payload,4,'original-hash',321),'original archive and artifact metadata unchanged')
   safe={'staff':{'date':day,'present':1,'on_list':1,'stayed_late_count':0,'late':None,'left_early':None,'visitors':None,'to_confirm':0}}
   check(cur.execute('select wl_report_staff_projection(%s::jsonb)',(json.dumps(safe),)).fetchone()[0]==safe,'already safe payload is unchanged')
   bad={'staff':{'present':'PRIVATE_FIXTURE','on_list':-1,'visitors':False,'to_confirm':1.5,'name':'PRIVATE_FIXTURE'}};out=cur.execute('select wl_report_staff_projection(%s::jsonb)',(json.dumps(bad),)).fetchone()[0];check(out=={'staff':{'present':None,'on_list':None,'visitors':None,'to_confirm':None}},'malformed counts stay unknown, other keys removed')
   for role in ('anon','authenticated'):
    check(not cur.execute("select has_table_privilege(%s,'public.report_snapshots','SELECT')",(role,)).fetchone()[0],role+' cannot read raw table')
    check(not cur.execute("select has_function_privilege(%s,'public.wl_report_staff_projection(jsonb)','EXECUTE')",(role,)).fetchone()[0],role+' cannot invoke internal projection')
   check(not cur.execute("select has_function_privilege('anon','public.wl_my_report_snapshot(uuid,date)','EXECUTE')").fetchone()[0],'anonymous snapshot denied')
  finally:conn.rollback()
 print(f'{n}/{n} checks passed')
if __name__=='__main__':main()
