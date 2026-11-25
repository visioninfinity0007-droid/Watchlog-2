-- 0239 — Native admin management overview and scoped customer history.
-- Rollback: revert portal; revoke/drop only the two additive RPCs after dependency review.
-- Existing role checks are the authority. No credentials or local preview endpoints.
create or replace function public.wl_platform_management_overview()
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare v_role text := wl_platform_require(array['platform_owner','platform_admin','platform_support']);
        v_month timestamptz := date_trunc('month',now() at time zone 'Asia/Karachi') at time zone 'Asia/Karachi';
begin
 return jsonb_build_object(
 'as_of',now(),
 'sites',coalesce((select jsonb_agg(to_jsonb(x) order by x.tenant,x.site) from (
  select t.id tenant_id,t.name tenant,s.id site_id,s.name site,s.site_type,t.subscription_status,t.account_status,
  case when t.name ~* '\(prototype\)|\(sample data\)' then 'test'
       when exists(select 1 from cameras c where c.tenant_id=t.id and c.is_canonical and c.is_configured)
         or exists(select 1 from agents a where a.tenant_id=t.id) then 'established'
       else 'setup' end account_group,
  (select count(*) from cameras c where c.site_id=s.id and c.tenant_id=t.id and c.is_canonical and c.is_configured) configured_cameras,
  (select count(*) from agents a where a.site_id=s.id and a.tenant_id=t.id) registrations,
  (select max(a.last_seen_at) from agents a where a.site_id=s.id and a.tenant_id=t.id) last_contact,
  exists(select 1 from agents a where a.site_id=s.id and a.tenant_id=t.id and a.last_seen_at>=now()-interval '5 minutes') connected,
  (select count(*) from monitoring_rules r where r.site_id=s.id and r.tenant_id=t.id and r.enabled) enabled_rules,
  (select count(*) from site_review_metrics m where m.site_id=s.id and m.tenant_id=t.id and m.active) custom_metrics,
  (select count(*) from snapshots p where p.tenant_id=t.id and p.site_id=s.id and p.captured_at>=now()-interval '24 hours') evidence_24h,
  (select count(*) from snapshots p where p.tenant_id=t.id and p.site_id=s.id and p.captured_at>=now()-interval '1 hour') evidence_1h,
  (select jsonb_build_object('id',r.id,'date',r.report_date,'coverage',r.coverage_ratio,'status',r.delivery_status) from report_snapshots r where r.site_id=s.id and r.tenant_id=t.id order by r.report_date desc,r.revision desc,r.generated_at desc limit 1) latest_report
  from sites s join tenants t on t.id=s.tenant_id
 ) x),'[]'::jsonb),
 'finance',case when v_role in ('platform_owner','platform_admin') then jsonb_build_object(
   'mrr',null,
   'provider_month_minor',coalesce((select sum(p.amount_minor) from payment_transactions p where lower(p.provider)<>'mock' and p.status='succeeded' and p.currency='PKR' and p.created_at>=v_month),0),
   'manual_month_minor',coalesce((select sum(p.amount_minor) from commercial_manual_payments p where p.currency='PKR' and p.received_at>=v_month),0),
   'invoice_count',(select count(*) from commercial_invoices),
   'invoiced_month_minor',coalesce((select sum(i.total_minor) from commercial_invoices i where i.currency='PKR' and i.issue_date>= (v_month at time zone 'Asia/Karachi')::date and i.status not in ('draft','void','cancelled')),0)
 ) else null end
 );
end $$;
revoke all on function public.wl_platform_management_overview() from public,anon,authenticated;
grant execute on function public.wl_platform_management_overview() to authenticated;

create or replace function public.wl_platform_site_history(
 p_tenant_id uuid,p_site_id uuid,p_kind text,p_record_id uuid default null,p_reason text default null,p_offset integer default 0
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_role text := wl_platform_require(array['platform_owner','platform_admin']);
        v_offset integer := least(greatest(coalesce(p_offset,0),0),10000);
        v_result jsonb;
begin
 if not exists(select 1 from sites s where s.id=p_site_id and s.tenant_id=p_tenant_id) then
  raise exception 'site not in selected customer' using errcode='42501';
 end if;
 if p_kind='reports' then
  return jsonb_build_object('site_id',p_site_id,'total',(select count(distinct report_date) from report_snapshots where tenant_id=p_tenant_id and site_id=p_site_id),
   'items',coalesce((select jsonb_agg(to_jsonb(r) order by r.report_date desc) from (
   select distinct on (report_date) id,report_date,revision,generated_at,coverage_ratio,delivery_status,pdf_bytes
   from report_snapshots where tenant_id=p_tenant_id and site_id=p_site_id order by report_date desc,revision desc,generated_at desc limit 30 offset v_offset
  ) r),'[]'::jsonb));
 elsif p_kind='report' then
  select jsonb_build_object('id',r.id,'date',r.report_date,'revision',r.revision,'generated_at',r.generated_at,'coverage',r.coverage_ratio,'status',r.delivery_status,
    'summary',r.payload->'ai_summary','highlights',r.payload->'highlights','actions',r.payload->'action_items','attention',r.payload->'attention','facts',r.payload->'day_facts','coverage_detail',r.payload->'coverage',
    'office',r.payload->'office','restaurant',r.payload->'restaurant','school',r.payload->'school',
    'deliveries',coalesce((select jsonb_agg(jsonb_build_object('channel',d.channel,'status',d.status,'sent_at',d.sent_at)) from report_deliveries d where d.tenant_id=p_tenant_id and d.site_id=p_site_id and d.report_date=r.report_date),'[]'::jsonb))
   into v_result from report_snapshots r where r.id=p_record_id and r.tenant_id=p_tenant_id and r.site_id=p_site_id;
 elsif p_kind in ('chats','chat') then
  if length(btrim(coalesce(p_reason,'')))<4 then raise exception 'Enter a reason to review customer conversations' using errcode='22023'; end if;
  if p_kind='chats' then
   v_result:=jsonb_build_object('total',(select count(*) from ai_conversations where tenant_id=p_tenant_id and site_id=p_site_id),
    'items',coalesce((select jsonb_agg(to_jsonb(a) order by a.updated_at desc nulls last) from (
     select id,title,updated_at from ai_conversations where tenant_id=p_tenant_id and site_id=p_site_id order by updated_at desc nulls last,id limit 30 offset v_offset
    ) a),'[]'::jsonb));
  else
   select jsonb_build_object('id',a.id,'title',a.title,'messages',coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at,m.id) from (
    select id,role,left(content,12000) content,created_at from ai_messages where tenant_id=p_tenant_id and conversation_id=a.id and role in ('user','assistant') order by created_at desc,id desc limit 60 offset v_offset
   ) m),'[]'::jsonb)) into v_result from ai_conversations a where a.id=p_record_id and a.tenant_id=p_tenant_id and a.site_id=p_site_id;
  end if;
  if v_result is null then raise exception 'record not in selected site' using errcode='42501'; end if;
  perform wl_platform_write_audit(p_tenant_id,'customer_conversation_read',left(btrim(p_reason),400),null,jsonb_build_object('site_id',p_site_id,'kind',p_kind,'record_id',p_record_id));
 elsif p_kind='delivery' then
  v_result:=jsonb_build_object('recipients',coalesce((select jsonb_agg(jsonb_build_object('channel',r.channel,'enabled',r.enabled,'scope',case when r.site_id is null then 'Customer' else 'Site' end)) from report_recipients r where r.tenant_id=p_tenant_id and (r.site_id=p_site_id or r.site_id is null)),'[]'::jsonb),
   'items',coalesce((select jsonb_agg(to_jsonb(d) order by d.report_date desc) from (select report_date,channel,status,sent_at from report_deliveries where tenant_id=p_tenant_id and site_id=p_site_id order by report_date desc,sent_at desc limit 100 offset v_offset) d),'[]'::jsonb));
 elsif p_kind='analytics' then
  v_result:=jsonb_build_object(
   'rules',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'type',r.rule_type,'enabled',r.enabled,'camera_id',r.camera_id)) from monitoring_rules r where r.tenant_id=p_tenant_id and r.site_id=p_site_id),'[]'::jsonb),
   'metrics',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'name',m.label,'key',m.key,'enabled',m.active)) from site_review_metrics m where m.tenant_id=p_tenant_id and m.site_id=p_site_id),'[]'::jsonb),
   'cameras',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'purpose',c.purpose,'enabled',c.analytics_enabled) order by c.channel) from cameras c where c.tenant_id=p_tenant_id and c.site_id=p_site_id and c.is_configured and c.is_canonical),'[]'::jsonb));
 else raise exception 'unknown history kind' using errcode='22023';
 end if;
 if v_result is null then raise exception 'record not in selected site' using errcode='42501'; end if;
 return v_result || jsonb_build_object('site_id',p_site_id);
end $$;
revoke all on function public.wl_platform_site_history(uuid,uuid,text,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.wl_platform_site_history(uuid,uuid,text,uuid,text,integer) to authenticated;
