-- Expose only enabled, scoped configuration, not an assertion that all registry metrics are ready.
CREATE OR REPLACE FUNCTION public.wl_review_manifest(p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); result jsonb;
BEGIN
  SELECT jsonb_build_object('site_id',s.id,'tenant_id',t,'business_type',b.site_type,'analytics_config_version',s.analytics_config_version,
    'cameras',coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',c.id,'camera',c.name,'channel',c.channel,'purpose',c.purpose,'analytics_enabled',c.analytics_enabled) ORDER BY c.channel)
      FROM cameras c WHERE c.site_id=s.id AND c.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)),'[]'::jsonb),
    'custom_metrics',coalesce((SELECT jsonb_agg(jsonb_build_object('key',m.key,'label',m.label,'instruction',m.instruction,
      'camera_ids',coalesce((SELECT jsonb_agg(c.id ORDER BY c.channel) FROM cameras c
        WHERE c.id=ANY(m.camera_ids) AND c.site_id=s.id AND c.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)),'[]'::jsonb),
      'qualification','configured_not_yet_measured') ORDER BY m.key)
      FROM site_review_metrics m WHERE m.site_id=s.id AND m.tenant_id=t AND m.active),'[]'::jsonb),
    'active_monitoring_rules',coalesce((SELECT jsonb_agg(jsonb_build_object('rule_id',m.id,'camera_id',m.camera_id,
      'rule_type',m.rule_type,'name',m.name,'schedule_id',m.schedule_id,'configuration_version',m.config_version,
      'qualification','configured; use authoritative analytic events, not inferred still counts') ORDER BY m.id)
      FROM monitoring_rules m JOIN cameras c ON c.id=m.camera_id AND c.site_id=m.site_id AND c.tenant_id=m.tenant_id
      LEFT JOIN monitoring_schedules ms ON ms.id=m.schedule_id AND ms.site_id=m.site_id AND ms.tenant_id=m.tenant_id
      WHERE m.site_id=s.id AND m.tenant_id=t AND m.enabled AND c.is_configured AND c.analytics_enabled
      AND NOT coalesce(c.image_review_excluded,false) AND (m.schedule_id IS NULL OR ms.enabled)),'[]'::jsonb),
    'restaurant',CASE WHEN b.site_type='restaurant' THEN jsonb_build_object(
      'camera_profiles',coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',cp.camera_id,'role',cp.analytics_role,
       'sampling_mode',cp.sampling_mode,'target_interval_seconds',cp.interval_seconds) ORDER BY cp.camera_id)
       FROM restaurant_camera_profiles cp JOIN cameras c ON c.id=cp.camera_id AND c.site_id=cp.site_id AND c.tenant_id=cp.tenant_id
       WHERE cp.site_id=s.id AND cp.tenant_id=t AND cp.enabled AND c.is_configured AND c.analytics_enabled
         AND NOT coalesce(c.image_review_excluded,false)),'[]'::jsonb),
      'table_anchors',coalesce((SELECT jsonb_agg(jsonb_build_object('table_id',rt.id,'camera_id',rt.camera_id,
        'table_key',rt.table_key,'physical_table_key',rt.physical_table_key,'metrics_primary',rt.metrics_primary,
        'can_combine',rt.can_combine) ORDER BY rt.camera_id,rt.table_key)
       FROM restaurant_tables rt JOIN restaurant_camera_profiles cp ON cp.camera_id=rt.camera_id AND cp.site_id=rt.site_id AND cp.tenant_id=rt.tenant_id
       JOIN cameras c ON c.id=rt.camera_id AND c.site_id=rt.site_id AND c.tenant_id=rt.tenant_id
       WHERE rt.site_id=s.id AND rt.tenant_id=t AND rt.active AND cp.enabled AND cp.analytics_role='dining_floor'
        AND c.is_configured AND c.analytics_enabled AND NOT coalesce(c.image_review_excluded,false)),'[]'::jsonb),
      'qualification','calibration is not measured readiness; use qualified wl_restaurant_business_day_v2 reconciled metrics, never sum interval table peaks')
      ELSE NULL END,
    'privacy','aggregate visible counts only; no identity or appearance-derived demographics',
    'registry_policy','registry entry does not establish site readiness')
  INTO result FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=t WHERE s.id=p_site_id AND s.tenant_id=t;
  RETURN result;
END $$;

-- Aggregate non-overlapping, qualified interval observations by camera within approved business windows.
-- These are view-specific sample measurements, not continuous or unique-person counts.
CREATE FUNCTION public.wl_review_interval_business_measurements(p_site_id uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); cal jsonb; result jsonb;
BEGIN
 cal:=wl_my_business_day_v2(p_site_id,p_date);
 IF cal->>'state' IS DISTINCT FROM 'scheduled' THEN RETURN '[]'::jsonb;END IF;
 WITH samples AS (
  SELECT (o->>'camera_id')::uuid cam,r.interval_start,(o->>'people_max')::numeric peak,
   (o->>'people_avg')::numeric avg_people,(o->>'sample_count')::int n
  FROM review_intervals r CROSS JOIN LATERAL jsonb_array_elements(r.observations) o
  JOIN cameras c ON c.id=(o->>'camera_id')::uuid AND c.site_id=p_site_id AND c.tenant_id=t
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
  WHERE r.site_id=p_site_id AND r.tenant_id=t AND r.business_date=p_date
   AND r.status IN('complete','partial') AND r.reviewed_at IS NOT NULL
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w
    WHERE r.interval_start >= (w->>'from')::timestamptz AND r.interval_start+interval '15 minutes' <= (w->>'to')::timestamptz)
 ), grouped AS (
  SELECT cam,max(peak) peak,sum(avg_people*n)/nullif(sum(n),0) weighted_avg,sum(n) n,count(*) intervals
  FROM samples WHERE n>0 GROUP BY cam
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',cam,'label',wl_camera_label(cam),
  'peak',peak,'sample_average',round(weighted_avg,2),'sample_count',n,'intervals',intervals) ORDER BY cam),'[]') INTO result FROM grouped;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_review_interval_business_measurements(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE OR REPLACE FUNCTION public.wl_report_business_measurements(p_site_id uuid,p_date date)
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
 FOR item IN SELECT j.value FROM jsonb_array_elements(wl_review_interval_business_measurements(p_site_id,p_date)) j LOOP
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(rows) q WHERE q->>'key'='view_peak:'||(item->>'camera_id')) THEN
   rows:=rows||jsonb_build_array(jsonb_build_object('key','view_peak:'||(item->>'camera_id'),
    'label','Peak people seen at once - '||(item->>'label'),'value',item->'peak','unit','people in one view',
    'denominator',item->'sample_count','denominator_unit','qualified camera observations'));
  END IF;
  rows:=rows||jsonb_build_array(jsonb_build_object('key','view_sample_avg:'||(item->>'camera_id'),
    'label','Average people in observed views - '||(item->>'label'),'value',item->'sample_average','unit','people in one view',
    'denominator',item->'sample_count','denominator_unit','qualified camera observations'));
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
