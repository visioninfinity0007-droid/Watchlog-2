-- Bounded, tenant-scoped period comparison of already saved daily reports.
-- No raw event reads, no sums of peaks, no inference of continuous coverage.
CREATE FUNCTION public.wl_my_saved_report_period(p_site uuid,p_days integer DEFAULT 7,p_end date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site); tz text; last_date date; d date; cal jsonb; finish timestamptz;
 r report_snapshots; b jsonb; rows jsonb; days jsonb:='[]'; state text; n int:=0; qualified int:=0; complete int:=0;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (7,30) THEN RAISE EXCEPTION 'Invalid period' USING errcode='22023'; END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site AND tenant_id=t;
 last_date:=coalesce(p_end,(now() AT TIME ZONE tz)::date-1);
 IF last_date>=(now() AT TIME ZONE tz)::date THEN RAISE EXCEPTION 'Completed dates only' USING errcode='22023'; END IF;
 FOR i IN 0..p_days-1 LOOP
  d:=last_date-i; cal:=wl_calendar_day_checked(t,p_site,d);
  finish:=NULL;
  IF cal->>'state'='scheduled' THEN SELECT max((w->>'to')::timestamptz) INTO finish FROM jsonb_array_elements(cal->'windows') w; END IF;
  SELECT * INTO r FROM report_snapshots WHERE tenant_id=t AND site_id=p_site AND report_date=d;
  rows:='[]'; b:=r.payload->'business_measurements';
  state:=CASE WHEN r.id IS NULL THEN 'missing' WHEN r.payload#>>'{meta,partial_day}'='true' THEN 'provisional' ELSE 'unqualified' END;
  IF r.id IS NOT NULL THEN n:=n+1; END IF;
  IF cal->>'state'='scheduled' AND finish IS NOT NULL AND finish<=now() THEN complete:=complete+1; END IF;
  IF r.id IS NOT NULL AND b->>'schema'='business-measurements-v1' AND b->>'site_id'=p_site::text AND b->>'date'=d::text
   AND r.payload#>>'{meta,date}'=d::text AND coalesce(r.payload#>>'{meta,site_id}',p_site::text)=p_site::text
   AND jsonb_typeof(b->'measurements')='array' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('key',v->>'key','label',v->>'label','unit',v->>'unit','value',v->'value','denominator',v->'denominator','denominator_unit',v->>'denominator_unit') ORDER BY ord),'[]')
   INTO rows FROM jsonb_array_elements(b->'measurements') WITH ORDINALITY AS x(v,ord)
   WHERE jsonb_typeof(v->'value')='number' AND jsonb_typeof(v->'denominator')='number'
    AND CASE WHEN jsonb_typeof(v->'value')='number' AND jsonb_typeof(v->'denominator')='number' THEN
      (v->>'value')::numeric BETWEEN 0 AND 9007199254740991 AND (v->>'denominator')::numeric BETWEEN 1 AND 9007199254740991
      AND (v->>'denominator')::numeric=trunc((v->>'denominator')::numeric) ELSE false END
    AND nullif(v->>'label','') IS NOT NULL AND nullif(v->>'unit','') IS NOT NULL AND nullif(v->>'denominator_unit','') IS NOT NULL;
   IF jsonb_array_length(rows)>0 THEN
    qualified:=qualified+1;
    state:=CASE WHEN state='provisional' OR r.payload#>>'{review_completeness,status}' IS DISTINCT FROM 'reviewed' OR cal->>'state' IS DISTINCT FROM 'scheduled' OR finish IS NULL OR finish>now() THEN 'provisional' ELSE 'reviewed' END;
   END IF;
  END IF;
  days:=days||jsonb_build_array(jsonb_build_object('date',d,'calendar_state',cal->>'state','status',state,'report_id',r.id,'revision',r.revision,'measurements',rows));
 END LOOP;
 RETURN jsonb_build_object('schema','saved-report-period-v1','site_id',p_site,'end_date',last_date,'days_requested',p_days,'saved_days',n,'qualified_days',qualified,'completed_scheduled_days',complete,'days',days);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_saved_report_period(uuid,integer,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_my_saved_report_period(uuid,integer,date) TO authenticated;
