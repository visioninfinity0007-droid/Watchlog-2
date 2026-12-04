-- WL36 bounded recovery discovery, without opening any camera image.
CREATE FUNCTION public.wl36_recovery_intervals(p_site uuid,p_limit integer DEFAULT 2)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb:=wl_review_manifest(p_site); result jsonb;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'WL36 invalid recovery limit';END IF;
 WITH evidence AS (
  SELECT date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz) slot,n.event_id
  FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
  WHERE n.site_id=p_site AND n.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
  AND n.captured_at>=now()-interval '47 hours 45 minutes'
  AND n.captured_at<date_bin(interval '15 minutes',now()-interval '5 minutes','2000-01-01 UTC'::timestamptz)-interval '15 minutes'
  AND n.image IS NOT NULL AND octet_length(n.image)>0
 ), slots AS (SELECT DISTINCT slot FROM evidence), candidates AS (
  SELECT s.slot,j.id,j.revision,j.attempts,j.finalized_at,
   CASE WHEN j.id IS NULL THEN 'missing' WHEN j.finalized_at IS NULL THEN 'interrupted' ELSE 'late_evidence' END reason
  FROM slots s LEFT JOIN LATERAL (
   SELECT r.* FROM wl36_interval_jobs r WHERE r.site_id=p_site AND r.tenant_id=t AND r.interval_start=s.slot
   ORDER BY revision DESC LIMIT 1) j ON true
  WHERE s.slot>=now()-interval '48 hours'
  AND (j.id IS NULL OR (j.manifest_hash=md5(m::text) AND (
    (j.finalized_at IS NULL AND j.attempts<8 AND (j.lease_until IS NULL OR j.lease_until<=now()))
    OR (j.finalized_at IS NOT NULL AND j.revision<4 AND EXISTS(
       SELECT 1 FROM evidence e LEFT JOIN wl36_interval_frames f ON f.job_id=j.id AND f.event_id=e.event_id
       WHERE e.slot=s.slot AND (f.event_id IS NULL OR f.state='unavailable')
    ))
  )))
  ORDER BY s.slot LIMIT p_limit
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('interval_start',slot,'reason',reason,
 'next_revision',CASE WHEN finalized_at IS NOT NULL THEN revision+1 ELSE coalesce(revision,1) END) ORDER BY slot),'[]'::jsonb)
 INTO result FROM candidates;
 RETURN result;
END $$;

CREATE FUNCTION public.wl36_recovery_hours(p_site uuid,p_limit integer DEFAULT 2)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); result jsonb:='[]'::jsonb; candidate record; data jsonb; previous text;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'WL36 invalid recovery limit';END IF;
 FOR candidate IN SELECT DISTINCT date_trunc('hour',j.interval_start,'UTC') AS hour_start
 FROM wl36_interval_jobs j JOIN wl36_interval_intelligence i ON i.job_id=j.id
 WHERE j.site_id=p_site AND j.tenant_id=t AND j.finalized_at IS NOT NULL
 AND j.interval_start>=now()-interval '48 hours'
 AND date_trunc('hour',j.interval_start,'UTC')+interval '1 hour 10 minutes'<=now()
 ORDER BY hour_start LOOP
  data:=wl36_prepare_hour(p_site,candidate.hour_start);
  SELECT h.source_hash INTO previous FROM wl36_hour_receipts h
   WHERE h.site_id=p_site AND h.tenant_id=t AND h.hour_start=candidate.hour_start ORDER BY revision DESC LIMIT 1;
  IF previous IS DISTINCT FROM data->>'source_hash' THEN
   result:=result||jsonb_build_array(jsonb_build_object('hour_start',candidate.hour_start,
     'reason',CASE WHEN previous IS NULL THEN 'missing' ELSE 'changed_inputs' END,'source_hash',data->>'source_hash'));
   IF jsonb_array_length(result)>=p_limit THEN EXIT;END IF;
  END IF;
 END LOOP;
 RETURN result;
END $$;

CREATE FUNCTION public.wl36_recovery_days(p_site uuid,p_limit integer DEFAULT 2)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); result jsonb:='[]'::jsonb; cal jsonb; d date; data jsonb; previous text;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'WL36 invalid recovery limit';END IF;
 cal:=wl_review_calendar(p_site);
 d:=(cal#>>'{last_completed,date}')::date;
 IF d IS NULL THEN RETURN result;END IF;
 -- A recent completed business date may span midnight; rely on the calendar, not local midnight.
 FOR n IN REVERSE 2..0 LOOP
  data:=wl36_prepare_day(p_site,d-n);
  IF data->>'status'='not_eligible' OR NOT EXISTS(
   SELECT 1 FROM jsonb_array_elements(data->'quarters') q WHERE q#>>'{quarter,summary}' IS NOT NULL) THEN CONTINUE;END IF;
  SELECT r.source_hash INTO previous FROM wl36_day_receipts r
  WHERE r.site_id=p_site AND r.tenant_id=t AND r.business_date=d-n ORDER BY revision DESC LIMIT 1;
  IF previous IS DISTINCT FROM data->>'source_hash' THEN
   result:=result||jsonb_build_array(jsonb_build_object('business_date',d-n,
    'reason',CASE WHEN previous IS NULL THEN 'missing' ELSE 'changed_inputs' END,'source_hash',data->>'source_hash'));
   IF jsonb_array_length(result)>=p_limit THEN EXIT;END IF;
  END IF;
 END LOOP;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl36_recovery_intervals(uuid,integer),public.wl36_recovery_hours(uuid,integer),public.wl36_recovery_days(uuid,integer)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl36_recovery_intervals(uuid,integer),public.wl36_recovery_hours(uuid,integer),public.wl36_recovery_days(uuid,integer)
 TO watchlog_reviewer;
