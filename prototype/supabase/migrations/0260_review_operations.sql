-- Internal, aggregate review telemetry. No camera bytes or identities are stored here.
CREATE TABLE public.review_frame_hourly (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 hour_start timestamptz NOT NULL,
 available integer NOT NULL DEFAULT 0,
 unavailable integer NOT NULL DEFAULT 0,
 PRIMARY KEY(site_id,hour_start)
);
ALTER TABLE public.review_frame_hourly ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_frame_hourly FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_review_record_frame_results(p_results jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE x jsonb; s uuid; t uuid; eid bigint; ok boolean;
BEGIN
 IF jsonb_typeof(p_results) IS DISTINCT FROM 'array' OR jsonb_array_length(p_results)>6 THEN
  RAISE EXCEPTION 'At most six frame outcomes' USING errcode='22023';
 END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(p_results) LOOP
  eid:=(x->>'event_id')::bigint; ok:=(x->>'available')::boolean;
  SELECT e.site_id,e.tenant_id INTO s,t FROM events e JOIN ai_site_egress_policy p ON p.site_id=e.site_id AND p.external_egress_allowed
   JOIN cameras c ON c.id=e.camera_id AND c.site_id=e.site_id AND c.tenant_id=e.tenant_id
   WHERE e.id=eid AND c.is_configured AND NOT coalesce(c.image_review_excluded,false);
  IF NOT FOUND OR ok IS NULL THEN CONTINUE;END IF;
  IF wl_review_site_guard(s) IS DISTINCT FROM t THEN CONTINUE;END IF;
  INSERT INTO review_frame_hourly(site_id,tenant_id,hour_start,available,unavailable)
  VALUES(s,t,date_trunc('hour',now()),CASE WHEN ok THEN 1 ELSE 0 END,CASE WHEN ok THEN 0 ELSE 1 END)
  ON CONFLICT(site_id,hour_start) DO UPDATE SET available=review_frame_hourly.available+excluded.available,
     unavailable=review_frame_hourly.unavailable+excluded.unavailable;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.wl_review_record_frame_results(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_record_frame_results(jsonb) TO watchlog_reviewer;

CREATE FUNCTION public.wl_platform_review_operations()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF coalesce(public.wl_platform_role()::text,'') NOT IN ('platform_owner','platform_admin') THEN
  RAISE EXCEPTION 'Platform operator access required' USING errcode='42501';
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('site_id',s.id,'tenant',t.name,'site',s.name,
   'last_agent_seen',agent.last_seen,'last_frame_at',f.last_frame,'frames_available',rt.available,'frames_unavailable',rt.unavailable,
   'eligible_detections',q.pending,'oldest_eligible_detection',q.oldest,'exhausted_detections',ec.exhausted,
   'deferred_detections',ec.deferred,'claimed_detections',ec.claimed,
   'interval_complete',i.complete,'interval_partial',i.partial,'interval_unavailable',i.unavailable,
   'interval_pending',i.pending,'hourly_saved',hr.saved,'latest_hour',hr.latest,
   'daily_compiled',rep.compiled,'latest_report',rep.latest)
   ORDER BY t.name,s.name),'[]') INTO result
 FROM sites s JOIN tenants t ON t.id=s.tenant_id
 JOIN ai_site_egress_policy policy ON policy.site_id=s.id AND policy.external_egress_allowed
 LEFT JOIN LATERAL (SELECT max(last_seen_at) last_seen FROM agents WHERE site_id=s.id) agent ON true
 LEFT JOIN LATERAL (SELECT max(captured_at) last_frame FROM snapshots WHERE site_id=s.id AND captured_at>=now()-interval '48 hours') f ON true
 LEFT JOIN LATERAL (SELECT sum(available) available,sum(unavailable) unavailable FROM review_frame_hourly WHERE site_id=s.id AND hour_start>=date_trunc('hour',now())-interval '23 hours') rt ON true
 LEFT JOIN LATERAL (SELECT count(*) pending,min(at) oldest FROM wl_review_unreviewed_detections(s.id,now()-interval '4 hours')) q ON true
 LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE state='exhausted' OR (state='claimed' AND attempts>=3 AND lease_until<=now())) exhausted,
   count(*) FILTER(WHERE state='deferred') deferred,count(*) FILTER(WHERE state='claimed' AND lease_until>now()) claimed
   FROM review_event_claims WHERE site_id=s.id AND updated_at>=now()-interval '24 hours') ec ON true
 LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE status='complete') complete,count(*) FILTER(WHERE status='partial') partial,
   count(*) FILTER(WHERE status='unavailable') unavailable,count(*) FILTER(WHERE status='pending') pending
   FROM review_intervals WHERE site_id=s.id AND interval_start>=now()-interval '24 hours') i ON true
 LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE hour_start>=date_trunc('hour',now())-interval '24 hours' AND hour_start<date_trunc('hour',now())) saved,
   max(hour_start) latest FROM chatgpt_hourly_reviews WHERE site_id=s.id) hr ON true
 LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE payload#>>'{review_audit,daily_compile,published_at}' IS NOT NULL AND generated_at>=now()-interval '48 hours') compiled,
   max(report_date) latest FROM report_snapshots WHERE site_id=s.id) rep ON true;
 RETURN jsonb_build_object('schema','review-operations-v1','as_of',now(),'sites',result,
   'frame_scope','Attributed retrieval attempts in current UTC hour and preceding 23 hours; unknown references and failed telemetry writes are not counted.',
   'hour_scope','Saved rows for last 24 completed UTC hours; eligible business-hour denominator not asserted.',
   'interval_scope','Persisted samples for last 24 hours; absence of a record is not zero activity.');
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_review_operations() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_platform_review_operations() TO authenticated;
