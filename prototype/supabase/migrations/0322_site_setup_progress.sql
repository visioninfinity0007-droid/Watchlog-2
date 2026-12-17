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
 if p_kind='setup_progress' then
  return jsonb_build_object(
   'tenant_id',p_tenant_id,'site_id',p_site_id,'as_of',now(),
   'codes',(select jsonb_build_object(
      'available',count(*) filter(where e.used_at is null and e.expires_at>now()),
      'redeemed',count(*) filter(where e.used_at is not null))
     from public.enrollment_codes e where e.tenant_id=p_tenant_id and e.site_id=p_site_id),
   'installations',(select jsonb_build_object('registered',count(*),
      'recent',count(*) filter(where a.last_seen_at between now()-interval '5 minutes' and now()))
     from public.agents a where a.tenant_id=p_tenant_id and a.site_id=p_site_id),
   'recorders',coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'name',r.display_name,'requires_setup',r.readd_required_at is not null,
      'recent',coalesce(a.last_seen_at between now()-interval '5 minutes' and now(),false))
      order by r.is_primary desc,r.display_name,r.id)
     from public.recorders r left join public.agents a on a.id=r.bound_agent_id
      and a.site_id=r.site_id and a.tenant_id=r.tenant_id
     where r.tenant_id=p_tenant_id and r.site_id=p_site_id and r.is_configured),'[]'::jsonb),
   'cameras',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'channel',c.channel,'recorder_id',c.recorder_id,
      'purpose',c.purpose,'analytics',c.analytics_enabled,'signal_expected',c.signal_expected,
      'last_capture',(select p.captured_at from public.snapshots p
        where p.camera_id=c.id and p.tenant_id=c.tenant_id and p.site_id=c.site_id
          and p.captured_at between now()-interval '24 hours' and now()
        order by p.captured_at desc limit 1)) order by c.channel,c.id)
     from public.cameras c where c.tenant_id=p_tenant_id and c.site_id=p_site_id
       and c.is_canonical and c.is_configured),'[]'::jsonb),
   'latest_report',(select jsonb_build_object('id',r.id,'date',r.report_date,'revision',r.revision)
     from public.report_snapshots r where r.tenant_id=p_tenant_id and r.site_id=p_site_id
     order by r.report_date desc,r.revision desc,r.generated_at desc limit 1));
 elsif p_kind='reports' then
  return jsonb_build_object('site_id',p_site_id,'total',(select count(distinct report_date) from report_snapshots where tenant_id=p_tenant_id and site_id=p_site_id),
   'items',coalesce((select jsonb_agg(to_jsonb(r) order by r.report_date desc) from (
   select distinct on (report_date) id,report_date,revision,generated_at,coverage_ratio,delivery_status,pdf_bytes
   from report_snapshots where tenant_id=p_tenant_id and site_id=p_site_id order by report_date desc,revision desc,generated_at desc limit 30 offset v_offset
  ) r),'[]'::jsonb));
 elsif p_kind='report' then
  select jsonb_build_object('id',r.id,'date',r.report_date,'revision',r.revision,'generated_at',r.generated_at,'coverage',r.coverage_ratio,'status',r.delivery_status,
    'business_evidence',case when r.payload#>>'{business_measurements,schema}'='business-measurements-v1'
      and r.payload#>>'{business_measurements,site_id}'=r.site_id::text
      and coalesce(r.payload#>>'{meta,site_id}',r.site_id::text)=r.site_id::text
      and coalesce(r.payload->>'site_id',r.site_id::text)=r.site_id::text
      and r.payload#>>'{business_measurements,date}'=to_char(r.report_date,'YYYY-MM-DD')
      and r.payload#>>'{meta,date}'=to_char(r.report_date,'YYYY-MM-DD')
      and coalesce(r.payload->>'report_date',to_char(r.report_date,'YYYY-MM-DD'))=to_char(r.report_date,'YYYY-MM-DD')
      and jsonb_typeof(r.payload#>'{business_measurements,measurements}')='array'
    then jsonb_build_object('has_measurements',exists(
      select 1 from jsonb_array_elements(r.payload#>'{business_measurements,measurements}') m
      where jsonb_typeof(m->'label')='string' and m->>'label'<>''
        and jsonb_typeof(m->'unit')='string' and m->>'unit'<>''
        and jsonb_typeof(m->'denominator_unit')='string' and m->>'denominator_unit'<>''
        and case when jsonb_typeof(m->'value')='number' and jsonb_typeof(m->'denominator')='number'
          then (m->>'value')::numeric between 0 and 1.7976931348623157e308
            and (m->>'denominator')::numeric between 1 and 9007199254740991
            and trunc((m->>'denominator')::numeric)=(m->>'denominator')::numeric else false end
    )) end,
    'pdf_recorded',coalesce(r.pdf_bytes>0 and r.pdf_sha256 ~ '^[a-fA-F0-9]{64}$',false),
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
