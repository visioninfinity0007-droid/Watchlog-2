-- Additive restaurant/calendar contract; retain the legacy RPC and historical payloads.
-- 0249 candidate follows reserved local work 0246/0247 and CRM 0248; verify numbering
-- and live ledger before consolidation. No production migration implied.
CREATE FUNCTION public.wl_restaurant_business_day_v2(p_site_id uuid,p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=public.wl_assert_my_site(p_site_id); typ text; cal jsonb; legacy jsonb; m jsonb; d date; reason text;
BEGIN
 SELECT coalesce(b.site_type,s.site_type,'other') INTO typ
 FROM public.sites s LEFT JOIN public.site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id
 WHERE s.id=p_site_id AND s.tenant_id=t;
 IF typ IS DISTINCT FROM 'restaurant' THEN RETURN jsonb_build_object('enabled',false,'site_type',typ);END IF;
 cal:=public.wl_my_business_day_v2(p_site_id,p_date);
 d:=(cal->>'date')::date;
 -- The existing session estimator evaluates one continuous window. Do not silently
 -- combine split shifts, historical configuration mismatches, closed days or future days.
 IF cal->>'state' IS DISTINCT FROM 'scheduled' THEN
   reason:='A confirmed operating day is required for dining estimates.';
 ELSIF jsonb_array_length(coalesce(cal->'windows','[]'::jsonb))<>1 THEN
   reason:='Dining estimates for split operating intervals are not validated yet.';
 ELSIF cal->>'phase'='upcoming' THEN
   reason:='This service period has not started.';
 ELSE
   legacy:=public.wl_restaurant_business_day(p_site_id,d);
   IF legacy->>'schema' IS DISTINCT FROM 'restaurant-business-day-v1'
      OR legacy->>'enabled' IS DISTINCT FROM 'true'
      OR legacy->>'service_date' IS DISTINCT FROM d::text
      OR (legacy#>>'{window,start}')::timestamptz IS DISTINCT FROM (cal->>'from')::timestamptz
      OR (legacy#>>'{window,end}')::timestamptz IS DISTINCT FROM (cal->>'to')::timestamptz THEN
     reason:='Dining estimates do not yet match this approved operating interval.';
   END IF;
 END IF;
 IF reason IS NOT NULL THEN
   RETURN jsonb_build_object('enabled',true,'schema','restaurant-business-day-v2','site_id',p_site_id,
     'service_date',d,'timezone',cal->>'timezone','calendar_complete',coalesce((cal->>'complete')::boolean,false),
     'cover_scope','represented_period','window',jsonb_build_object('start',cal->'from','end',cal->'to'),
     'reconciliation',jsonb_build_object('ready',false,'reason',reason),'metrics','{}'::jsonb);
 END IF;
 m:=coalesce(legacy->'metrics','{}'::jsonb);
 IF legacy#>>'{reconciliation,ready}' IS DISTINCT FROM 'true'
    OR coalesce((m->>'session_sample_size')::integer,0)<=0
    OR coalesce((m->>'estimated_table_sessions')::integer,0)<=0 THEN
   -- Mapping without measured sessions is not a confirmed zero-demand result.
   m:=jsonb_build_object('session_sample_size',0,'cover_sample_sessions',0,
       'estimated_table_sessions',null,'estimated_covers',null,'average_party_size',null,
       'party_size_mix',null,'largest_visible_party',null,'served_sessions',null,'served_session_rate_pct',null,
       'median_time_to_first_service_minutes',null,'median_time_to_first_served_items_minutes',null,
       'median_minimum_observed_dwell_minutes',null,'session_starts_by_period','[]'::jsonb,'table_turnover','[]'::jsonb);
 ELSE
   IF coalesce((m->>'cover_sample_sessions')::integer,0)<=0 OR coalesce((m->>'estimated_covers')::integer,0)<=0 THEN
     m:=m||jsonb_build_object('estimated_covers',null,'average_party_size',null,'party_size_mix',null,'largest_visible_party',null,'cover_sample_sessions',0,'party_size_sample_sessions',0);
   END IF;
   IF coalesce((m->>'served_rate_sample_sessions')::integer,0)<=0 THEN
     m:=m||jsonb_build_object('served_sessions',null,'served_session_rate_pct',null);
   END IF;
 END IF;
 -- Monitoring coverage alone does not prove every dining table was continuously
 -- represented; do not upgrade partial observations to a complete demand estimate.
 RETURN legacy||jsonb_build_object('schema','restaurant-business-day-v2','site_id',p_site_id,
   'calendar_complete',coalesce((cal->>'complete')::boolean,false),'calendar_contract','business-day-v2',
   'cover_scope','represented_period','metrics',m,
   'measurement_notes',jsonb_build_array(
   'Dining figures describe qualifying sessions in the represented period, not unique customers or POS sales.',
   'The approved operating window and table mapping must match. Missing measurements are unknown.',
   'Monitoring coverage is not proof of complete dining counts.'));
END $$;
REVOKE ALL ON FUNCTION public.wl_restaurant_business_day_v2(uuid,date) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_restaurant_business_day_v2(uuid,date) TO authenticated,service_role;

create function public.wl_restaurant_business_period_v2(
  p_site_id uuid,
  p_days integer,
  p_end_date date default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_tenant uuid := public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_end_date date;
  v_start_date date;
  v_date date;
  v_day jsonb;
  v_calendar jsonb;
  v_selected jsonb;
  v_selected_count integer := 0;
  v_cover_days integer := 0;
  v_days jsonb := '[]'::jsonb;
  v_first_service_samples jsonb := '[]'::jsonb;
  v_food_samples jsonb := '[]'::jsonb;
  v_dwell_samples jsonb := '[]'::jsonb;
  v_reconciled integer := 0;
  v_total_covers integer := 0;
  v_total_sessions integer := 0;
  v_cover_samples integer := 0;
  v_party_one integer := 0;
  v_party_two integer := 0;
  v_party_three_four integer := 0;
  v_party_five_plus integer := 0;
  v_summary jsonb;
begin
  if p_days is null or p_days not in (7,30) then
    raise exception 'choose 7 or 30 completed service days' using errcode='22023';
  end if;

  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;
  if coalesce(v_ctx.site_type,v_site.site_type,'other')<>'restaurant' then
    return jsonb_build_object('enabled',false,'site_type',coalesce(v_ctx.site_type,v_site.site_type,'other'));
  end if;

  -- Only the effective-dated operating calendar selects dates. Never manufacture calendar days.
  v_calendar:=public.wl_my_business_dates_v2(p_site_id,p_days,p_end_date);
  v_selected:=coalesce(v_calendar->'days','[]'::jsonb);
  v_selected_count:=jsonb_array_length(v_selected);
  v_start_date:=(v_selected->0->>'date')::date;
  v_end_date:=(v_selected->-1->>'date')::date;

  for v_date in select (x->>'date')::date from jsonb_array_elements(v_selected) x order by (x->>'date')::date loop
    v_day:=public.wl_restaurant_business_day_v2(p_site_id,v_date);

    if v_day->>'schema'='restaurant-business-day-v2'
       and v_day->>'site_id'=p_site_id::text
       and v_day->>'calendar_complete'='true'
       and v_day->'reconciliation'->>'ready'='true'
       and coalesce((v_day->'metrics'->>'session_sample_size')::integer,0)>0
       and coalesce((v_day->'metrics'->>'estimated_table_sessions')::integer,0)>0 then
      v_reconciled:=v_reconciled+1;
      v_total_sessions:=v_total_sessions+(v_day->'metrics'->>'estimated_table_sessions')::integer;
      -- Covers have their own denominator. Mapping readiness or sessions without a
      -- qualifying party count are not zero-demand days.
      if coalesce((v_day->'metrics'->>'cover_sample_sessions')::integer,0)>0
         and (v_day->'metrics'->>'estimated_covers')::integer>0 then
        v_cover_days:=v_cover_days+1;
        v_total_covers:=v_total_covers+(v_day->'metrics'->>'estimated_covers')::integer;
        v_cover_samples:=v_cover_samples+(v_day->'metrics'->>'cover_sample_sessions')::integer;
      end if;
      v_party_one:=v_party_one+coalesce((v_day->'metrics'->'party_size_mix'->>'one_person')::integer,0);
      v_party_two:=v_party_two+coalesce((v_day->'metrics'->'party_size_mix'->>'two_people')::integer,0);
      v_party_three_four:=v_party_three_four+coalesce((v_day->'metrics'->'party_size_mix'->>'three_to_four')::integer,0);
      v_party_five_plus:=v_party_five_plus+coalesce((v_day->'metrics'->'party_size_mix'->>'five_plus')::integer,0);
      v_first_service_samples:=v_first_service_samples||coalesce(v_day->'metrics'->'samples'->'first_service_minutes','[]'::jsonb);
      v_food_samples:=v_food_samples||coalesce(v_day->'metrics'->'samples'->'served_items_minutes','[]'::jsonb);
      v_dwell_samples:=v_dwell_samples||coalesce(v_day->'metrics'->'samples'->'minimum_dwell_minutes','[]'::jsonb);
    end if;

    v_days:=v_days||jsonb_build_array(jsonb_build_object(
      'service_date',v_date,
      'reconciliation_ready',coalesce((v_day->'reconciliation'->>'ready')::boolean,false),
      'calendar_complete',v_day->'calendar_complete',
      'session_sample_size',v_day->'metrics'->'session_sample_size',
      'cover_sample_sessions',v_day->'metrics'->'cover_sample_sessions',
      'cover_scope',v_day->>'cover_scope',
      'estimated_covers',v_day->'metrics'->'estimated_covers',
      'table_sessions',v_day->'metrics'->'estimated_table_sessions',
      'average_party_size',v_day->'metrics'->'average_party_size',
      'party_size_mix',v_day->'metrics'->'party_size_mix',
      'median_time_to_first_service_minutes',v_day->'metrics'->'median_time_to_first_service_minutes',
      'first_service_sample_sessions',v_day->'metrics'->'first_service_sample_sessions',
      'coverage_ratio',case when v_day->'coverage'->>'known'='false' then null else coalesce(v_day->'coverage'->'coverage_ratio',v_day->'coverage'->'classes'->'total_coverage_ratio') end
    ));

  end loop;

  select jsonb_build_object(
    'reconciled_service_days',v_reconciled,
    'cover_service_days',v_cover_days,
    'total_estimated_covers',case when v_cover_days=0 then null else v_total_covers end,
    'avg_estimated_covers_per_qualified_day',case when v_cover_days=0 then null else round(v_total_covers::numeric/v_cover_days,1) end,
    'total_table_sessions',case when v_reconciled=0 then null else v_total_sessions end,
    'avg_table_sessions_per_reconciled_day',case when v_reconciled=0 then null else round(v_total_sessions::numeric/v_reconciled,1) end,
    'average_party_size',case when v_cover_samples=0 then null else round(v_total_covers::numeric/v_cover_samples,1) end,
    'party_size_sample_sessions',v_cover_samples,
    'party_size_mix',jsonb_build_object(
      'one_person',v_party_one,
      'two_people',v_party_two,
      'three_to_four',v_party_three_four,
      'five_plus',v_party_five_plus
    ),
    'median_time_to_first_service_minutes',(
      select round((percentile_cont(0.5) within group(order by value::text::numeric))::numeric,1)
      from jsonb_array_elements(v_first_service_samples)
    ),
    'first_service_sample_sessions',jsonb_array_length(v_first_service_samples),
    'median_time_to_first_served_items_minutes',(
      select round((percentile_cont(0.5) within group(order by value::text::numeric))::numeric,1)
      from jsonb_array_elements(v_food_samples)
    ),
    'served_items_time_sample_sessions',jsonb_array_length(v_food_samples),
    'median_minimum_observed_dwell_minutes',(
      select round((percentile_cont(0.5) within group(order by value::text::numeric))::numeric,1)
      from jsonb_array_elements(v_dwell_samples)
    ),
    'dwell_sample_sessions',jsonb_array_length(v_dwell_samples)
  ) into v_summary;

  return jsonb_build_object(
    'enabled',true,
    'schema','restaurant-business-period-v2',
    'site_id',p_site_id,
    'calendar_contract','business-dates-v2',
    'selected_service_days',v_selected_count,
    'days',p_days,
    'timezone',v_site.timezone,
    'period',jsonb_build_object('start_service_date',v_start_date,'end_service_date',v_end_date),
    'summary',v_summary,
    'daily',v_days,
    'measurement_notes',jsonb_build_array(
      'Only completed configured service dates with qualifying physical-table sessions contribute. Covers use their own qualifying-day and session denominators.',
      'Figures describe represented activity, not a modeled whole-service-day total. Comparability across unequal coverage is not assumed.',
      'Missing or unreconciled days are unknown and are never treated as zero demand.',
      'Appearance-derived customer demographics are not produced.'
    )
  );
end
$function$;

revoke all on function public.wl_restaurant_business_period_v2(uuid,integer,date) from public,anon,authenticated,service_role;
grant execute on function public.wl_restaurant_business_period_v2(uuid,integer,date) to authenticated,service_role;

