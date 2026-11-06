-- 0202 — Nothing reaches the owner as urgent before the review has looked at it.
--
-- Owner feedback 6 Nov 2026: a "Critical - Someone in a restricted area" incident showed "Waiting for review".
-- Detection incidents opened at once and the review (every ~15 minutes) settled them afterwards, so an owner
-- saw critical items that the review then found normal (every incident that night was reviewed within 10-20
-- minutes and resolved). WatchLog filters noise; the review decides what matters. Now:
--   * a new after-hours / restricted-area / object incident starts as "candidate" (being checked): not in
--     Attention, not counted as needing review;
--   * the review opens it (medium/high; high = critical), resolves it (normal) or dismisses it (false alarm);
--   * safety net: a candidate with no review after 30 minutes is opened anyway;
--   * object incidents are settled by the review too;
--   * crowd incidents are already raised from a reviewed medium/high moment, so they open at once.
--   Data: open detection incidents nobody has reviewed yet, opened in the last 30 minutes, go back to candidate.

CREATE OR REPLACE FUNCTION public.wl_detection_incident(p_site_id uuid, p_camera_id uuid, p_kind text, p_severity text, p_object_class text, p_at timestamp with time zone, p_event_ids bigint[])
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid; v_base text := 'detection:' || p_kind || ':' || coalesce(p_camera_id::text, p_site_id::text);
  v_id bigint; v_all bigint[];
begin
  select tenant_id into v_tenant from sites where id = p_site_id;
  select id into v_id from operations_incidents
   where base_dedupe_key = v_base and lifecycle_state in ('active','escalated')
   for update;
  if v_id is not null then
    select array_agg(distinct x order by x) into v_all
      from (select jsonb_array_elements_text(coalesce(detail->'event_ids','[]'))::bigint x
              from operations_incidents where id = v_id
            union select unnest(p_event_ids)) q;
    update operations_incidents
       set last_activity_at = greatest(coalesce(last_activity_at, p_at), p_at),
           severity = case when p_severity = 'critical' then 'critical' else severity end,
           detail = detail || jsonb_build_object('event_ids', to_jsonb(v_all), 'detections', cardinality(v_all))
     where id = v_id;
    return v_id;
  end if;
  insert into operations_incidents (tenant_id, site_id, camera_id, incident_type, object_class, severity, status,
                                    occurred_at, dedupe_key, base_dedupe_key, lifecycle_state,
                                    incident_started_at, last_activity_at, evidence_json, detail)
  values (v_tenant, p_site_id, p_camera_id, p_kind,
          case when p_object_class in ('person','car','motorcycle') then p_object_class end,
          p_severity, case when p_kind = 'crowd' then 'open' else 'candidate' end, p_at,
          v_base || ':' || extract(epoch from p_at)::bigint, v_base, 'active',
          p_at, p_at, '{}'::jsonb,
          jsonb_build_object('source', 'detection_rules', 'event_ids', to_jsonb(p_event_ids),
                             'detections', cardinality(p_event_ids)))
  returning id into v_id;
  insert into operations_incident_lifecycle_events (incident_id, tenant_id, event_type, occurred_at, detail)
  values (v_id, v_tenant, 'opened', p_at, jsonb_build_object('source', 'detection_rules', 'kind', p_kind));
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.wl_raise_detection_incidents(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_cursor bigint; v_max bigint; v_alerts jsonb; v_opened int := 0; v_ended int := 0; r record;
begin
  insert into detection_incident_cursor (site_id, last_event_id)
  values (p_site_id, coalesce((select max(id) from events where site_id = p_site_id), 0))
  on conflict (site_id) do nothing;            -- a new site starts now, never with its backlog
  select last_event_id into v_cursor from detection_incident_cursor where site_id = p_site_id for update;
  select coalesce(max(id), v_cursor) into v_max from events
   where site_id = p_site_id and id > v_cursor and received_at > now() - interval '1 day';
  select coalesce(bc.notification_prefs->'priority_alerts', '[]'::jsonb) into v_alerts
    from site_business_context bc where bc.site_id = p_site_id;
  v_alerts := coalesce(v_alerts, '[]'::jsonb);

  for r in
    with d as (
      select e.id, e.camera_id, e.event_type, coalesce(e.device_ts, e.received_at) at,
             public.wl_camera_is_restricted(e.camera_id) restricted
        from events e join cameras c on c.id = e.camera_id and c.is_configured
       where e.site_id = p_site_id and e.id > v_cursor and e.id <= v_max
         and e.received_at > now() - interval '1 day'
         and e.event_type in ('person','object_removed','object_left')
         and not public.wl_event_not_activity(e.event_type, e.camera_id, e.payload)
    ), k as (
      select d.*, case
          when d.event_type in ('object_removed','object_left') then d.event_type
          when public.wl_site_in_hours(p_site_id, d.at) then null
          when d.restricted and v_alerts ? 'restricted_area_activity' then 'restricted_area_activity'
          when not d.restricted and v_alerts ? 'after_hours_presence' then 'after_hours_presence'
        end kind
        from d
    )
    select camera_id, kind, min(at) at, array_agg(id order by at, id) ids,
           max(case when event_type = 'person' then 'person' end) obj
      from k where kind is not null
     group by camera_id, kind
  loop
    perform public.wl_detection_incident(p_site_id, r.camera_id, r.kind,
              case when r.kind = 'restricted_area_activity' then 'critical' else 'attention' end,
              r.obj, r.at, r.ids);
    v_opened := v_opened + 1;
  end loop;

  update detection_incident_cursor set last_event_id = v_max, updated_at = now() where site_id = p_site_id;

  for r in
    select id, last_activity_at from operations_incidents
     where site_id = p_site_id and detail->>'source' = 'detection_rules'
       and lifecycle_state in ('active','escalated')
       and coalesce(last_activity_at, opened_at) < now() - interval '15 minutes'
  loop
    perform public.wl_end_operations_incident(r.id, r.last_activity_at, 30, 'quiet_15_minutes');
    v_ended := v_ended + 1;
  end loop;
  -- 0202: the review decides what reaches the owner; if no review arrives within 30 minutes (for example
  -- the review routine is down), the incident is opened anyway so nothing serious is missed.
  update operations_incidents i
     set status = 'open', detail = i.detail || jsonb_build_object('unreviewed_after_minutes', 30)
   where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules' and i.status = 'candidate'
     and i.opened_at < now() - interval '30 minutes'
     and not exists (select 1 from event_review_moments m
                      where m.site_id = i.site_id
                        and m.event_ids && (select array_agg(x::bigint) from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x));
  return jsonb_build_object('site_id', p_site_id, 'groups', v_opened, 'ended', v_ended);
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
     or i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd','object_removed','object_left') then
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
       set status = case when status = 'candidate' or (status = 'resolved' and detail ? 'reviewed_normal') then 'open' else status end,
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
       and i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd','object_removed','object_left')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
    get diagnostics v_dismissed = row_count;
  elsif v_attention = 'high' then
    update operations_incidents i
       set severity = 'critical', detail = i.detail || jsonb_build_object('escalated_by_review', v_id)
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.status in ('candidate','open','acknowledged')
       and i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd','object_removed','object_left')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
  end if;
  -- 0197: after-hours and restricted-area incidents are settled from all of their reviewed moments.
  for r in
    select i.id from operations_incidents i
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.incident_type in ('after_hours_presence','restricted_area_activity','crowd','object_removed','object_left')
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
        -- 0198/0202: only incidents the review opened (or nobody reviewed within 30 minutes); resolved, dismissed,
        -- acknowledged and still-being-checked ones
        -- leave Attention. The review's own medium/high items are listed below with their title and note.
        and i.status = 'open'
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

-- Data: incidents waiting for their first review go back to being checked.
update public.operations_incidents i
   set status = 'candidate'
 where i.detail->>'source' = 'detection_rules' and i.status = 'open' and i.incident_type <> 'crowd'
   and i.opened_at > now() - interval '30 minutes'
   and not exists (select 1 from public.event_review_moments m
                    where m.site_id = i.site_id
                      and m.event_ids && (select array_agg(x::bigint) from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x));
