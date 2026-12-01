-- WL36 preflight: exact scoped evidence-reference workload; never retrieve image bytes.
-- This is workload metadata, not camera coverage or predicted model accuracy.
CREATE FUNCTION public.wl36_interval_workload(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb; j wl36_interval_jobs;
 eligible integer; eligible_cameras integer; saved integer:=0; unfinished integer:=0;
 newly_available integer:=0; n integer; reason text;
BEGIN
 IF p_start IS NULL OR p_start<>date_bin(interval '15 minutes',p_start,'2000-01-01 UTC'::timestamptz)
 OR p_start+interval '20 minutes'>now() OR p_start<now()-interval '48 hours'
 THEN RAISE EXCEPTION 'WL36 requires settled completed interval in last 48h';END IF;
 m:=wl_review_manifest(p_site);
 IF m->>'business_type' IS NULL OR m->>'analytics_config_version' IS NULL
 THEN RETURN jsonb_build_object('ok',false,'reason','business_context_not_configured');END IF;
 SELECT * INTO j FROM wl36_interval_jobs WHERE site_id=p_site AND tenant_id=t AND interval_start=p_start
 ORDER BY revision DESC LIMIT 1;
 IF j.id IS NOT NULL AND j.manifest_hash<>md5(m::text) THEN
  RETURN jsonb_build_object('ok',false,'reason','configuration_changed');END IF;
 WITH refs AS (
  SELECT DISTINCT ON(n.event_id) n.event_id,n.camera_id
  FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
  WHERE n.tenant_id=t AND n.site_id=p_site AND n.captured_at>=p_start AND n.captured_at<p_start+interval '15 minutes'
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
   AND n.image IS NOT NULL AND octet_length(n.image)>0
  ORDER BY n.event_id,n.captured_at,n.id
 )
 SELECT count(*),count(DISTINCT r.camera_id),count(*) FILTER(WHERE f.event_id IS NULL OR f.state='unavailable')
 INTO eligible,eligible_cameras,newly_available FROM refs r LEFT JOIN wl36_interval_frames f
 ON f.job_id=j.id AND f.event_id=r.event_id;
 IF j.id IS NOT NULL THEN
  SELECT count(*) FILTER(WHERE state IN('reviewed','unclear')),
    count(*) FILTER(WHERE state IN('pending','delivered')) INTO saved,unfinished
  FROM wl36_interval_frames WHERE job_id=j.id;
 END IF;
 n:=CASE WHEN j.id IS NULL THEN eligible WHEN j.finalized_at IS NULL THEN unfinished ELSE newly_available END;
 reason:=CASE WHEN j.id IS NULL THEN 'new' WHEN j.finalized_at IS NULL AND j.lease_until>now() THEN 'claimed'
  WHEN j.finalized_at IS NULL AND j.attempts>=8 THEN 'retry_limit'
  WHEN j.finalized_at IS NULL THEN 'resume' WHEN newly_available=0 THEN 'already_finalized'
  WHEN j.revision>=4 THEN 'revision_limit' ELSE 'late_evidence' END;
 RETURN jsonb_build_object('ok',true,'site_id',p_site,'interval_start',p_start,'state',reason,
 'eligible_references',eligible,'eligible_cameras',eligible_cameras,
 'configured_cameras',jsonb_array_length(m->'cameras'),'already_inspected_references',saved,
 'remaining_references',n,'minimum_image_batches',(n+5)/6,
 'note','Reference counts only; processing time and model accuracy require measured acceptance.');
END $$;
REVOKE ALL ON FUNCTION public.wl36_interval_workload(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl36_interval_workload(uuid,timestamptz) TO watchlog_reviewer;
