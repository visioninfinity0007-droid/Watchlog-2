-- =====================================================================
-- 0184 — Event review: real detections reviewed within minutes, not once an hour.
--
-- The hourly review looks at a whole hour after it ends; a person at the armory at 10:05 was
-- seen at 11:10 at the earliest. Now the reviewer (ChatGPT through the review connector, role
-- watchlog_reviewer) runs every few minutes:
--   wl_review_event_sites()           sites with real detections not yet reviewed (last 60 min);
--   wl_review_pending_events(site)    those detections grouped into moments (one camera, gaps
--                                     under 2 minutes), each with the recorder frames to open;
--   wl_review_save_moment(...)        the verdict for one moment (real / false alarm / unclear,
--                                     people seen, attention none/low/medium/high).
-- A moment with medium or high attention is an Attention item for the site's people at once
-- (notification kind 'review'); its title and note are owner text and checked here.
-- Detections: anything that is activity (wl_event_not_activity false) and not a camera fault.
-- Customers never call these functions.
-- =====================================================================

create table if not exists public.event_review_moments (
  id              bigint generated always as identity primary key,
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid not null references public.sites(id) on delete cascade,
  camera_id       uuid references public.cameras(id) on delete set null,
  started_at      timestamptz not null,
  ended_at        timestamptz not null,
  event_ids       bigint[] not null,
  verdict         text not null check (verdict in ('real','false_alarm','unclear')),
  people          integer check (people is null or people between 0 and 500),
  attention       text not null default 'none' check (attention in ('none','low','medium','high')),
  title           text check (title is null or length(title) between 1 and 120),
  note            text check (note is null or length(note) between 1 and 1000),
  stills_reviewed bigint[] not null default '{}',
  reviewed_at     timestamptz not null default now(),
  constraint event_review_moments_events check (cardinality(event_ids) between 1 and 500),
  constraint event_review_moments_attention_text check (
    attention in ('none','low') or (title is not null and note is not null))
);
alter table public.event_review_moments enable row level security;
create index if not exists event_review_moments_site_time on public.event_review_moments (site_id, started_at desc);
create index if not exists event_review_moments_events on public.event_review_moments using gin (event_ids);
create index if not exists event_review_moments_attention on public.event_review_moments (tenant_id, reviewed_at desc)
  where attention in ('medium','high');

-- Owner text written by the reviewer: plain recorder terms, never how WatchLog works.
create or replace function public.wl_review_owner_text_ok(p_text text)
returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(p_text,'') !~* '\m(images?|pictures?|photos?|photographs?|stills|still image|snapshots?|screenshots?|video frames?|chatgpt|openai|gpt|llm|a\.?i\.?|artificial intelligence|model|algorithm|watchlog review|reviewer)\M'
$$;
revoke all on function public.wl_review_owner_text_ok(text) from public, anon, authenticated;

-- The detections a moment is made of: real activity on a monitored camera, not yet reviewed.
create or replace function public.wl_review_unreviewed_detections(p_site_id uuid, p_since timestamptz)
returns table (event_id bigint, camera_id uuid, event_type text, at timestamptz)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select e.id, e.camera_id, e.event_type, coalesce(e.device_ts, e.received_at)
    from public.events e
    join public.cameras c on c.id = e.camera_id and c.is_configured
   where e.site_id = p_site_id
     and e.received_at >= p_since
     and e.event_type not in ('tamper','video_loss','camera_disconnect','disk_error','disk_full')
     and not public.wl_event_is_recorder_scoped_disk(e.event_type, e.camera_id, e.payload)
     and not public.wl_event_not_activity(e.event_type, e.camera_id, e.payload)
     and not exists (select 1 from public.event_review_moments m
                      where m.site_id = p_site_id and m.event_ids @> array[e.id])
$$;
revoke all on function public.wl_review_unreviewed_detections(uuid, timestamptz) from public, anon, authenticated;

-- Sites with detections waiting (last 60 minutes), for a run that visits only busy sites.
create or replace function public.wl_review_event_sites()
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(x order by x->>'tenant', x->>'site'), '[]'::jsonb) from (
    select jsonb_build_object('site_id', s.id, 'tenant', t.name, 'site', s.name, 'timezone', s.timezone,
             'pending_detections', d.n, 'oldest_pending', d.oldest) x
      from sites s
      join tenants t on t.id = s.tenant_id
      join ai_site_egress_policy p on p.site_id = s.id and p.external_egress_allowed
      cross join lateral (select count(*) n, min(u.at) oldest
                            from public.wl_review_unreviewed_detections(s.id, now() - interval '60 minutes') u) d
     where d.n > 0
       and exists (select 1 from agents a where a.site_id = s.id and a.last_seen_at > now() - interval '1 day')
  ) q
$$;
revoke all on function public.wl_review_event_sites() from public, anon, authenticated;

-- One site's waiting detections as moments, oldest first, each with up to p_frames recorder
-- frames spread across it (the detection's own frame, else the nearest one within 3 minutes).
create or replace function public.wl_review_pending_events(p_site_id uuid, p_minutes integer default 60,
                                                           p_limit integer default 12, p_frames integer default 4)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_since timestamptz := now() - make_interval(mins => least(greatest(coalesce(p_minutes,60),5),240));
  v_limit int := least(greatest(coalesce(p_limit,12),1),50);
  v_frames int := least(greatest(coalesce(p_frames,4),1),8);
begin
  return (
    with d as (
      select u.* from public.wl_review_unreviewed_detections(p_site_id, v_since) u
    ),
    marked as (
      select d.*, case when lag(d.at) over w is null
                         or d.at - lag(d.at) over w > interval '2 minutes' then 1 else 0 end newgrp
        from d window w as (partition by d.camera_id order by d.at, d.event_id)
    ),
    grouped as (
      select m.*, sum(m.newgrp) over (partition by m.camera_id order by m.at, m.event_id
                                      rows unbounded preceding) grp
        from marked m
    ),
    moments as (
      select g.camera_id, g.grp, min(g.at) started_at, max(g.at) ended_at,
             array_agg(g.event_id order by g.at, g.event_id) event_ids
        from grouped g group by g.camera_id, g.grp
    ),
    framed as (
      select mo.*,
             (select coalesce(array_agg(f.event_id order by f.captured_at), '{}')
                from (select distinct on (n.event_id) n.event_id, n.captured_at
                        from public.snapshots n
                       where n.site_id = p_site_id and n.camera_id = mo.camera_id
                         and (n.event_id = any(mo.event_ids)
                              or n.captured_at between mo.started_at - interval '1 minute'
                                                   and mo.ended_at + interval '3 minutes')) f) frames
        from moments mo
    ),
    picked as (
      select fr.*,
             case when cardinality(fr.frames) <= v_frames then fr.frames
                  else (select array_agg(fr.frames[1 + round(i * (cardinality(fr.frames) - 1)::numeric
                                                             / (v_frames - 1))::int] order by i)
                          from generate_series(0, v_frames - 1) i) end chosen
        from framed fr
    )
    select jsonb_build_object(
      'site_id', p_site_id,
      'timezone', (select timezone from sites where id = p_site_id),
      'window_from', v_since,
      'pending_moments', (select count(*) from picked),
      'moments', coalesce((select jsonb_agg(jsonb_build_object(
          'camera', coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', ''),
          'camera_purpose', c.purpose,
          'started_at', p.started_at, 'ended_at', p.ended_at,
          'event_ids', to_jsonb(p.event_ids),
          'detections', (select jsonb_object_agg(t, n) from (
                           select e.event_type t, count(*) n from events e where e.id = any(p.event_ids)
                           group by 1) q),
          'frames', to_jsonb(coalesce(p.chosen, '{}')),
          'frames_available', cardinality(p.frames)) order by p.started_at)
          from (select * from picked order by started_at limit v_limit) p
          left join cameras c on c.id = p.camera_id), '[]'::jsonb)
    )
  );
end $$;
revoke all on function public.wl_review_pending_events(uuid, integer, integer, integer) from public, anon, authenticated;

-- The verdict for one moment. Detections already reviewed are skipped; all of them reviewed
-- returns already_reviewed.
create or replace function public.wl_review_save_moment(p_site_id uuid, p_event_ids bigint[], p_verdict text,
                                                        p_people integer, p_attention text, p_title text,
                                                        p_note text, p_stills_reviewed bigint[])
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_ids bigint[];
  v_attention text := coalesce(nullif(trim(p_attention),''),'none');
  v_title text := nullif(trim(coalesce(p_title,'')),'');
  v_note text := nullif(trim(coalesce(p_note,'')),'');
  v_cam uuid; v_from timestamptz; v_to timestamptz; v_id bigint;
begin
  if p_verdict not in ('real','false_alarm','unclear') then
    raise exception 'verdict must be real, false_alarm or unclear' using errcode='22023';
  end if;
  if v_attention not in ('none','low','medium','high') then
    raise exception 'attention must be none, low, medium or high' using errcode='22023';
  end if;
  if v_attention in ('medium','high') and (v_title is null or v_note is null) then
    raise exception 'medium or high attention needs a title and a note for the owner' using errcode='22023';
  end if;
  if not (wl_review_owner_text_ok(v_title) and wl_review_owner_text_ok(v_note)) then
    raise exception 'owner text must describe what the recorder showed in plain terms, never images, frames or how the review works'
      using errcode='22023';
  end if;
  select array_agg(e.id order by coalesce(e.device_ts,e.received_at)), min(e.camera_id::text)::uuid,
         min(coalesce(e.device_ts,e.received_at)), max(coalesce(e.device_ts,e.received_at))
    into v_ids, v_cam, v_from, v_to
    from events e
   where e.site_id = p_site_id and e.id = any(coalesce(p_event_ids,'{}'))
     and not exists (select 1 from event_review_moments m where m.site_id = p_site_id and m.event_ids @> array[e.id]);
  if v_ids is null then
    if exists (select 1 from events e where e.site_id = p_site_id and e.id = any(coalesce(p_event_ids,'{}'))) then
      return jsonb_build_object('ok', false, 'reason', 'already_reviewed');
    end if;
    raise exception 'no detections of this site among event_ids' using errcode='22023';
  end if;
  insert into event_review_moments (tenant_id, site_id, camera_id, started_at, ended_at, event_ids, verdict, people,
                                    attention, title, note, stills_reviewed)
  values (v_tenant, p_site_id, v_cam, v_from, v_to, v_ids, p_verdict, p_people, v_attention,
          case when v_attention in ('medium','high') then left(v_title,120) else v_title end,
          left(v_note,1000), coalesce(p_stills_reviewed,'{}'))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'moment_id', v_id, 'detections', cardinality(v_ids),
                            'attention_item', v_attention in ('medium','high'));
end $$;
revoke all on function public.wl_review_save_moment(uuid, bigint[], text, integer, text, text, text, bigint[])
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_event_sites() to watchlog_reviewer;
    grant execute on function public.wl_review_pending_events(uuid, integer, integer, integer) to watchlog_reviewer;
    grant execute on function public.wl_review_save_moment(uuid, bigint[], text, integer, text, text, text, bigint[])
      to watchlog_reviewer;
  end if;
end $$;

-- A reviewed moment that needs attention is an Attention item for everyone at the site.
alter table public.notification_reads drop constraint if exists notification_reads_source_kind_check;
alter table public.notification_reads add constraint notification_reads_source_kind_check
  check (source_kind = any (array['incident','report','health','answer','review']));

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

      union all

      -- 0184: a reviewed moment that needs attention, for everyone at the site.
      select
        'review',
        m.id::text,
        m.site_id,
        s.name,
        m.reviewed_at,
        case when m.attention='high' then 'critical' else 'warning' end,
        m.title,
        m.note,
        '/notifications/?site='||m.site_id::text
      from event_review_moments m
      join sites s on s.id=m.site_id
      where m.tenant_id=v_tenant
        and m.attention in ('medium','high')
        and (p_site_id is null or m.site_id=p_site_id)
        and m.reviewed_at >= now()-interval '90 days'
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
  elsif p_source_kind='review' then
    select site_id into v_site from event_review_moments
     where tenant_id=v_tenant and attention in ('medium','high') and id::text=p_source_id;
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
    union
    select m.site_id,'review',m.id::text
      from event_review_moments m
     where m.tenant_id=v_tenant and m.attention in ('medium','high')
       and (p_site_id is null or m.site_id=p_site_id)
       and m.reviewed_at>=now()-interval '90 days'
  ) x
  on conflict(user_id,source_kind,source_id)
  do update set read_at=excluded.read_at,site_id=excluded.site_id,tenant_id=excluded.tenant_id;

  get diagnostics v_rows=row_count;
  return jsonb_build_object('ok',true,'marked',v_rows);
end $function$;
