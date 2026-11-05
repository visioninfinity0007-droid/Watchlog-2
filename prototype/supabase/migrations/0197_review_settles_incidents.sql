-- 0197 — Stop the alert flood: detections group into one incident, and the review settles them.
--
-- Audit 6 Nov 2026 (Al-Khalid): Attention showed 100 items (47 urgent), Incidents 185 open, all
-- "Restricted Area Activity - Armory Gate" or "After Hours Presence", one every few minutes at night.
--   1. Every detection incident (0186) was ended the minute it opened (185 of 185 lasted 0 minutes):
--      the operations finaliser (0093) ends any active incident after 60 quiet seconds, including the
--      detection incidents that 0186 keeps open until 15 quiet minutes, so each detection opened a
--      new incident. The finaliser now leaves detection incidents to 0186.
--   2. The review already judged them (ChatGPT, 0184): 179 of the 185 open incidents were rated
--      none or low attention (guards on duty, staff at the gate), 6 medium. Only false alarms were
--      read back. Now the review settles every detection incident it covers: all reviewed moments
--      none/low -> resolved ("checked: normal activity"); a later medium/high moment reopens it
--      (high also makes it critical); false alarm -> dismissed, as before. Incidents an owner
--      acknowledged or closed are never changed.
--   3. An older incident policy (episodes, 2026-09) matched any camera whose purpose OR NAME
--      contains "armory" with no hours or minimum time: every person at "Armory Gate" became a
--      critical intel incident (200 open). Detection incidents (0186) plus the review now cover
--      restricted areas, so such policies are switched off on sites with detection incidents on.
--   Data: the open backlog is settled by the same rules (live: 179 resolved, 6 stay open; 200
--   superseded intel incidents resolved).

-- 1. The operations finaliser leaves detection incidents to their own 15-minute rule (0186).
create or replace function public.wl_finalize_stale_operations_incidents(p_site_id uuid, p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_count int := 0; r record; v_current uuid;
begin
  v_current := public.wl_current_site_agent(p_site_id);
  if v_current is null then return 0; end if;

  for r in
    select i.id, i.last_activity_at,
           coalesce(mr.episode_quiet_seconds,60) as quiet_seconds
      from public.operations_incidents i
      left join public.monitoring_rules mr on mr.id = i.rule_id
      join public.agents a on a.id = v_current and a.site_id = i.site_id
     where i.site_id = p_site_id
       and i.lifecycle_state in ('active','escalated')
       -- 0197: detection incidents end after 15 quiet minutes in wl_raise_detection_incidents.
       and coalesce(i.detail->>'source','') <> 'detection_rules'
       and coalesce(i.last_activity_at,i.opened_at)
           < now() - make_interval(
               secs=>coalesce(mr.episode_quiet_seconds,60))
       -- Critical truth guard: do not interpret silence as "activity ended"
       -- unless the CURRENT Agent remained observable through the entire quiet
       -- interval after the last activity. If the Agent disappeared, coverage
       -- becomes uncertain and the incident remains active until evidence returns.
       and a.last_seen_at >= coalesce(i.last_activity_at,i.opened_at)
                              + make_interval(
                                  secs=>coalesce(mr.episode_quiet_seconds,60))
       and coalesce(a.capabilities,'[]'::jsonb) ? 'operations_runtime'
     order by coalesce(i.last_activity_at,i.opened_at)
     limit least(greatest(coalesce(p_limit,100),1),500)
     for update of i skip locked
  loop
    perform public.wl_end_operations_incident(
      r.id,
      coalesce(r.last_activity_at,now()),
      30,
      'inactivity_timeout'
    );
    v_count := v_count + 1;
  end loop;

  return v_count;
end $function$;

-- 2. The review settles one detection incident from every moment that covers its detections.
create or replace function public.wl_detection_incident_settle(p_incident_id bigint)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  i operations_incidents; v_ev bigint[]; v_high boolean; v_medium boolean; v_normal boolean; v_false boolean;
  v_moments bigint[];
begin
  select * into i from operations_incidents where id = p_incident_id for update;
  if i.id is null or coalesce(i.detail->>'source','') <> 'detection_rules'
     or i.incident_type not in ('after_hours_presence','restricted_area_activity') then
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
end $$;
revoke all on function public.wl_detection_incident_settle(bigint) from public, anon, authenticated;

-- The review save (0186) now settles every detection incident its detections opened.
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
       and i.incident_type not in ('after_hours_presence','restricted_area_activity')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
    get diagnostics v_dismissed = row_count;
  elsif v_attention = 'high' then
    update operations_incidents i
       set severity = 'critical', detail = i.detail || jsonb_build_object('escalated_by_review', v_id)
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.status in ('candidate','open','acknowledged')
       and i.incident_type not in ('after_hours_presence','restricted_area_activity')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
  end if;
  -- 0197: after-hours and restricted-area incidents are settled from all of their reviewed moments.
  for r in
    select i.id from operations_incidents i
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.incident_type in ('after_hours_presence','restricted_area_activity')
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
  if p_verdict = 'real' and v_crowd is not null and coalesce(p_people,0) >= v_crowd then
    perform public.wl_detection_incident(p_site_id, v_cam, 'crowd', 'attention', 'person', v_from, v_ids);
  end if;
  return jsonb_build_object('ok', true, 'moment_id', v_id, 'detections', cardinality(v_ids),
                            'attention_item', v_attention in ('medium','high'),
                            'incidents_dismissed', v_dismissed, 'incidents_resolved', v_resolved);
end $$;
revoke all on function public.wl_review_save_moment(uuid, bigint[], text, integer, text, text, text, bigint[])
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'watchlog_reviewer') then
    grant execute on function public.wl_review_save_moment(uuid, bigint[], text, integer, text, text, text, bigint[]) to watchlog_reviewer;
  end if;
end $$;

-- Data: superseded restricted-area policies off; the open backlog settled by the same rules.
update public.incident_policies p
   set enabled = false
  from public.site_business_context bc
 where bc.site_id = p.site_id and p.enabled and p.promote_to = 'restricted_area_activity'
   and lower(coalesce(bc.notification_prefs->>'detection_incidents','')) in ('on','true');

update public.intel_incidents ii
   set status = 'resolved',
       detail_json = coalesce(ii.detail_json,'{}'::jsonb)
                     || jsonb_build_object('resolved_reason', 'superseded_by_reviewed_detection_incidents', 'resolved_by_migration', '0197')
  from public.incident_policies p
 where p.id = ii.policy_id and not p.enabled and p.promote_to = 'restricted_area_activity'
   and ii.status = 'open' and ii.incident_type = 'restricted_area_activity';

do $$
declare r record;
begin
  for r in
    select i.id from public.operations_incidents i
     where i.detail->>'source' = 'detection_rules' and i.status in ('candidate','open')
       and i.incident_type in ('after_hours_presence','restricted_area_activity')
  loop
    perform public.wl_detection_incident_settle(r.id);
  end loop;
end $$;
