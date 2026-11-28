-- Per-detection leases prevent overlapping scheduled workers from inspecting the same moment.
CREATE TABLE public.review_event_claims (
 event_id bigint PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 token uuid NOT NULL,
 lease_until timestamptz NOT NULL,
 attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 3),
 state text NOT NULL CHECK(state IN('claimed','deferred','exhausted','complete')),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.review_event_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_event_claims FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE INDEX review_event_claims_site_state ON public.review_event_claims(site_id,state,lease_until);

CREATE OR REPLACE FUNCTION public.wl_review_unreviewed_detections(p_site_id uuid,p_since timestamptz)
RETURNS TABLE(event_id bigint,camera_id uuid,event_type text,at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT e.id,e.camera_id,e.event_type,coalesce(e.device_ts,e.received_at)
 FROM events e JOIN cameras c ON c.id=e.camera_id AND c.site_id=e.site_id AND c.tenant_id=e.tenant_id AND c.is_configured
 WHERE e.site_id=p_site_id AND e.received_at>=p_since AND NOT coalesce(c.image_review_excluded,false)
  AND e.event_type NOT IN ('tamper','video_loss','camera_disconnect','disk_error','disk_full')
  AND NOT wl_event_is_recorder_scoped_disk(e.event_type,e.camera_id,e.payload)
  AND NOT wl_event_not_activity(e.event_type,e.camera_id,e.payload)
  AND NOT EXISTS(SELECT 1 FROM event_review_moments m WHERE m.site_id=p_site_id AND m.event_ids@>ARRAY[e.id])
  AND NOT EXISTS(SELECT 1 FROM review_event_claims j WHERE j.event_id=e.id AND
    (j.state IN('exhausted','complete') OR j.lease_until>now() OR j.attempts>=3))
$$;

CREATE FUNCTION public.wl_review_claim_moment(p_site_id uuid,p_ids bigint[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); tok uuid:=gen_random_uuid(); n int; cams int;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text,255));
 IF coalesce(cardinality(p_ids),0) NOT BETWEEN 1 AND 500 OR array_position(p_ids,NULL) IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid event scope' USING errcode='22023';
 END IF;
 SELECT count(*),count(DISTINCT camera_id) INTO n,cams
 FROM wl_review_unreviewed_detections(p_site_id,now()-interval '4 hours') WHERE event_id=ANY(p_ids);
 IF n<>cardinality(p_ids) OR cams<>1 THEN RETURN jsonb_build_object('ok',false,'reason','not_available');END IF;
 INSERT INTO review_event_claims(event_id,site_id,tenant_id,token,lease_until,attempts,state)
 SELECT e,p_site_id,t,tok,now()+interval '10 minutes',1,'claimed' FROM unnest(p_ids) e
 ON CONFLICT(event_id) DO UPDATE SET token=tok,lease_until=now()+interval '10 minutes',
  attempts=review_event_claims.attempts+1,state='claimed',updated_at=now();
 RETURN jsonb_build_object('ok',true,'claim_token',tok,'site_id',p_site_id,'event_ids',p_ids,
   'lease_until',now()+interval '10 minutes');
END $$;

CREATE FUNCTION public.wl_review_defer_moment(p_site_id uuid,p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); n int;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text,255));
 UPDATE review_event_claims SET state=CASE WHEN attempts>=3 THEN 'exhausted' ELSE 'deferred' END,
   lease_until=now()+interval '15 minutes',updated_at=now()
 WHERE site_id=p_site_id AND tenant_id=t AND token=p_token AND state='claimed' AND lease_until>now();
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN jsonb_build_object('ok',n>0,'deferred_detections',n);
END $$;

CREATE FUNCTION public.wl_review_finish_moment(p_site_id uuid,p_token uuid,p_verdict text,p_people integer,
 p_attention text,p_title text,p_note text,p_stills bigint[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); ids bigint[]; cam uuid; a timestamptz; z timestamptz; result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text,255));
 SELECT array_agg(j.event_id ORDER BY j.event_id),min(e.camera_id::text)::uuid,
   min(coalesce(e.device_ts,e.received_at)),max(coalesce(e.device_ts,e.received_at))
 INTO ids,cam,a,z FROM review_event_claims j JOIN events e ON e.id=j.event_id
 WHERE j.site_id=p_site_id AND j.tenant_id=t AND j.token=p_token AND j.state='claimed' AND j.lease_until>now();
 IF ids IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','missing_or_expired_claim');END IF;
 IF coalesce(cardinality(p_stills),0)<1 OR cardinality(p_stills)>64 OR array_position(p_stills,NULL) IS NOT NULL
  OR EXISTS(SELECT 1 FROM unnest(p_stills) AS refs(evidence_id) WHERE NOT EXISTS(
   SELECT 1 FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
   WHERE n.event_id=refs.evidence_id AND n.site_id=p_site_id AND n.tenant_id=t AND n.camera_id=cam
    AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
    AND n.image IS NOT NULL AND octet_length(n.image)>0
    AND (n.event_id=ANY(ids) OR n.captured_at BETWEEN a-interval '1 minute' AND z+interval '3 minutes'))) THEN
  RAISE EXCEPTION 'Valid scoped evidence required for a verdict' USING errcode='22023';
 END IF;
 result:=wl_review_save_moment(p_site_id,ids,p_verdict,p_people,p_attention,p_title,p_note,p_stills);
 IF result->>'ok'='true' OR result->>'reason'='already_reviewed' THEN
  UPDATE review_event_claims SET state='complete',updated_at=now() WHERE site_id=p_site_id AND tenant_id=t AND token=p_token;
 END IF;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.wl_review_claim_moment(uuid,bigint[]),public.wl_review_defer_moment(uuid,uuid),
 public.wl_review_finish_moment(uuid,uuid,text,integer,text,text,text,bigint[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_claim_moment(uuid,bigint[]),public.wl_review_defer_moment(uuid,uuid),
 public.wl_review_finish_moment(uuid,uuid,text,integer,text,text,text,bigint[]) TO watchlog_reviewer;
