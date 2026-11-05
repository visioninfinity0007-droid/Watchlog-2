-- 0199 — Attention opens the exact item; an incident shows what the review saw.
--
-- Owner feedback 6 Nov 2026: "Review" on an Attention item opened the incident list on another
-- incident (yesterday's), and an incident showed no camera view and no analysis.
--   * wl_notifications: an incident links to itself (/incidents/?incident=ID); a reviewed moment links to
--     /incidents/?moment=ID (the page opens the incident it belongs to, or the moment itself). Titles and
--     text in customer words ("Someone on site after hours", "Seen at Reception after working hours").
--   * wl_my_incident_review(incident): every reviewed moment of an incident, latest first - verdict,
--     attention, people, the review's title and note (owner wording checked), whether a camera view can be
--     shown (wl_my_moment_view), and how the review settled the incident.
--   * wl_my_moment_detail(moment): one reviewed moment and the incident it belongs to, if any.

create or replace function public.wl_incident_title(p_type text)
returns text language sql immutable as $$
  select case p_type
    when 'after_hours_presence' then 'Someone on site after hours'
    when 'restricted_area_activity' then 'Someone in a restricted area'
    when 'crowd' then 'A crowd gathered'
    when 'object_removed' then 'An item was removed'
    when 'object_left' then 'An item was left behind'
    else initcap(replace(coalesce(nullif(p_type,''),'Incident'),'_',' ')) end
$$;

create or replace function public.wl_incident_body(p_type text, p_camera text)
returns text language sql immutable as $$
  select case p_type
    when 'after_hours_presence' then 'Seen at ' || p_camera || ' after working hours.'
    when 'restricted_area_activity' then 'Seen at ' || p_camera || ', a restricted area, after working hours.'
    when 'crowd' then 'Several people together at ' || p_camera || '.'
    when 'object_removed' then 'The camera at ' || p_camera || ' noticed an item being removed.'
    when 'object_left' then 'The camera at ' || p_camera || ' noticed an item left behind.'
    else 'Something at ' || p_camera || ' needs a look.' end
$$;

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
        public.wl_incident_title(i.incident_type) as title,
        case
          when c.name is not null then public.wl_incident_body(i.incident_type, c.name)
          else 'Activity at this site needs review.'
        end as body,
        '/incidents/?site='||i.site_id::text||'&incident='||i.id::text as href
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      where i.tenant_id=v_tenant
        and (p_site_id is null or i.site_id=p_site_id)
        -- 0198: only incidents that still need the owner (open); resolved, dismissed and acknowledged ones
        -- leave Attention. The review's own medium/high items are listed below with their title and note.
        and i.status in ('candidate','open')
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
        '/incidents/?site='||m.site_id::text||'&moment='||m.id::text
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

-- The review's view of one incident.
create or replace function public.wl_my_incident_review(p_incident_id bigint)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v_tenant uuid := public.wl_my_tenant(); i operations_incidents; v_ev bigint[];
begin
  if v_tenant is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  select * into i from operations_incidents where id = p_incident_id and tenant_id = v_tenant;
  if i.id is null then raise exception 'not authorized for this incident' using errcode = '42501'; end if;
  select array_agg(x::bigint) into v_ev from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x;
  return jsonb_build_object(
    'incident_id', i.id,
    'title', public.wl_incident_title(i.incident_type),
    'settled', case when i.detail ? 'reviewed_normal' then 'normal'
                    when i.detail ? 'dismissed_by_review' then 'false_alarm'
                    when i.detail->>'review_attention' in ('medium','high') then i.detail->>'review_attention' end,
    'moments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'verdict', m.verdict, 'attention', m.attention, 'people', m.people,
               'title', case when public.wl_review_owner_text_ok(m.title) then m.title end,
               'note', case when public.wl_review_owner_text_ok(m.note) then m.note end,
               'started_at', m.started_at, 'ended_at', m.ended_at, 'reviewed_at', m.reviewed_at,
               'camera', c.name,
               'has_view', m.verdict = 'real' and cardinality(m.stills_reviewed) > 0
                           and not coalesce(c.image_review_excluded, false))
             order by m.started_at desc)
        from event_review_moments m left join cameras c on c.id = m.camera_id
       where m.site_id = i.site_id and v_ev is not null and m.event_ids && v_ev), '[]'::jsonb));
end $$;
revoke all on function public.wl_my_incident_review(bigint) from public, anon;
grant execute on function public.wl_my_incident_review(bigint) to authenticated;

-- One reviewed moment and the incident it belongs to.
create or replace function public.wl_my_moment_detail(p_moment_id bigint)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v_tenant uuid := public.wl_my_tenant(); m event_review_moments; v_cam cameras;
begin
  if v_tenant is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  select * into m from event_review_moments where id = p_moment_id and tenant_id = v_tenant;
  if m.id is null then raise exception 'not authorized for this moment' using errcode = '42501'; end if;
  select * into v_cam from cameras where id = m.camera_id;
  return jsonb_build_object(
    'id', m.id, 'site_id', m.site_id, 'verdict', m.verdict, 'attention', m.attention, 'people', m.people,
    'title', case when public.wl_review_owner_text_ok(m.title) then m.title end,
    'note', case when public.wl_review_owner_text_ok(m.note) then m.note end,
    'started_at', m.started_at, 'reviewed_at', m.reviewed_at, 'camera', v_cam.name,
    'has_view', m.verdict = 'real' and cardinality(m.stills_reviewed) > 0 and not coalesce(v_cam.image_review_excluded, false),
    'incident_id', (select i.id from operations_incidents i
                     where i.site_id = m.site_id and i.detail->>'source' = 'detection_rules'
                       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                                    where x::bigint = any(m.event_ids))
                     order by i.id desc limit 1));
end $$;
revoke all on function public.wl_my_moment_detail(bigint) from public, anon;
grant execute on function public.wl_my_moment_detail(bigint) to authenticated;
