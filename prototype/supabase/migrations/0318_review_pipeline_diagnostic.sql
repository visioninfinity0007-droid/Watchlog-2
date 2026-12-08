-- Read-only operator diagnostic. Counts of persisted records, not activity.
-- Never invoke report generation, claims, image retrieval or publication.
CREATE FUNCTION public.wl_review_pipeline_diagnostic(p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); cal jsonb; r report_snapshots;
  captures bigint; cameras_count int; metrics_count int; legacy jsonb; governed jsonb; frozen jsonb;
  c jsonb; m jsonb; n int; valid boolean; enabled boolean;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) OR p_date<current_date-30 OR p_date>current_date+1 THEN
  RAISE EXCEPTION 'Explicit business date within last 30 days required' USING errcode='22023';END IF;
 cal:=wl_calendar_day_checked(t,p_site,p_date);
 enabled:=coalesce(wl_reporting_enabled(t),false);
 IF NOT enabled THEN RETURN jsonb_build_object('schema','review-pipeline-diagnostic-v1','site_id',p_site,'business_date',p_date,'status','reporting_disabled');END IF;
 IF cal->>'state' IS DISTINCT FROM 'scheduled' THEN
  RETURN jsonb_build_object('schema','review-pipeline-diagnostic-v1','site_id',p_site,'business_date',p_date,'status','calendar_unconfirmed');END IF;
 SELECT count(*) INTO cameras_count FROM cameras WHERE tenant_id=t AND site_id=p_site AND is_configured AND coalesce(is_canonical,true)
 AND channel !~ '^legacy-' AND NOT coalesce(image_review_excluded,false);
 SELECT count(*) INTO metrics_count FROM site_review_metrics WHERE tenant_id=t AND site_id=p_site AND active;
 -- Retained capture rows under current camera scope. No image content inspected.
 SELECT count(*) INTO captures FROM snapshots s JOIN cameras c ON c.id=s.camera_id AND c.tenant_id=t AND c.site_id=p_site
 WHERE s.tenant_id=t AND s.site_id=p_site AND c.is_configured AND coalesce(c.is_canonical,true)
 AND c.channel !~ '^legacy-' AND NOT coalesce(c.image_review_excluded,false)
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w WHERE s.captured_at>=(w->>'from')::timestamptz AND s.captured_at<least(now(),(w->>'to')::timestamptz));
 WITH slots AS (
 SELECT DISTINCT q AS st FROM jsonb_array_elements(cal->'windows') w
 CROSS JOIN LATERAL generate_series(date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz),
 least(now(),(w->>'to')::timestamptz)-interval '15 minutes',interval '15 minutes') q WHERE q>=(w->>'from')::timestamptz
 ), hours AS (
 SELECT DISTINCT h AS st FROM jsonb_array_elements(cal->'windows') w
 CROSS JOIN LATERAL generate_series(date_trunc('hour',(w->>'from')::timestamptz,'UTC'),
 least(now(),(w->>'to')::timestamptz)-interval '1 hour',interval '1 hour') h WHERE h>=(w->>'from')::timestamptz
 ), lr AS (
 SELECT i.* FROM slots q JOIN review_intervals i ON i.site_id=p_site AND i.tenant_id=t AND i.interval_start=q.st AND i.business_date=p_date
 ), gr AS (
 SELECT i.* FROM slots q JOIN wl36_interval_jobs i ON i.site_id=p_site AND i.tenant_id=t AND i.interval_start=q.st
 ), hr AS (
 SELECT i.* FROM hours h JOIN chatgpt_hourly_reviews i ON i.site_id=p_site AND i.tenant_id=t AND i.hour_start=h.st
 )
 SELECT jsonb_build_object('expected_completed_quarters',(SELECT count(*) FROM slots),
 'saved_quarters',(SELECT count(*) FROM lr WHERE reviewed_at IS NOT NULL AND status IN ('complete','partial','unavailable')),
 'complete_quarters',(SELECT count(*) FROM lr WHERE reviewed_at IS NOT NULL AND status='complete'),
 'active_claims',(SELECT count(*) FROM lr WHERE claim_until>now() AND status<>'complete'),
 'retry_exhausted',(SELECT count(*) FROM lr WHERE attempts>=3 AND status<>'complete' AND coalesce(claim_until<=now(),true)),
 'expected_full_hours',(SELECT count(*) FROM hours),'saved_hours',(SELECT count(*) FROM hr),
 'qualified_hours',(SELECT count(*) FROM hr WHERE review->>'review_status'='complete' AND cardinality(stills_reviewed)>0),
 'derived_hour_receipts',(SELECT count(*) FROM interval_hour_receipts i JOIN hours h ON h.st=i.hour_start WHERE i.site_id=p_site AND i.tenant_id=t AND i.business_date=p_date)),
 jsonb_build_object('finalized_quarters',(SELECT count(*) FROM gr WHERE finalized_at IS NOT NULL AND receipt_id IS NOT NULL),
 'active_claims',(SELECT count(*) FROM gr WHERE lease_until>now() AND finalized_at IS NULL),
 'saved_hour_periods',(SELECT count(DISTINCT i.hour_start) FROM wl36_hour_receipts i JOIN hours h ON h.st=i.hour_start WHERE i.site_id=p_site AND i.tenant_id=t),
 'saved_day_receipt',EXISTS(SELECT 1 FROM wl36_day_receipts WHERE site_id=p_site AND tenant_id=t AND business_date=p_date),
 'customer_release',EXISTS(SELECT 1 FROM wl36_customer_releases WHERE site_id=p_site AND tenant_id=t AND business_date=p_date))
 INTO legacy,governed;
 SELECT * INTO r FROM report_snapshots WHERE site_id=p_site AND tenant_id=t AND report_date=p_date;
 IF NOT FOUND THEN frozen:=jsonb_build_object('status','missing');
 ELSE
  c:=r.payload->'review_completeness';m:=r.payload->'business_measurements';
  valid:=coalesce(c->>'schema'='review-completeness-v1' AND m->>'schema'='business-measurements-v1' AND m->>'site_id'=p_site::text AND m->>'date'=p_date::text AND c->>'status' IN ('reviewed','provisional') AND jsonb_typeof(m->'measurements')='array',false);
  n:=CASE WHEN valid THEN jsonb_array_length(m->'measurements') END;
  frozen:=jsonb_build_object('status',CASE WHEN valid THEN c->>'status' ELSE 'unqualified' END,'report_id',r.id,'revision',r.revision,
  'monitoring_coverage_ratio',r.coverage_ratio,'measurement_entries',n,
  'saved_hours',CASE WHEN valid AND jsonb_typeof(c->'saved_hours')='number' THEN c->'saved_hours' END,
  'qualified_hours',CASE WHEN valid AND jsonb_typeof(c->'qualified_hours')='number' THEN c->'qualified_hours' END,
  'complete_quarters',CASE WHEN valid AND jsonb_typeof(c->'complete_quarter_hours')='number' THEN c->'complete_quarter_hours' END);
 END IF;
 RETURN jsonb_build_object('schema','review-pipeline-diagnostic-v1','site_id',p_site,'business_date',p_date,'status','available',
 'eligible_cameras_now',cameras_count,'configured_metrics_now',metrics_count,'retained_capture_rows',captures,
 'legacy_current',legacy,'governed_shadow_current',governed,'saved_report',frozen,
 'note','Counts describe persisted records under current camera and calendar scope, not activity. Missing capture records may reflect retention. Shadow receipts are not customer publication.');
END $$;
REVOKE ALL ON FUNCTION public.wl_review_pipeline_diagnostic(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_review_pipeline_diagnostic(uuid,date) TO watchlog_reviewer;
