-- Daily compile top-level completeness is owned by the saved report revision.
-- Canonical daily compilation scope. Existing historical report revisions remain untouched.
CREATE OR REPLACE FUNCTION public.wl_review_day_v2(p_site_id uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); cal jsonb; report jsonb; monitoring jsonb;
  hours jsonb; expected int; actual int; qualified int;
  completeness jsonb; measurements jsonb; report_status text; detail_basis text;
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
  SELECT count(*),count(*) FILTER(WHERE saved),count(*) FILTER(WHERE saved AND full_hour AND review->>'review_status'='complete' AND cardinality(stills_reviewed)>0),
    coalesce(jsonb_agg(jsonb_build_object('hour_start',hour_start,'summary',CASE WHEN full_hour THEN summary END,
      'review',CASE WHEN full_hour THEN review END,'stills_reviewed',cardinality(stills_reviewed),
      'full_business_hour',full_hour) ORDER BY hour_start) FILTER(WHERE saved),'[]'::jsonb)
    INTO expected,actual,qualified,hours FROM scoped;
  report:=wl_generate_daily_report(p_site_id,p_date,false);
  completeness:=report#>'{payload,review_completeness}';
  measurements:=report#>'{payload,business_measurements}';
  -- The returned report revision, not the latest mutable hourly rows, owns
  -- the daily completeness summary. Missing historical qualifications stay unknown.
  detail_basis:='current_saved_hours_not_frozen';
  report_status:='partial';
  IF completeness->>'schema'='review-completeness-v1'
   AND measurements->>'schema'='business-measurements-v1'
   AND measurements->>'site_id'=p_site_id::text AND measurements->>'date'=p_date::text
   AND completeness->>'status' IN ('reviewed','provisional')
   AND jsonb_typeof(completeness->'expected_hours')='number'
   AND jsonb_typeof(completeness->'saved_hours')='number'
   AND jsonb_typeof(completeness->'qualified_hours')='number'
   AND (completeness->>'expected_hours') ~ '^[0-9]{1,3}$'
   AND (completeness->>'saved_hours') ~ '^[0-9]{1,3}$'
   AND (completeness->>'qualified_hours') ~ '^[0-9]{1,3}$'
   AND (completeness->>'qualified_hours')::int <= (completeness->>'saved_hours')::int
   AND (completeness->>'saved_hours')::int <= (completeness->>'expected_hours')::int THEN
    expected:=(completeness->>'expected_hours')::int;
    actual:=(completeness->>'saved_hours')::int;
    qualified:=(completeness->>'qualified_hours')::int;
    report_status:=CASE WHEN completeness->>'status'='reviewed' THEN 'reviewed' ELSE 'partial' END;
    IF completeness->>'source_basis'='saved_interval_hours' THEN
      -- No independently saved legacy hours or late receipt revisions in this compile.
      -- The frozen business block is sufficient; it intentionally has no
      -- separately qualified directional or qualitative observations.
      hours:='[]'::jsonb;
      detail_basis:='frozen_business_measurements_only';
    END IF;
  ELSE
    expected:=NULL;actual:=NULL;qualified:=NULL;
    hours:='[]'::jsonb;
    detail_basis:='unqualified_frozen_report';
  END IF;
  RETURN jsonb_build_object('site_id',p_site_id,'business_date',p_date,'calendar',cal,
    'window_start',cal->'from','window_end',cal->'to','timezone',cal->'timezone',
    'report_id',report->'report_id','report_revision',report->'revision','report_frozen',report->'frozen','report',wl_report_staff_projection(report->'payload'),
    'monitoring',monitoring,'monitoring_basis','current_monitoring_not_frozen',
    'hourly_reviews',hours,'hourly_reviews_basis',detail_basis,'hours_in_window',expected,'hours_reviewed',actual,
    'qualified_hours',qualified,'status',report_status);
END $$;
REVOKE ALL ON FUNCTION public.wl_review_day_v2(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_day_v2(uuid,date) TO watchlog_reviewer;
