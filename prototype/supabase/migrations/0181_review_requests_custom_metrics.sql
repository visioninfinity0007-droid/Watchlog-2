-- =====================================================================
-- 0181 — Visual review requests from Ask WatchLog, and per-site custom review metrics.
--
-- Owner decisions (3 Nov 2026):
--   * A question in Ask WatchLog that needs someone to look at the cameras (for example how
--     long a person stayed, or what someone did) is queued as a review request. The customer
--     is told it was received and will be answered within 60 minutes; the next hourly review
--     answers it in the same conversation, and the answer appears in Attention.
--   * Al-Khalid wants the number of people who entered and left the office. Custom metrics
--     are configured per site (site_review_metrics); the hourly review counts them from the
--     named cameras and saves them with the hour; the daily compile publishes the day totals
--     in the report (report_snapshots.payload.custom_metrics).
--   * Owners want to know how many people were in each room, hour by hour, not "activity
--     episodes". The hourly review saves review.occupancy (people visible per camera: most at
--     once and average over the hour); wl_my_room_occupancy serves it to the portal.
-- The reviewer (ChatGPT through the review connector, role watchlog_reviewer) reads and
-- answers through the functions below only; customers never call them.
-- =====================================================================

create table if not exists public.review_requests (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
  user_id uuid not null,
  question text not null check (length(question) between 1 and 4000),
  status text not null default 'pending' check (status in ('pending','answered')),
  answer text check (answer is null or length(answer) between 1 and 4000),
  stills_reviewed bigint[] not null default '{}',
  answer_message_id bigint,
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists review_requests_site_status on public.review_requests (site_id, status, created_at);
alter table public.review_requests enable row level security;
drop policy if exists review_requests_own_read on public.review_requests;
create policy review_requests_own_read on public.review_requests
  for select to authenticated
  using (tenant_id = public.wl_my_tenant() and user_id = auth.uid());
revoke all on public.review_requests from anon;
grant select on public.review_requests to authenticated;

create table if not exists public.site_review_metrics (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{2,40}$'),
  label text not null check (length(label) between 1 and 80),
  instruction text not null check (length(instruction) between 1 and 2000),
  camera_ids uuid[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (site_id, key)
);
alter table public.site_review_metrics enable row level security;
drop policy if exists site_review_metrics_member_read on public.site_review_metrics;
create policy site_review_metrics_member_read on public.site_review_metrics
  for select to authenticated
  using (tenant_id = public.wl_my_tenant());
revoke all on public.site_review_metrics from anon;
grant select on public.site_review_metrics to authenticated;

-- Ask WatchLog (as the signed-in customer) queues a question for the next hourly review.
create or replace function public.wl_review_request_create(p_site_id uuid, p_conversation_id uuid, p_question text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_tenant uuid := public.wl_my_tenant();
  v_user uuid := auth.uid();
  v_q text := trim(coalesce(p_question,''));
  v_id bigint;
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  if not exists (select 1 from public.sites where id=p_site_id and tenant_id=v_tenant) then
    raise exception 'site not in your account' using errcode='42501';
  end if;
  if not exists (select 1 from public.ai_conversations
                  where id=p_conversation_id and user_id=v_user and site_id=p_site_id) then
    raise exception 'conversation not found' using errcode='22023';
  end if;
  if length(v_q) not between 1 and 4000 then
    raise exception 'question must be 1-4000 characters' using errcode='22023';
  end if;
  if (select count(*) from public.review_requests
       where site_id=p_site_id and user_id=v_user and status='pending') >= 10 then
    raise exception 'too many open requests for this site; wait for the earlier ones' using errcode='22023';
  end if;
  insert into public.review_requests(tenant_id,site_id,conversation_id,user_id,question)
  values (v_tenant,p_site_id,p_conversation_id,v_user,v_q)
  returning id into v_id;
  return jsonb_build_object('ok',true,'request_id',v_id);
end
$function$;
revoke all on function public.wl_review_request_create(uuid,uuid,text) from public, anon;
grant execute on function public.wl_review_request_create(uuid,uuid,text) to authenticated;

-- Reviewer: open requests for a site the tenant allowed external review for, oldest first.
create or replace function public.wl_review_requests(p_site_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare v_tenant uuid := public.wl_review_site_guard(p_site_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('request_id',r.id,'question',r.question,'asked_at',r.created_at)
                     order by r.created_at)
      from public.review_requests r
     where r.site_id=p_site_id and r.tenant_id=v_tenant and r.status='pending'), '[]'::jsonb);
end
$function$;
revoke all on function public.wl_review_requests(uuid) from public, anon, authenticated;

-- Reviewer: answer a request; the answer is posted in the customer's conversation.
create or replace function public.wl_review_answer_request(p_request_id bigint, p_answer text, p_stills_reviewed bigint[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_req public.review_requests;
  v_answer text := trim(coalesce(p_answer,''));
  v_msg bigint;
begin
  select * into v_req from public.review_requests where id=p_request_id for update;
  if v_req.id is null then raise exception 'unknown request' using errcode='42704'; end if;
  perform public.wl_review_site_guard(v_req.site_id);
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok',false,'reason','already_answered','request_id',v_req.id);
  end if;
  if length(v_answer) not between 1 and 4000 then
    raise exception 'answer must be 1-4000 characters' using errcode='22023';
  end if;
  insert into public.ai_messages(conversation_id,tenant_id,user_id,role,content,payload)
  values (v_req.conversation_id,v_req.tenant_id,v_req.user_id,'assistant',v_answer,
          jsonb_build_object('source','visual_review','request_id',v_req.id))
  returning id into v_msg;
  update public.ai_conversations set updated_at=now() where id=v_req.conversation_id;
  update public.review_requests
     set status='answered', answer=v_answer, stills_reviewed=coalesce(p_stills_reviewed,'{}'),
         answer_message_id=v_msg, answered_at=now()
   where id=v_req.id;
  return jsonb_build_object('ok',true,'request_id',v_req.id,'message_id',v_msg);
end
$function$;
revoke all on function public.wl_review_answer_request(bigint,text,bigint[]) from public, anon, authenticated;

-- Reviewer: the custom metrics a site asked for, with the cameras they use.
create or replace function public.wl_review_custom_metrics(p_site_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare v_tenant uuid := public.wl_review_site_guard(p_site_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'key',m.key,'label',m.label,'instruction',m.instruction,
             'cameras',coalesce((select jsonb_agg(c.name order by c.channel)
                                   from public.cameras c
                                  where c.id = any(m.camera_ids) and c.site_id=p_site_id),'[]'::jsonb))
           order by m.key)
      from public.site_review_metrics m
     where m.site_id=p_site_id and m.tenant_id=v_tenant and m.active), '[]'::jsonb);
end
$function$;
revoke all on function public.wl_review_custom_metrics(uuid) from public, anon, authenticated;

-- Reviewer: daily compile with custom metric totals (the 5-argument version is unchanged).
create or replace function public.wl_review_publish_day(p_site_id uuid, p_date date, p_summary text,
  p_highlights jsonb, p_action_items jsonb, p_custom_metrics jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare v_res jsonb;
begin
  if jsonb_typeof(coalesce(p_custom_metrics,'[]')) <> 'array' or jsonb_array_length(coalesce(p_custom_metrics,'[]')) > 10 then
    raise exception 'custom_metrics must be an array of at most 10 items' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_custom_metrics,'[]')) m
              where coalesce(m->>'key','') !~ '^[a-z][a-z0-9_]{2,40}$'
                 or coalesce(m->>'label','') = ''
                 or jsonb_typeof(m->'value') <> 'number') then
    raise exception 'each custom metric needs a key, a label and a numeric value' using errcode='22023';
  end if;
  v_res := public.wl_review_publish_day(p_site_id,p_date,p_summary,p_highlights,p_action_items);
  update public.report_snapshots
     set payload = payload || jsonb_build_object('custom_metrics',coalesce(p_custom_metrics,'[]'::jsonb))
   where id=(v_res->>'report_id')::uuid and site_id=p_site_id;
  return v_res;
end
$function$;
revoke all on function public.wl_review_publish_day(uuid,date,text,jsonb,jsonb,jsonb) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_requests(uuid) to watchlog_reviewer;
    grant execute on function public.wl_review_answer_request(bigint,text,bigint[]) to watchlog_reviewer;
    grant execute on function public.wl_review_custom_metrics(uuid) to watchlog_reviewer;
    grant execute on function public.wl_review_publish_day(uuid,date,text,jsonb,jsonb,jsonb) to watchlog_reviewer;
  end if;
end $$;

-- An answered request is an Attention item for the person who asked.
alter table public.notification_reads drop constraint if exists notification_reads_source_kind_check;
alter table public.notification_reads add constraint notification_reads_source_kind_check
  check (source_kind = any (array['incident','report','health','answer']));

-- Owner view: how many people were in each room, hour by hour, on one local day (default today),
-- from the hourly reviews (review.occupancy = [{camera, people_max, people_avg}]), plus the custom
-- metrics per hour (review.metrics). Hours are the site's local hours. Rooms are camera names.
create or replace function public.wl_my_room_occupancy(p_site_id uuid, p_date date default null)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_tenant uuid := public.wl_my_tenant();
  v_site public.sites;
  v_tz text;
  v_date date;
  v_open time;
  v_close time;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then
    raise exception 'not authorized for this site' using errcode='42501';
  end if;
  v_tz := coalesce(nullif(v_site.timezone,''),'Asia/Karachi');
  v_date := coalesce(p_date,(now() at time zone v_tz)::date);
  select b.open_time, b.close_time into v_open, v_close
    from public.site_business_context b where b.site_id=p_site_id;

  return jsonb_build_object(
    'date', v_date,
    'timezone', v_tz,
    'open_hour', extract(hour from v_open)::int,
    'close_hour', extract(hour from v_close)::int,
    'hours_reviewed', coalesce((
      select jsonb_agg(extract(hour from r.hour_start at time zone v_tz)::int order by r.hour_start)
        from public.chatgpt_hourly_reviews r
       where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date), '[]'::jsonb),
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object('room', x.room, 'hours', x.hours) order by x.room)
        from (
          select regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', '') room,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text,
                                  jsonb_build_object('max', (o->>'people_max')::numeric,
                                                     'avg', (o->>'people_avg')::numeric)) hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'occupancy')='array' then r.review->'occupancy' else '[]'::jsonb end) o
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and coalesce(o->>'camera','')<>''
             and jsonb_typeof(o->'people_max')='number'
           group by 1) x), '[]'::jsonb),
    'metrics', coalesce((
      select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'total', k.total, 'hours', k.hours)
                       order by k.key)
        from (
          select m->>'key' key,
                 coalesce(max(srm.label), m->>'key') label,
                 sum((m->>'value')::numeric) total,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text, (m->>'value')::numeric) hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'metrics')='array' then r.review->'metrics' else '[]'::jsonb end) m
            left join public.site_review_metrics srm on srm.site_id=r.site_id and srm.key=m->>'key'
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and jsonb_typeof(m->'value')='number'
           group by m->>'key') k), '[]'::jsonb));
end
$function$;
revoke all on function public.wl_my_room_occupancy(uuid,date) from public, anon;
grant execute on function public.wl_my_room_occupancy(uuid,date) to authenticated;

CREATE OR REPLACE FUNCTION public.wl_notifications(p_site_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit,50),1),200);
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;

  if p_site_id is not null and not exists(
    select 1 from sites s where s.id=p_site_id and s.tenant_id=v_tenant
  ) then
    raise exception 'site not in your account' using errcode='42501';
  end if;

  return coalesce((
    with feed as (
      select
        'incident'::text as source_kind,
        i.id::text as source_id,
        i.site_id,
        s.name as site_name,
        coalesce(i.incident_started_at,i.occurred_at,i.opened_at) as created_at,
        coalesce(nullif(i.severity,''),'attention') as severity,
        initcap(replace(coalesce(nullif(i.incident_type,''),'Incident'),'_',' ')) as title,
        case
          when c.name is not null then 'Activity needs review on '||c.name||'.'
          else 'Activity at this site needs review.'
        end as body,
        '/incidents/?site='||i.site_id::text as href
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      where i.tenant_id=v_tenant
        and (p_site_id is null or i.site_id=p_site_id)
        and coalesce(i.incident_started_at,i.occurred_at,i.opened_at) >= now()-interval '90 days'

      union all

      select
        'report',
        r.id::text,
        r.site_id,
        s.name,
        r.generated_at,
        'info',
        'Daily report ready',
        'The WatchLog report for '||to_char(r.report_date,'FMDD FMMonth YYYY')||' is ready.',
        '/reports/?view=yesterday&date='||r.report_date::text||'&site='||r.site_id::text
      from report_snapshots r
      join sites s on s.id=r.site_id
      where r.tenant_id=v_tenant
        and (p_site_id is null or r.site_id=p_site_id)
        and r.generated_at >= now()-interval '90 days'

      union all

      select
        'health',
        f.id::text,
        f.site_id,
        s.name,
        f.opened_at,
        coalesce(nullif(f.severity,''),'warning'),
        case
          when f.fault_type='camera_input_unused'
            then 'No camera connected to input '||coalesce(c.physical_channel,c.channel,'')
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_offline'
            then c.name||': camera disconnected'
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_not_verified'
            then c.name||': status not confirmed'
          when f.camera_id is not null and c.name is not null
            then c.name||' needs attention'
          else 'Site health needs attention'
        end,
        case
          when f.fault_type='camera_input_unused'
            then 'The recorder shows no camera on this input. Switch the input off, or tell WatchLog a camera should be here.'
          when f.fault_type='camera_offline'
            then 'The recorder has lost this camera. Check the camera''s power and cable.'
          when f.fault_type='camera_not_verified'
            then 'WatchLog could not confirm this camera''s status recently.'
          else initcap(replace(coalesce(nullif(f.fault_type,''),nullif(f.reason_code,''),'Monitoring issue'),'_',' '))
        end,
        '/site-health/?site='||f.site_id::text
      from operational_faults f
      join sites s on s.id=f.site_id
      left join cameras c on c.id=f.camera_id
      where f.tenant_id=v_tenant
        and f.state<>'resolved'
        and (p_site_id is null or f.site_id=p_site_id)
        and f.opened_at >= now()-interval '90 days'

      union all

      -- 0181: an answered Ask WatchLog review request, for the person who asked.
      select
        'answer',
        q.id::text,
        q.site_id,
        s.name,
        q.answered_at,
        'info',
        'Your question has been answered',
        left(q.question,140),
        '/ai/?site='||q.site_id::text||'&conversation='||q.conversation_id::text
      from review_requests q
      join sites s on s.id=q.site_id
      where q.tenant_id=v_tenant
        and q.user_id=v_user
        and q.status='answered'
        and (p_site_id is null or q.site_id=p_site_id)
        and q.answered_at >= now()-interval '90 days'
    ),
    ranked as (
      select feed.*, (nr.id is not null) as is_read
      from feed
      left join notification_reads nr
        on nr.tenant_id=v_tenant
       and nr.user_id=v_user
       and nr.source_kind=feed.source_kind
       and nr.source_id=feed.source_id
      order by feed.created_at desc
      limit v_limit
    )
    select jsonb_agg(jsonb_build_object(
      'kind',source_kind,
      'id',source_id,
      'site_id',site_id,
      'site_name',site_name,
      'created_at',created_at,
      'severity',severity,
      'title',title,
      'body',body,
      'href',href,
      'read',is_read
    ) order by created_at desc)
    from ranked
  ),'[]'::jsonb);
end
$function$;

CREATE OR REPLACE FUNCTION public.wl_notification_mark_read(p_source_kind text, p_source_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_site uuid;
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  if p_source_kind='incident' then
    select site_id into v_site from operations_incidents
     where tenant_id=v_tenant and id::text=p_source_id;
  elsif p_source_kind='report' then
    select site_id into v_site from report_snapshots
     where tenant_id=v_tenant and id::text=p_source_id;
  elsif p_source_kind='health' then
    select site_id into v_site from operational_faults
     where tenant_id=v_tenant and id::text=p_source_id;
  elsif p_source_kind='answer' then
    select site_id into v_site from review_requests
     where tenant_id=v_tenant and user_id=v_user and id::text=p_source_id;
  else
    raise exception 'unsupported notification type' using errcode='22023';
  end if;
  if v_site is null then
    raise exception 'notification not found in your account' using errcode='42501';
  end if;

  insert into notification_reads(tenant_id,user_id,site_id,source_kind,source_id,read_at)
  values(v_tenant,v_user,v_site,p_source_kind,p_source_id,now())
  on conflict(user_id,source_kind,source_id)
  do update set read_at=excluded.read_at,site_id=excluded.site_id,tenant_id=excluded.tenant_id;

  return jsonb_build_object('ok',true);
end $function$;

CREATE OR REPLACE FUNCTION public.wl_notifications_mark_all_read(p_site_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_rows int := 0;
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  if p_site_id is not null and not exists(
    select 1 from sites where id=p_site_id and tenant_id=v_tenant
  ) then
    raise exception 'site not in your account' using errcode='42501';
  end if;

  insert into notification_reads(tenant_id,user_id,site_id,source_kind,source_id,read_at)
  select v_tenant,v_user,x.site_id,x.kind,x.id,now()
  from (
    select i.site_id,'incident'::text kind,i.id::text id
      from operations_incidents i
     where i.tenant_id=v_tenant and (p_site_id is null or i.site_id=p_site_id)
       and coalesce(i.incident_started_at,i.occurred_at,i.opened_at)>=now()-interval '90 days'
    union
    select r.site_id,'report',r.id::text
      from report_snapshots r
     where r.tenant_id=v_tenant and (p_site_id is null or r.site_id=p_site_id)
       and r.generated_at>=now()-interval '90 days'
    union
    select f.site_id,'health',f.id::text
      from operational_faults f
     where f.tenant_id=v_tenant and f.state<>'resolved'
       and (p_site_id is null or f.site_id=p_site_id)
       and f.opened_at>=now()-interval '90 days'
    union
    select q.site_id,'answer',q.id::text
      from review_requests q
     where q.tenant_id=v_tenant and q.user_id=v_user and q.status='answered'
       and (p_site_id is null or q.site_id=p_site_id)
       and q.answered_at>=now()-interval '90 days'
  ) x
  on conflict(user_id,source_kind,source_id)
  do update set read_at=excluded.read_at,site_id=excluded.site_id,tenant_id=excluded.tenant_id;

  get diagnostics v_rows=row_count;
  return jsonb_build_object('ok',true,'marked',v_rows);
end $function$;
