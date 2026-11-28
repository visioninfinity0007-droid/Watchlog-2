-- Discover missed or retryable intervals with actual authorized evidence.
-- No claim or mutation on discovery. The existing claim remains the exclusive write fence.
CREATE FUNCTION public.wl_review_recoverable_intervals(p_site_id uuid,p_limit integer DEFAULT 2)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); cutoff timestamptz:=date_bin(interval '15 minutes',now(),'2000-01-01 UTC'::timestamptz); result jsonb;
BEGIN
 IF p_limit IS NULL OR p_limit<1 OR p_limit>4 THEN RAISE EXCEPTION 'Recovery limit must be 1 to 4' USING errcode='22023';END IF;
 WITH evidence AS (
  SELECT date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz) AS slot,
    count(DISTINCT n.event_id) AS available,
    bool_or(NOT coalesce(n.event_id=ANY(r.evidence_ids),false)) AS has_new_reference
  FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
  LEFT JOIN review_intervals r ON r.site_id=n.site_id AND r.tenant_id=n.tenant_id
    AND r.interval_start=date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz)
  WHERE n.site_id=p_site_id AND n.tenant_id=t AND n.captured_at>=now()-interval '47 hours 45 minutes'
   AND n.captured_at<cutoff-interval '15 minutes' AND n.image IS NOT NULL AND octet_length(n.image)>0
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
  GROUP BY 1
 ), eligible AS (
  SELECT e.slot,e.available,coalesce(r.status,'missing') AS status,coalesce(r.attempts,0) AS attempts
  FROM evidence e LEFT JOIN review_intervals r ON r.site_id=p_site_id AND r.tenant_id=t AND r.interval_start=e.slot
  WHERE e.slot>=now()-interval '48 hours'
    AND (r.interval_start IS NULL OR (r.status<>'complete' AND r.attempts<3
      AND (r.claim_until IS NULL OR r.claim_until<=now())
      AND (r.status='pending' OR (e.has_new_reference AND (r.reviewed_at IS NULL OR r.reviewed_at<=now()-interval '15 minutes')))))
  ORDER BY e.slot LIMIT p_limit
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('interval_start',slot,'available_references',available,
   'status',status,'attempts',attempts) ORDER BY slot),'[]'::jsonb) INTO result FROM eligible;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_review_recoverable_intervals(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_recoverable_intervals(uuid,integer) TO watchlog_reviewer;
