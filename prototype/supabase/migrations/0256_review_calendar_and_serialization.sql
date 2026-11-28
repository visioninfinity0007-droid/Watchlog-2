-- Scoped adapter to the approved calendar. Keep access restricted to the reviewer.
CREATE FUNCTION public.wl_review_calendar(p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); selected jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  selected:=wl_my_business_dates_v2(p_site_id,1,NULL);
  RETURN jsonb_build_object('current',wl_my_business_day_v2(p_site_id,NULL),
    'last_completed',selected->'days'->0,'schedule_configured',selected->'schedule_configured');
END $$;
REVOKE ALL ON FUNCTION public.wl_review_calendar(uuid) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_calendar(uuid) TO watchlog_reviewer;

-- Serialize overlapping review writes per site before checking existing IDs.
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
  perform pg_advisory_xact_lock(hashtextextended(p_site_id::text, 255));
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
