-- Al-Khalid office reporting profile and reusable office-period contract.

update public.site_business_context
set reporting_prefs = jsonb_set(
  jsonb_set(coalesce(reporting_prefs,'{}'::jsonb),'{report_layout_profile}','"office_ops_v1"'::jsonb,true),
  '{office_intelligence_context}',
  '{
    "schema":"office-intelligence-context-v1",
    "purpose":"Shared office business meaning for customer AI and management reporting.",
    "working_day":{"open":"08:00","close":"19:00","days_iso":[1,2,3,4,5],"yesterday_rule":"Use the latest completed configured working day; skip weekends rather than using midnight-to-midnight yesterday.","last_7_days_rule":"Use the last 7 completed configured working days.","last_30_days_rule":"Use the last 30 calendar days and separate working-day from non-working-day activity."},
    "camera_identity":{"physical_camera_count":8,"canonical_only":true,"legacy_transport_profiles_hidden":true,"mapping_status":"needs_physical_view_reconfirmation","known_operational_areas":["Reception","Directors Office","Armory Gate","Admin Entrance"],"rule":"Do not bind a business area to a specific camera until its current physical view is visually re-confirmed. Legacy ONVIF stream-profile labels conflicted."},
    "metric_definitions":{"visible_presence":{"class":"observed","never_call":"unique people"},"opening_activity":{"class":"observed-derived","caveat":"low confidence when entrance mapping or monitoring coverage is incomplete"},"closing_activity":{"class":"observed-derived","caveat":"low confidence when entrance mapping or monitoring coverage is incomplete"},"after_hours_presence":{"class":"observed","definition":"Visible presence outside configured working hours."},"restricted_area_activity":{"class":"observed","rule":"Only report as restricted-area activity when the physical camera mapping is confirmed."},"visitor_flow":{"class":"observed-derived","rule":"Only report reception/visitor flow when reception/entrance mapping is confirmed; never call detector events unique visitors."},"monitoring_coverage":{"class":"measured","definition":"Verified recorder/camera/snapshot/analysis coverage for the report window."}},
    "report_windows":{"today":{"label":"Today","purpose":"Current operating-day status and attention."},"yesterday":{"label":"Yesterday","purpose":"Latest completed configured working-day report."},"last_7_days":{"label":"Last 7 days","purpose":"Patterns across the last 7 completed working days."},"last_30_days":{"label":"Last 30 days","purpose":"Management trend across 30 calendar days with working/non-working days separated."}},
    "response_policy":{"summary_order":["coverage and whether evidence is sufficient","security incidents and attention","opening/closing and general office activity","confirmed entrance/reception/management/restricted activity only where mapped","after-hours presence and unusual dwell","monitoring reliability and camera/mapping quality","practical evidence-based recommendations"],"never_infer":["identity","demographics","intent","employee productivity","restricted-area role from an unconfirmed camera"],"language_rules":["Lead with what management needs to know, not internal pipeline terminology.","State mapping uncertainty before role-specific conclusions.","Call detector counts activity detections, not unique people.","Treat missing monitoring as missing evidence, not zero activity.","Recommendations require repeated evidence or a confirmed configuration/health gap."]}
  }'::jsonb,
  true
),updated_at=now()
where site_id='588cb40a-3325-4d0f-8ca7-5eee7eb6e443'::uuid;

CREATE OR REPLACE FUNCTION public.wl_office_period(p_site_id uuid, p_days integer DEFAULT 7, p_working_only boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid:=public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_days integer[];
  v_cursor date;
  v_end_date date;
  v_start_date date;
  v_prev_start date;
  v_prev_end date;
  v_current jsonb:='[]'::jsonb;
  v_previous jsonb:='[]'::jsonb;
  v_d jsonb;
  v_row jsonb;
  v_count integer:=0;
  v_prev_count integer:=0;
  v_cov_sum numeric:=0;
  v_prev_cov_sum numeric:=0;
  v_observed integer:=0;
  v_prev_observed integer:=0;
  v_incidents integer:=0;
  v_prev_incidents integer:=0;
  v_critical integer:=0;
  v_prev_critical integer:=0;
  v_after integer:=0;
  v_prev_after integer:=0;
  v_activity integer:=0;
  v_prev_activity integer:=0;
  v_cov numeric;
  v_working boolean;
  v_local_now timestamp;
begin
  if p_days<2 or p_days>31 then raise exception 'p_days must be between 2 and 31' using errcode='22023'; end if;
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;
  if coalesce(v_ctx.site_type,v_site.site_type,'other')<>'office' then
    return jsonb_build_object('enabled',false,'site_type',coalesce(v_ctx.site_type,v_site.site_type,'other'));
  end if;

  v_days:=coalesce(v_ctx.working_days,array[1,2,3,4,5]);
  v_local_now:=now() at time zone coalesce(v_site.timezone,'UTC');
  if p_working_only then v_cursor:=public.wl_my_last_completed_business_date(p_site_id,now());
  else v_cursor:=v_local_now::date-1; end if;
  v_end_date:=v_cursor;

  while v_count<p_days and v_cursor>v_end_date-90 loop
    v_working:=extract(isodow from v_cursor)::integer=any(v_days);
    if (not p_working_only) or v_working then
      v_d:=public.wl_my_daily_intelligence(p_site_id,v_cursor);
      v_cov:=coalesce((v_d->'coverage'->>'coverage_ratio')::numeric,0);
      v_row:=jsonb_build_object(
        'date',v_cursor,'working_day',v_working,'coverage_ratio',v_cov,
        'incidents_total',coalesce((v_d->'attention'->>'incidents_total')::integer,0),
        'critical',coalesce((v_d->'attention'->>'critical')::integer,0),
        'warning',coalesce((v_d->'attention'->>'warning')::integer,0),
        'info',coalesce((v_d->'attention'->>'info')::integer,0),
        'after_hours_count',coalesce((v_d->'after_hours'->>'count')::integer,0),
        'activity_detections',coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0),
        'peak_activity_hour',v_d->'office'->'peak_hour'->>'hour',
        'peak_activity_events',coalesce((v_d->'office'->'peak_hour'->>'count')::integer,0),
        'opening_at',v_d->'day_boundaries'->>'opening_at',
        'closing_at',v_d->'day_boundaries'->>'closing_at',
        'boundary_confidence',nullif(v_d->'day_boundaries'->>'confidence','')::numeric,
        'partial_day',coalesce((v_d->'meta'->>'partial_day')::boolean,false)
      );
      v_current:=jsonb_build_array(v_row)||v_current;
      v_count:=v_count+1;
      if v_count=1 then v_start_date:=v_cursor; else v_start_date:=least(v_start_date,v_cursor); end if;
      v_cov_sum:=v_cov_sum+v_cov;
      if v_cov>0 then v_observed:=v_observed+1; end if;
      v_incidents:=v_incidents+coalesce((v_d->'attention'->>'incidents_total')::integer,0);
      v_critical:=v_critical+coalesce((v_d->'attention'->>'critical')::integer,0);
      v_after:=v_after+coalesce((v_d->'after_hours'->>'count')::integer,0);
      v_activity:=v_activity+coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0);
    end if;
    v_cursor:=v_cursor-1;
  end loop;

  v_prev_end:=v_cursor;
  while v_prev_count<p_days and v_cursor>v_prev_end-90 loop
    v_working:=extract(isodow from v_cursor)::integer=any(v_days);
    if (not p_working_only) or v_working then
      v_d:=public.wl_my_daily_intelligence(p_site_id,v_cursor);
      v_cov:=coalesce((v_d->'coverage'->>'coverage_ratio')::numeric,0);
      v_row:=jsonb_build_object(
        'date',v_cursor,'working_day',v_working,'coverage_ratio',v_cov,
        'incidents_total',coalesce((v_d->'attention'->>'incidents_total')::integer,0),
        'critical',coalesce((v_d->'attention'->>'critical')::integer,0),
        'after_hours_count',coalesce((v_d->'after_hours'->>'count')::integer,0),
        'activity_detections',coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0)
      );
      v_previous:=jsonb_build_array(v_row)||v_previous;
      v_prev_count:=v_prev_count+1;
      if v_prev_count=1 then v_prev_start:=v_cursor; else v_prev_start:=least(v_prev_start,v_cursor); end if;
      v_prev_cov_sum:=v_prev_cov_sum+v_cov;
      if v_cov>0 then v_prev_observed:=v_prev_observed+1; end if;
      v_prev_incidents:=v_prev_incidents+coalesce((v_d->'attention'->>'incidents_total')::integer,0);
      v_prev_critical:=v_prev_critical+coalesce((v_d->'attention'->>'critical')::integer,0);
      v_prev_after:=v_prev_after+coalesce((v_d->'after_hours'->>'count')::integer,0);
      v_prev_activity:=v_prev_activity+coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0);
    end if;
    v_cursor:=v_cursor-1;
  end loop;

  return jsonb_build_object(
    'enabled',true,'schema','office-period-v1',
    'window_type',case when p_working_only then 'completed_working_days' else 'completed_calendar_days' end,
    'period',jsonb_build_object('start_date',v_start_date,'end_date',v_end_date,'previous_start_date',v_prev_start,'previous_end_date',v_prev_end),
    'summary',jsonb_build_object('days',v_count,'observed_days',v_observed,'avg_coverage_ratio',case when v_count=0 then null else round(v_cov_sum/v_count,3) end,'incidents_total',v_incidents,'critical_total',v_critical,'after_hours_total',v_after,'activity_detections',v_activity),
    'previous_period',jsonb_build_object('days',v_prev_count,'observed_days',v_prev_observed,'avg_coverage_ratio',case when v_prev_count=0 then null else round(v_prev_cov_sum/v_prev_count,3) end,'incidents_total',v_prev_incidents,'critical_total',v_prev_critical,'after_hours_total',v_prev_after,'activity_detections',v_prev_activity),
    'comparison',jsonb_build_object('coverage_delta_points',case when v_count=0 or v_prev_count=0 then null else round(100*((v_cov_sum/v_count)-(v_prev_cov_sum/v_prev_count)),1) end,'incidents_delta',v_incidents-v_prev_incidents,'critical_delta',v_critical-v_prev_critical,'after_hours_delta',v_after-v_prev_after,'activity_detections_delta',v_activity-v_prev_activity),
    'daily',v_current,
    'measurement_notes',jsonb_build_array('Activity detections are camera detections, not unique people.','Missing monitoring coverage is missing evidence, not zero office activity.','Role-specific office conclusions require confirmed physical camera mapping.','Opening/closing times may be low-confidence when entrance mapping or coverage is incomplete.')
  );
end $function$;

revoke execute on function public.wl_office_period(uuid,integer,boolean) from public,anon;
grant execute on function public.wl_office_period(uuid,integer,boolean) to authenticated,service_role;
