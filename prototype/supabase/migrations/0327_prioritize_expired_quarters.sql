-- Existing reviewer RPC only. Default queue order until an operator pins a site
-- and camera selection via a function-local watchlog.recovery_scope setting.
-- No credentials, private identifiers, writes or new privileges.
DO $guard$
BEGIN
 IF (select md5(pg_get_functiondef('public.wl_review_recoverable_intervals(uuid,integer)'::regprocedure))) IS DISTINCT FROM 'c94faa5e756099461e046f7bc6c82a52'
 THEN RAISE EXCEPTION 'Check recovery function baseline'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.wl_review_recoverable_intervals(p_site_id uuid, p_limit integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET watchlog.recovery_scope TO '{}'
AS $function$
DECLARE t uuid:=wl_review_site_guard(p_site_id); cutoff timestamptz:=date_bin(interval '15 minutes',now(),'2000-01-01 UTC'::timestamptz); result jsonb;
  priority jsonb:=coalesce(nullif(current_setting('watchlog.recovery_scope',true),''),'{}')::jsonb;
  scoped boolean:=coalesce(priority->>'site'=p_site_id::text,false);
BEGIN
 IF p_limit IS NULL OR p_limit<1 OR p_limit>4 THEN RAISE EXCEPTION 'Recovery limit must be 1 to 4' USING errcode='22023';END IF;
 WITH evidence AS (
  SELECT date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz) AS slot,
    count(DISTINCT n.event_id) AS available,
    bool_or(scoped AND (priority->'cameras') ? n.camera_id::text) AS selected_evidence,
    bool_or(NOT coalesce(n.event_id=ANY(r.evidence_ids),false)) AS has_new_reference
  FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
  LEFT JOIN review_intervals r ON r.site_id=n.site_id AND r.tenant_id=n.tenant_id
    AND r.interval_start=date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz)
  WHERE n.site_id=p_site_id AND n.tenant_id=t AND n.captured_at>=now()-interval '47 hours 45 minutes'
   AND n.captured_at<cutoff-interval '15 minutes' AND n.image IS NOT NULL AND octet_length(n.image)>0
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
  GROUP BY 1
 ), eligible AS (
  SELECT e.slot,e.available,
    CASE WHEN scoped AND e.selected_evidence AND r.status='pending'
       AND r.claim_until<=now() AND r.reviewed_at IS NULL
       AND r.business_date=(now() AT TIME ZONE 'Asia/Karachi')::date
       THEN 0 ELSE 1 END AS recovery_rank,coalesce(r.status,'missing') AS status,coalesce(r.attempts,0) AS attempts
  FROM evidence e LEFT JOIN review_intervals r ON r.site_id=p_site_id AND r.tenant_id=t AND r.interval_start=e.slot
  WHERE e.slot>=now()-interval '48 hours'
    AND (r.interval_start IS NULL OR (r.status<>'complete' AND r.attempts<3
      AND (r.claim_until IS NULL OR r.claim_until<=now())
      AND (r.status='pending' OR (e.has_new_reference AND (r.reviewed_at IS NULL OR r.reviewed_at<=now()-interval '15 minutes')))))
  ORDER BY recovery_rank,e.slot LIMIT p_limit
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('interval_start',slot,'available_references',available,
   'status',status,'attempts',attempts) ORDER BY recovery_rank,slot),'[]'::jsonb) INTO result FROM eligible;
 RETURN result;
END $function$
;
