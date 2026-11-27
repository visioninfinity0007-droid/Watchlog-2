-- Freeze governed measurements in the original report transaction. Existing completed reports are unchanged.
CREATE FUNCTION public.wl_report_business_measurements(p_site_id uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); o jsonb; m jsonb; r jsonb; c jsonb; kind text;
 rows jsonb:='[]'::jsonb; item jsonb; peak numeric; n int; sessions numeric; sample numeric;
 metric record; metric_value numeric;
BEGIN
 SELECT coalesce(b.site_type,s.site_type,'other') INTO kind FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id WHERE s.id=p_site_id AND s.tenant_id=t;
 o:=wl_my_room_occupancy_v2(p_site_id,p_date);
 IF o->>'schema' IS DISTINCT FROM 'room-occupancy-v2' OR o->>'site_id' IS DISTINCT FROM p_site_id::text OR o->>'date' IS DISTINCT FROM p_date::text THEN RAISE EXCEPTION 'Report measurement scope mismatch';END IF;
 c:=wl_my_business_day_monitoring_v2(p_site_id,p_date);
 FOR item IN SELECT j.value FROM jsonb_array_elements(o->'rooms') j LOOP
  SELECT max((h.value->>'max')::numeric),count(*) INTO peak,n FROM jsonb_each(item->'hours') h WHERE jsonb_typeof(h.value->'max')='number' AND (h.value->>'max')::numeric>=0;
  IF n>0 THEN rows:=rows||jsonb_build_array(jsonb_build_object('key','view_peak:'||(item->>'camera_id'),'label','Peak people seen at once - '||(item->>'room'),'value',peak,'unit','people in one view','denominator',n,'denominator_unit','confirmed hours'));END IF;
 END LOOP;
 FOR item IN SELECT j.value FROM jsonb_array_elements(o->'metrics') j LOOP
  IF item->>'key' IN ('people_entered','people_left') AND jsonb_typeof(item->'total')='number' AND (item->>'confirmed_hours')::int>0 THEN
   rows:=rows||jsonb_build_array(jsonb_build_object('key',item->>'key','label',CASE WHEN item->>'key'='people_entered' THEN 'Confirmed entry movements' ELSE 'Confirmed exit movements' END,'value',item->'total','unit','movements','denominator',item->'confirmed_hours','denominator_unit','confirmed hours'));
  END IF;
 END LOOP;
 IF kind='restaurant' THEN
  r:=wl_restaurant_business_day_v2(p_site_id,p_date);m:=r->'metrics';
  IF r->>'schema'='restaurant-business-day-v2' AND r->>'calendar_contract'='business-day-v2' AND r->>'site_id'=p_site_id::text AND r->>'service_date'=p_date::text AND r#>>'{reconciliation,ready}'='true' AND jsonb_typeof(m->'session_sample_size')='number' AND jsonb_typeof(m->'estimated_table_sessions')='number' THEN
   sessions:=(m->>'session_sample_size')::numeric;
   IF sessions>0 AND sessions=trunc(sessions) AND sessions=(m->>'estimated_table_sessions')::numeric THEN
    FOR metric IN SELECT * FROM (VALUES ('estimated_covers','Estimated dining covers','covers','cover_sample_sessions'),('estimated_table_sessions','Estimated table sessions','sessions','session_sample_size'),('average_party_size','Average visible party size','people per party','party_size_sample_sessions'),('median_time_to_first_service_minutes','Median time to first visible service','minutes','first_service_sample_sessions'),('median_time_to_first_served_items_minutes','Median time to visible served items','minutes','served_items_time_sample_sessions'),('median_minimum_observed_dwell_minutes','Median minimum observed dwell','minutes','dwell_sample_sessions')) AS v(k,label,unit,den) LOOP
     IF jsonb_typeof(m->metric.k)='number' AND jsonb_typeof(m->metric.den)='number' THEN
      metric_value:=(m->>metric.k)::numeric;sample:=(m->>metric.den)::numeric;
      IF sample>0 AND sample=trunc(sample) AND sample<=sessions AND metric_value>=0 AND (metric.k<>'estimated_covers' OR (metric_value>=sample AND metric_value=trunc(metric_value))) THEN
       rows:=rows||jsonb_build_array(jsonb_build_object('key',metric.k,'label',metric.label,'value',metric_value,'unit',metric.unit,'denominator',sample,'denominator_unit','qualifying sessions'));
      END IF;
     END IF;
    END LOOP;
   END IF;
  END IF;
 END IF;
 RETURN jsonb_build_object('schema','business-measurements-v1','site_id',p_site_id,'date',p_date,'site_type',kind,'window',o->'window','measurements',rows,'coverage',c->'coverage','note','Figures describe represented observations only; not unique people, attendance or complete site totals. Missing measurements are unknown.');
END $$;
REVOKE ALL ON FUNCTION public.wl_report_business_measurements(uuid,date) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_report_business_measurements(uuid,date) TO service_role;

CREATE OR REPLACE FUNCTION public.wl_generate_daily_report(p_site_id uuid, p_date date DEFAULT NULL::date, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $$
declare
  v_site public.sites;
  v_ctx public.site_business_context;
  v_is_restaurant boolean;
  v_local_now timestamp;
  v_date date;
  v_existing uuid;
  v_payload jsonb;
  v_inf text;
  v_id uuid;
  v_rev int;
begin
  select * into v_site from public.sites where id=p_site_id;
  if v_site.id is null then raise exception 'no such site' using errcode='22023'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id;
  v_is_restaurant:=coalesce(v_ctx.site_type,v_site.site_type,'other')='restaurant';
  v_local_now:=now() at time zone v_site.timezone;

  if p_date is not null then
    v_date:=p_date;
  elsif v_is_restaurant
    and coalesce(v_ctx.overnight,false)
    and v_ctx.open_time is not null
    and v_ctx.close_time is not null
    and v_ctx.close_time<=v_ctx.open_time
    and v_local_now::time<v_ctx.open_time then
      v_date:=v_local_now::date-1;
  else
    v_date:=v_local_now::date;
  end if;

  PERFORM public.wl_assert_my_site(p_site_id);
  -- Serialize report generation so two concurrent workers do not rewrite the same completed revision.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text||':'||v_date::text,250));

  -- 0177: a snapshot saved while its day was still in progress (meta.partial_day) is not final.
  -- It is rebuilt on the next request instead of being frozen as the day's report.
  select id into v_existing
    from public.report_snapshots
   where site_id=p_site_id and report_date=v_date
     and not coalesce((payload->'meta'->>'partial_day')::boolean,false);
  if v_existing is not null and not p_force then
    return (select jsonb_build_object(
      'report_id',id,'frozen',true,'revision',revision,
      'generated_at',generated_at,'payload',payload)
      from public.report_snapshots where id=v_existing);
  end if;

  v_payload:=public.wl_daily_intelligence(p_site_id,v_date,true);
  -- 0223: the day's alerts counted once (raised / open / checked and closed), the same as every page.
  v_payload:=v_payload||jsonb_build_object('alerts',public.wl_site_alert_counts(p_site_id,v_date));
  if v_is_restaurant then
    v_payload:=v_payload||jsonb_build_object(
      'restaurant',public.wl_restaurant_day(p_site_id,v_date)
    );
  end if;

  v_payload:=v_payload||jsonb_build_object('business_measurements',public.wl_report_business_measurements(p_site_id,v_date));

  select version into v_inf
    from public.inference_config
   where site_id=p_site_id or site_id is null
   order by (site_id is not null) desc
   limit 1;

  insert into public.report_snapshots(
    tenant_id,site_id,report_date,payload,payload_schema,versions,coverage_ratio
  )
  values(
    v_site.tenant_id,p_site_id,v_date,v_payload,v_payload->>'schema',
    jsonb_build_object(
      'inference',coalesce(v_inf,'inference-v1'),
      'journeys','topology-v2',
      'day_state','state-machine-v1',
      'intelligence',v_payload->>'schema',
      'business_measurements','business-measurements-v1',
      'restaurant',case when v_is_restaurant then 'restaurant-day-v3' else null end
    ),
    (v_payload->'coverage'->>'coverage_ratio')::numeric
  )
  on conflict(site_id,report_date) do update
     set payload=excluded.payload,
         payload_schema=excluded.payload_schema,
         versions=excluded.versions,
         coverage_ratio=excluded.coverage_ratio,
         generated_at=now(),
         revision=public.report_snapshots.revision+1,
         delivery_status='pending',
         pdf_sha256=null,
         pdf_bytes=null
  returning id,revision into v_id,v_rev;

  return jsonb_build_object(
    'report_id',v_id,'frozen',false,'revision',v_rev,
    'generated_at',now(),'payload',v_payload
  );
end $$;
REVOKE ALL ON FUNCTION public.wl_generate_daily_report(uuid,date,boolean) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_generate_daily_report(uuid,date,boolean) TO service_role;
