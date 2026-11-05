-- 0200 — Cameras with the same name are told apart; crowd incidents follow the review.
--
-- HASCO Head Office (6 Nov 2026): all 8 cameras carry the recorder's default title "Camera 01", so the
-- rooms table merged them into one row and hour by hour, the closing check, incidents and Attention named
-- every area "Camera 01". Five "crowd" incidents stayed open from a morning where 6-7 people in the office
-- were rated normal by the review.
--   * wl_camera_label(camera): the camera's name, or "Camera <channel>" when another monitored camera of the
--     site has the same name. Used wherever an owner reads a camera name (rooms, hour by hour, closing check,
--     incidents, the incident review, Attention). Cameras keep their names; nothing on the recorder changes.
--   * Rooms: old reviews that named a switched-off input without its channel ("Channel7") are not rooms.
--   * A crowd incident is raised only when the review rates the moment medium or high, and crowd incidents
--     are settled by the review like after-hours and restricted-area ones (0197).
--   Data: open crowd incidents are settled by the same rules.

create or replace function public.wl_camera_label(p_camera_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from public.cameras o
                            where o.site_id = c.site_id and o.id <> c.id and coalesce(o.is_canonical, true)
                              and o.channel !~ '^legacy-' and lower(btrim(o.name)) = lower(btrim(c.name)))
              then 'Camera ' || c.channel else c.name end
    from public.cameras c where c.id = p_camera_id
$$;
revoke all on function public.wl_camera_label(uuid) from public, anon;
grant execute on function public.wl_camera_label(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.wl_hour_highlight_items(p_site_id uuid, p_tz text, p_items jsonb, p_text_key text)
 RETURNS TABLE(area text, at text, note text, severity text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(c.label, nullif(btrim(regexp_replace(x->>'camera', '\s*\(ch[^)]*\)\s*$', '')), ''), 'Camera') area,
         case when (x->>'time') ~ '^\d{4}-\d{2}-\d{2}T'
              then to_char(((x->>'time')::timestamptz) at time zone p_tz, 'HH24:MI')
              else nullif(left(x->>'time', 5), '') end at,
         x->>p_text_key note,
         case when x->>'severity' in ('low','medium','high') then x->>'severity' end severity
    from jsonb_array_elements(case when jsonb_typeof(p_items)='array' then p_items else '[]'::jsonb end) x
    left join lateral (
      select cam.name, public.wl_camera_label(cam.id) label, cam.is_configured, cam.image_review_excluded
        from public.cameras cam
       where cam.site_id=p_site_id and coalesce(cam.is_canonical,true)
         and cam.channel = substring(x->>'camera' from '\(ch\s*(\d+)\)\s*$')
       limit 1) c on true
   where coalesce(x->>p_text_key,'') <> ''
     and public.wl_review_owner_text_ok(x->>p_text_key)
     and (c.name is null or (c.is_configured and not coalesce(c.image_review_excluded,false)))
$function$;

CREATE OR REPLACE FUNCTION public.wl_closing_check_result(p_site_id uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_tz text; v_at timestamptz; v_cc jsonb; v_cams jsonb; v_issues int; v_seen int;
begin
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_at := wl_closing_check_at(p_site_id, p_date);
  if v_at is null then
    return jsonb_build_object('date', p_date, 'status', 'no_check');
  end if;
  if v_at > now() then
    return jsonb_build_object('date', p_date, 'status', 'later', 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'));
  end if;
  select r.review->'closing_check' into v_cc from chatgpt_hourly_reviews r
   where r.site_id = p_site_id and r.hour_start = date_trunc('hour', v_at) and jsonb_typeof(r.review->'closing_check') = 'object';
  if v_cc is null then
    return jsonb_build_object('date', p_date, 'status', 'not_checked', 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'));
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('area', x.area, 'doors', x.doors, 'lights', x.lights, 'people', x.people,
                                               'note', x.note, 'problem', x.problem)
                            order by x.problem desc, x.area), '[]'::jsonb),
         count(*) filter (where x.problem),
         count(*) filter (where x.doors <> 'not_visible' or x.lights <> 'not_visible' or x.people is not null)
    into v_cams, v_issues, v_seen
    from (
      select coalesce(c.label, nullif(btrim(regexp_replace(k->>'camera', '\s*\(ch[^)]*\)\s*$', '')), ''), 'Camera') area,
             k->>'doors' doors, k->>'lights' lights,
             case when jsonb_typeof(k->'people') = 'number' then (k->>'people')::numeric::int end people,
             case when wl_review_owner_text_ok(k->>'note') then nullif(k->>'note', '') end note,
             (k->>'doors' = 'open' or k->>'lights' = 'on'
              or coalesce(case when jsonb_typeof(k->'people') = 'number' then (k->>'people')::numeric end, 0) > 0) problem
        from jsonb_array_elements(case when jsonb_typeof(v_cc->'cameras') = 'array' then v_cc->'cameras' else '[]'::jsonb end) k
        left join lateral (
          select cam.name, public.wl_camera_label(cam.id) label, cam.is_configured, cam.image_review_excluded from cameras cam
           where cam.site_id = p_site_id and coalesce(cam.is_canonical, true)
             and cam.channel = substring(k->>'camera' from '\(ch\s*(\d+)\)\s*$')
           limit 1) c on true
       where jsonb_typeof(k) = 'object'
         and (c.name is null or (c.is_configured and not coalesce(c.image_review_excluded, false)))
    ) x;
  return jsonb_build_object(
    'date', p_date, 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'),
    'status', case when v_issues > 0 then 'attention' when v_seen = 0 then 'unclear' else 'all_clear' end,
    'summary', case when wl_review_owner_text_ok(v_cc->>'summary') then nullif(v_cc->>'summary', '') end,
    'problems', v_issues, 'cameras', v_cams);
end $function$;

CREATE OR REPLACE FUNCTION public.wl_detection_incident_settle(p_incident_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  i operations_incidents; v_ev bigint[]; v_high boolean; v_medium boolean; v_normal boolean; v_false boolean;
  v_moments bigint[];
begin
  select * into i from operations_incidents where id = p_incident_id for update;
  if i.id is null or coalesce(i.detail->>'source','') <> 'detection_rules'
     or i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd') then
    return 'skipped';
  end if;
  select array_agg(x::bigint) into v_ev from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x;
  if v_ev is null then return 'skipped'; end if;
  select bool_or(m.attention = 'high'), bool_or(m.attention = 'medium'),
         bool_or(m.verdict in ('real','unclear') and m.attention in ('none','low')),
         bool_and(m.verdict = 'false_alarm'), array_agg(m.id order by m.id)
    into v_high, v_medium, v_normal, v_false, v_moments
    from event_review_moments m
   where m.site_id = i.site_id and m.event_ids && v_ev;
  if v_moments is null then return 'not_reviewed'; end if;

  if v_high or v_medium then
    -- Something an owner must look at: open (again, if the review had settled it), critical when high.
    update operations_incidents
       set status = case when status = 'resolved' and detail ? 'reviewed_normal' then 'open' else status end,
           resolved_at = case when status = 'resolved' and detail ? 'reviewed_normal' then null else resolved_at end,
           severity = case when v_high then 'critical' else severity end,
           detail = (detail - 'reviewed_normal') || jsonb_build_object('review_attention', case when v_high then 'high' else 'medium' end,
                                                                       'review_moments', to_jsonb(v_moments))
     where id = i.id and (status in ('candidate','open') or (status = 'resolved' and detail ? 'reviewed_normal'));
    if found and i.status = 'resolved' then
      insert into operations_incident_lifecycle_events (incident_id, tenant_id, event_type, occurred_at, detail)
      values (i.id, i.tenant_id, 'touched', now(), jsonb_build_object('action', 'reopened', 'reason', 'review_attention', 'moments', to_jsonb(v_moments)));
    end if;
    return 'open';
  elsif v_false then
    update operations_incidents
       set status = 'dismissed', resolved_at = now(),
           detail = detail || jsonb_build_object('dismissed_by_review', v_moments[array_upper(v_moments,1)])
     where id = i.id and status in ('candidate','open');
    return 'dismissed';
  elsif v_normal then
    update operations_incidents
       set status = 'resolved', resolved_at = now(),
           detail = detail || jsonb_build_object('reviewed_normal', to_jsonb(v_moments))
     where id = i.id and status in ('candidate','open');
    if found then
      insert into operations_incident_lifecycle_events (incident_id, tenant_id, event_type, occurred_at, detail)
      values (i.id, i.tenant_id, 'touched', now(), jsonb_build_object('action', 'resolved', 'reason', 'reviewed_normal', 'moments', to_jsonb(v_moments)));
    end if;
    return 'resolved';
  end if;
  return 'unchanged';
end $function$;

CREATE OR REPLACE FUNCTION public.wl_review_save_moment(p_site_id uuid, p_event_ids bigint[], p_verdict text, p_people integer, p_attention text, p_title text, p_note text, p_stills_reviewed bigint[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_ids bigint[];
  v_attention text := coalesce(nullif(trim(p_attention),''),'none');
  v_title text := nullif(trim(coalesce(p_title,'')),'');
  v_note text := nullif(trim(coalesce(p_note,'')),'');
  v_cam uuid; v_from timestamptz; v_to timestamptz; v_id bigint;
  v_dismissed int := 0; v_resolved int := 0; v_crowd int; r record; v_outcome text;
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
  -- 0186: a false alarm dismisses the incidents its detections opened (also crowd and object incidents).
  if p_verdict = 'false_alarm' then
    update operations_incidents i
       set status = 'dismissed', resolved_at = now(),
           detail = i.detail || jsonb_build_object('dismissed_by_review', v_id)
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.status in ('candidate','open')
       and i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
    get diagnostics v_dismissed = row_count;
  elsif v_attention = 'high' then
    update operations_incidents i
       set severity = 'critical', detail = i.detail || jsonb_build_object('escalated_by_review', v_id)
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.status in ('candidate','open','acknowledged')
       and i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
  end if;
  -- 0197: after-hours and restricted-area incidents are settled from all of their reviewed moments.
  for r in
    select i.id from operations_incidents i
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.incident_type in ('after_hours_presence','restricted_area_activity','crowd')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids))
  loop
    v_outcome := public.wl_detection_incident_settle(r.id);
    if v_outcome = 'dismissed' then v_dismissed := v_dismissed + 1;
    elsif v_outcome = 'resolved' then v_resolved := v_resolved + 1; end if;
  end loop;
  select (bc.notification_prefs->>'crowd_min')::int into v_crowd
    from site_business_context bc where bc.site_id = p_site_id
     and coalesce(bc.notification_prefs->>'crowd_min','') ~ '^[0-9]+$';
  if p_verdict = 'real' and v_attention in ('medium','high') and v_crowd is not null and coalesce(p_people,0) >= v_crowd then
    perform public.wl_detection_incident(p_site_id, v_cam, 'crowd', 'attention', 'person', v_from, v_ids);
  end if;
  return jsonb_build_object('ok', true, 'moment_id', v_id, 'detections', cardinality(v_ids),
                            'attention_item', v_attention in ('medium','high'),
                            'incidents_dismissed', v_dismissed, 'incidents_resolved', v_resolved);
end $function$;

CREATE OR REPLACE FUNCTION public.wl_my_room_occupancy(p_site_id uuid, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
          -- 0191: a room is named by the camera's current name for the saved channel.
          select coalesce((select public.wl_camera_label(c.id) from public.cameras c
                            where c.site_id=p_site_id and coalesce(c.is_canonical,true)
                              and c.channel = substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$')
                            limit 1),
                          regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', '')) room,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text,
                                  jsonb_build_object('max', (o->>'people_max')::numeric,
                                                     'avg', (o->>'people_avg')::numeric)) hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'occupancy')='array' then r.review->'occupancy' else '[]'::jsonb end) o
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and coalesce(o->>'camera','')<>''
             and jsonb_typeof(o->'people_max')='number'
             and not exists (select 1 from public.cameras c
                              where c.site_id=p_site_id and coalesce(c.is_canonical,true) and not c.is_configured
                                and o->>'camera' !~ '\(ch\s*\d+\)\s*$'
                                and lower(btrim(c.name)) = lower(btrim(o->>'camera')))
             -- 0182: not a room: an empty recorder input, or a camera the owner does not monitor.
             and not exists (
               select 1 from public.cameras c
                where c.site_id=p_site_id and coalesce(c.is_canonical,true)
                  and c.channel = substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$')
                  and (not c.is_configured
                       or not (exists (select 1 from public.camera_health h
                                        where h.camera_id=c.id and h.last_ok_at is not null)
                               or exists (select 1 from public.camera_health_transitions x
                                           where x.camera_id=c.id and x.to_state::text='operational'))))
           group by 1) x), '[]'::jsonb),
    'metrics', coalesce((
      -- 0192: a value saved as null means the reviewer could not confirm the count that hour.
      -- It is kept (the hour shows as not confirmed) but never added in; total is null while
      -- no hour was confirmed, so the owner sees "not confirmed" instead of a false zero.
      select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'total', k.total,
                                          'confirmed_hours', k.confirmed_hours, 'hours', k.hours)
                       order by k.key)
        from (
          select m->>'key' key,
                 coalesce(max(srm.label), m->>'key') label,
                 sum((m->>'value')::numeric) filter (where jsonb_typeof(m->'value')='number') total,
                 count(*) filter (where jsonb_typeof(m->'value')='number') confirmed_hours,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text, m->'value') hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'metrics')='array' then r.review->'metrics' else '[]'::jsonb end) m
            left join public.site_review_metrics srm on srm.site_id=r.site_id and srm.key=m->>'key'
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and jsonb_typeof(m->'value') in ('number','null')
           group by m->>'key') k), '[]'::jsonb));
end
$function$;

CREATE OR REPLACE FUNCTION public.wl_operations_incidents_v2(p_site_id uuid, p_days integer DEFAULT 7, p_review_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_days int := least(greatest(coalesce(p_days,7),1),90);
begin
  if v_tenant is null then
    raise exception 'not signed in' using errcode='42501';
  end if;

  if p_site_id is not null and not exists(
    select 1 from public.sites
     where id=p_site_id and tenant_id=v_tenant
  ) then
    raise exception 'not authorized for this site' using errcode='42501';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id',i.id,
        'site_id',i.site_id,
        'site',s.name,
        'camera_id',i.camera_id,
        'camera',public.wl_camera_label(c.id),
        'incident_type',i.incident_type,
        'object_class',i.object_class,
        'severity',i.severity,
        'review_status',i.status,
        'lifecycle_state',i.lifecycle_state,
        'review_required',i.review_required,
        'sensitive',i.sensitive,
        'started_at',i.incident_started_at,
        'last_activity_at',i.last_activity_at,
        'ended_at',i.incident_ended_at,
        'duration_seconds',
          case when i.incident_started_at is null then null
               else extract(epoch from (
                 coalesce(i.incident_ended_at,i.last_activity_at,now())
                 - i.incident_started_at
               )) end,
        'evidence_window_start',i.evidence_window_start,
        'evidence_window_end',i.evidence_window_end,
        'confidence',i.lifecycle_confidence,
        'summary',i.summary_json,
        'detail',i.detail,
        'opened_at',i.opened_at,
        'acknowledged_at',i.acknowledged_at,
        'resolved_at',i.resolved_at
      )
      order by i.incident_started_at desc nulls last, i.id desc
    )
      from public.operations_incidents i
      join public.sites s on s.id=i.site_id
      left join public.cameras c on c.id=i.camera_id
     where i.tenant_id=v_tenant
       and (p_site_id is null or i.site_id=p_site_id)
       and i.opened_at >= now()-make_interval(days=>v_days)
       and (p_review_status is null or i.status=p_review_status)
  ),'[]'::jsonb);
end $function$;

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
          when c.name is not null then public.wl_incident_body(i.incident_type, public.wl_camera_label(c.id))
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
            then public.wl_camera_label(c.id)||': camera disconnected'
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_not_verified'
            then public.wl_camera_label(c.id)||': status not confirmed'
          when f.camera_id is not null and c.name is not null
            then public.wl_camera_label(c.id)||' needs attention'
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
               'camera', public.wl_camera_label(c.id),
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
    'started_at', m.started_at, 'reviewed_at', m.reviewed_at, 'camera', public.wl_camera_label(v_cam.id),
    'has_view', m.verdict = 'real' and cardinality(m.stills_reviewed) > 0 and not coalesce(v_cam.image_review_excluded, false),
    'incident_id', (select i.id from operations_incidents i
                     where i.site_id = m.site_id and i.detail->>'source' = 'detection_rules'
                       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                                    where x::bigint = any(m.event_ids))
                     order by i.id desc limit 1));
end $$;
revoke all on function public.wl_my_moment_detail(bigint) from public, anon;
grant execute on function public.wl_my_moment_detail(bigint) to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'watchlog_reviewer') then
    grant execute on function public.wl_review_save_moment(uuid, bigint[], text, integer, text, text, text, bigint[]) to watchlog_reviewer;
  end if;
end $$;

-- Data: open crowd incidents settled by the review.
do $$
declare r record;
begin
  for r in select i.id from public.operations_incidents i
            where i.detail->>'source' = 'detection_rules' and i.status in ('candidate','open') and i.incident_type = 'crowd'
  loop
    perform public.wl_detection_incident_settle(r.id);
  end loop;
end $$;
