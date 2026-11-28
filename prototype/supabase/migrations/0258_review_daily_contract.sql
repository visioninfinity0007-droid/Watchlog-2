-- Canonical daily compilation scope. Existing historical report revisions remain untouched.
CREATE FUNCTION public.wl_review_day_v2(p_site_id uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); cal jsonb; report jsonb; monitoring jsonb;
  hours jsonb; expected int; actual int; qualified int;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  cal:=wl_my_business_day_v2(p_site_id,p_date);
  IF cal->>'state' IS DISTINCT FROM 'scheduled' OR cal->>'complete' IS DISTINCT FROM 'true' THEN
    RETURN jsonb_build_object('site_id',p_site_id,'business_date',p_date,'calendar',cal,
      'status','not_eligible','hourly_reviews','[]'::jsonb,'hours_in_window',NULL,'hours_reviewed',NULL);
  END IF;
  monitoring:=wl_my_business_day_monitoring_v2(p_site_id,p_date);
  WITH eligible AS (
    SELECT DISTINCT h AS hour_start
    FROM jsonb_array_elements(cal->'windows') w
    CROSS JOIN LATERAL generate_series(date_trunc('hour',(w->>'from')::timestamptz),
      date_trunc('hour',(w->>'to')::timestamptz),interval '1 hour') h
    WHERE h < (w->>'to')::timestamptz AND h+interval '1 hour' > (w->>'from')::timestamptz
  ), scoped AS (
    SELECT e.hour_start,r.summary,r.review,r.stills_reviewed,
      EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w
        WHERE e.hour_start >= (w->>'from')::timestamptz AND e.hour_start+interval '1 hour' <= (w->>'to')::timestamptz) full_hour,
      r.hour_start IS NOT NULL saved
    FROM eligible e LEFT JOIN chatgpt_hourly_reviews r ON r.site_id=p_site_id AND r.tenant_id=t AND r.hour_start=e.hour_start
  )
  SELECT count(*),count(*) FILTER(WHERE saved),count(*) FILTER(WHERE saved AND full_hour AND cardinality(stills_reviewed)>0),
    coalesce(jsonb_agg(jsonb_build_object('hour_start',hour_start,'summary',CASE WHEN full_hour THEN summary END,
      'review',CASE WHEN full_hour THEN review END,'stills_reviewed',cardinality(stills_reviewed),
      'full_business_hour',full_hour) ORDER BY hour_start) FILTER(WHERE saved),'[]'::jsonb)
    INTO expected,actual,qualified,hours FROM scoped;
  report:=wl_generate_daily_report(p_site_id,p_date,false);
  RETURN jsonb_build_object('site_id',p_site_id,'business_date',p_date,'calendar',cal,
    'window_start',cal->'from','window_end',cal->'to','timezone',cal->'timezone',
    'report_id',report->'report_id','report_revision',report->'revision','report_frozen',report->'frozen','report',wl_report_staff_projection(report->'payload'),
    'monitoring',monitoring,'hourly_reviews',hours,'hours_in_window',expected,'hours_reviewed',actual,
    'qualified_hours',qualified,'status',CASE WHEN expected=qualified AND expected>0
      AND monitoring->>'fully_monitored'='true' THEN 'reviewed' ELSE 'partial' END);
END $$;
REVOKE ALL ON FUNCTION public.wl_review_day_v2(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_day_v2(uuid,date) TO watchlog_reviewer;
