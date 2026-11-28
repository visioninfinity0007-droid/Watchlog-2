-- Internal quarter-hour review records and exclusive, expiring work claims.
CREATE TABLE public.review_intervals (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  interval_start timestamptz NOT NULL,
  business_date date,
  claim_token uuid,
  claim_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','complete','partial','unavailable')),
  evidence_ids bigint[] NOT NULL DEFAULT '{}',
  observations jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(observations)='array'),
  reviewed_at timestamptz,
  PRIMARY KEY(site_id,interval_start),
  CHECK (interval_start=date_bin(interval '15 minutes',interval_start,'2000-01-01 UTC'::timestamptz))
);
ALTER TABLE public.review_intervals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_intervals FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_review_manifest(p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); result jsonb;
BEGIN
  SELECT jsonb_build_object('site_id',s.id,'tenant_id',t,'business_type',b.site_type,
    'cameras',coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',c.id,'camera',c.name,'channel',c.channel,'purpose',c.purpose) ORDER BY c.channel)
      FROM cameras c WHERE c.site_id=s.id AND c.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)),'[]'::jsonb),
    'custom_metrics',coalesce((SELECT jsonb_agg(jsonb_build_object('key',m.key,'label',m.label,'instruction',m.instruction,
      'camera_ids',coalesce((SELECT jsonb_agg(c.id ORDER BY c.channel) FROM cameras c
        WHERE c.id=ANY(m.camera_ids) AND c.site_id=s.id AND c.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)),'[]'::jsonb),
      'qualification','configured_not_yet_measured') ORDER BY m.key)
      FROM site_review_metrics m WHERE m.site_id=s.id AND m.tenant_id=t AND m.active),'[]'::jsonb),
    'privacy','aggregate visible counts only; no identity or appearance-derived demographics',
    'registry_policy','registry entry does not establish site readiness')
  INTO result FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=t WHERE s.id=p_site_id AND s.tenant_id=t;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_review_manifest(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_manifest(uuid) TO watchlog_reviewer;

CREATE FUNCTION public.wl_review_claim_interval(p_site_id uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); z timestamptz:=p_start+interval '15 minutes';
  tok uuid:=gen_random_uuid(); r review_intervals; local_day date; cal jsonb; d date; tz text;
  ids bigint[]; frames jsonb;
BEGIN
  IF p_start IS NULL OR p_start<>date_bin(interval '15 minutes',p_start,'2000-01-01 UTC'::timestamptz)
     OR z>now() OR p_start<now()-interval '48 hours' THEN
    RAISE EXCEPTION 'Use a completed quarter-hour in the last 48 hours' USING errcode='22023';
  END IF;
  SELECT timezone INTO tz FROM sites WHERE id=p_site_id;
  local_day:=(p_start AT TIME ZONE tz)::date;
  FOR d IN SELECT local_day-1 UNION ALL SELECT local_day LOOP
    cal:=wl_calendar_day_checked(t,p_site_id,d);
    IF cal->>'state'='scheduled' AND EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w
      WHERE p_start >= (w->>'from')::timestamptz AND z <= (w->>'to')::timestamptz) THEN
      EXIT;
    END IF;
    d:=NULL;
  END LOOP;
  INSERT INTO review_intervals(site_id,tenant_id,interval_start,business_date,claim_token,claim_until,attempts)
  VALUES(p_site_id,t,p_start,d,tok,now()+interval '10 minutes',1)
  ON CONFLICT(site_id,interval_start) DO UPDATE SET claim_token=tok,claim_until=now()+interval '10 minutes',
    attempts=review_intervals.attempts+1
  WHERE review_intervals.tenant_id=t AND review_intervals.status<>'complete'
    AND review_intervals.attempts<3 AND (review_intervals.claim_until IS NULL OR review_intervals.claim_until<=now())
  RETURNING * INTO r;
  IF NOT FOUND THEN
    SELECT * INTO r FROM review_intervals WHERE site_id=p_site_id AND interval_start=p_start AND tenant_id=t;
    RETURN jsonb_build_object('ok',false,'reason',CASE WHEN r.status='complete' THEN 'already_complete'
      WHEN r.claim_until>now() THEN 'claimed' ELSE 'retry_limit' END,'status',r.status,'attempts',r.attempts);
  END IF;
  -- At most two chronological, temporally separated views per camera, up to 64.
  WITH eligible AS (
    SELECT n.event_id,n.camera_id,n.captured_at,c.name,c.channel,c.purpose,
      row_number() OVER(PARTITION BY n.camera_id ORDER BY n.captured_at,n.event_id) first_rank,
      row_number() OVER(PARTITION BY n.camera_id ORDER BY n.captured_at DESC,n.event_id DESC) last_rank
    FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
    WHERE n.site_id=p_site_id AND n.tenant_id=t AND n.captured_at>=p_start AND n.captured_at<z
      AND c.is_configured AND NOT coalesce(c.image_review_excluded,false) AND n.image IS NOT NULL AND octet_length(n.image)>0
  ), picked AS (SELECT * FROM eligible WHERE first_rank=1 OR last_rank=1 ORDER BY first_rank=1 DESC,channel,captured_at LIMIT 64)
  SELECT coalesce(array_agg(event_id ORDER BY captured_at,event_id),'{}'),
    coalesce(jsonb_agg(jsonb_build_object('event_id',event_id,'camera_id',camera_id,'camera',name,
      'channel',channel,'purpose',purpose,'captured_at',captured_at) ORDER BY captured_at,event_id),'[]')
  INTO ids,frames FROM picked;
  UPDATE review_intervals SET evidence_ids=ids WHERE site_id=p_site_id AND interval_start=p_start AND claim_token=tok;
  RETURN jsonb_build_object('ok',true,'site_id',p_site_id,'interval_start',p_start,'interval_end',z,
    'business_date',r.business_date,'claim_token',tok,'claim_until',r.claim_until,'frames',frames,
    'attempts',r.attempts,'manifest',wl_review_manifest(p_site_id));
END $$;
REVOKE ALL ON FUNCTION public.wl_review_claim_interval(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_claim_interval(uuid,timestamptz) TO watchlog_reviewer;

CREATE FUNCTION public.wl_review_save_interval(p_site_id uuid,p_start timestamptz,p_token uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); r review_intervals; x jsonb; cam uuid; ids bigint[];
  sample_count int; expected int; reviewed int:=0; seen bigint[]:='{}'; state text;
BEGIN
  SELECT * INTO r FROM review_intervals WHERE site_id=p_site_id AND tenant_id=t AND interval_start=p_start FOR UPDATE;
  IF NOT FOUND OR p_token IS NULL OR r.claim_token IS DISTINCT FROM p_token OR r.claim_until<=now() THEN
    RETURN jsonb_build_object('ok',false,'reason','missing_or_expired_claim');
  END IF;
  IF r.status='complete' THEN RETURN jsonb_build_object('ok',false,'reason','already_complete'); END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)>64 THEN
    RAISE EXCEPTION 'Invalid interval observations' USING errcode='22023';
  END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(x) k
      WHERE k NOT IN ('camera_id','event_ids','people_max','people_avg','sample_count')) THEN
      RAISE EXCEPTION 'Invalid interval observation fields' USING errcode='22023';
    END IF;
    cam:=(x->>'camera_id')::uuid;
    IF NOT EXISTS(SELECT 1 FROM cameras c WHERE c.id=cam AND c.site_id=p_site_id AND c.tenant_id=t
      AND c.is_configured AND NOT coalesce(c.image_review_excluded,false))
      OR jsonb_typeof(x->'event_ids') IS DISTINCT FROM 'array'
      OR jsonb_typeof(x->'sample_count') IS DISTINCT FROM 'number'
      OR jsonb_typeof(x->'people_max') IS DISTINCT FROM 'number'
      OR jsonb_typeof(x->'people_avg') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Unqualified observation' USING errcode='22023';
    END IF;
    SELECT array_agg(DISTINCT value::bigint) INTO ids FROM jsonb_array_elements_text(x->'event_ids');
    sample_count:=(x->>'sample_count')::int;
    IF ids IS NULL OR (x->>'sample_count')::numeric<>sample_count OR sample_count<>cardinality(ids) OR sample_count<>jsonb_array_length(x->'event_ids')
      OR NOT ids<@r.evidence_ids OR ids&&seen
      OR (x->>'people_max')::numeric<0 OR (x->>'people_max')::numeric>500
      OR (x->>'people_max')::numeric<>trunc((x->>'people_max')::numeric)
      OR (x->>'people_avg')::numeric<0 OR (x->>'people_avg')::numeric>(x->>'people_max')::numeric
      OR (SELECT count(DISTINCT n.event_id) FROM snapshots n WHERE n.event_id=ANY(ids) AND n.site_id=p_site_id
           AND n.tenant_id=t AND n.camera_id=cam AND n.captured_at>=p_start AND n.captured_at<p_start+interval '15 minutes')<>sample_count
      OR (SELECT count(*) FROM jsonb_array_elements(p_rows) q WHERE q->>'camera_id'=cam::text)<>1 THEN
      RAISE EXCEPTION 'Invalid evidence or count scope' USING errcode='22023';
    END IF;
    seen:=seen||ids;reviewed:=reviewed+sample_count;
  END LOOP;
  SELECT count(*) INTO expected FROM cameras c WHERE c.site_id=p_site_id AND c.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false);
  state:=CASE WHEN reviewed=0 THEN 'unavailable'
    WHEN reviewed=cardinality(r.evidence_ids) AND jsonb_array_length(p_rows)=expected THEN 'complete' ELSE 'partial' END;
  IF r.reviewed_at IS NOT NULL AND (
    reviewed < coalesce((SELECT sum((o->>'sample_count')::int) FROM jsonb_array_elements(r.observations) o),0)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(r.observations) o CROSS JOIN LATERAL jsonb_array_elements_text(o->'event_ids') old_id
      WHERE NOT old_id::bigint=ANY(seen))) THEN
    UPDATE review_intervals SET claim_token=NULL,claim_until=NULL WHERE site_id=p_site_id AND interval_start=p_start AND tenant_id=t;
    RETURN jsonb_build_object('ok',false,'reason','retry_would_reduce_verified_samples','status',r.status);
  END IF;
  UPDATE review_intervals SET status=state,observations=p_rows,reviewed_at=now(),claim_token=NULL,claim_until=NULL
    WHERE site_id=p_site_id AND interval_start=p_start AND tenant_id=t;
  RETURN jsonb_build_object('ok',true,'site_id',p_site_id,'interval_start',p_start,'status',state,
    'reviewed_samples',reviewed,'offered_samples',cardinality(r.evidence_ids),'expected_cameras',expected);
END $$;
REVOKE ALL ON FUNCTION public.wl_review_save_interval(uuid,timestamptz,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_save_interval(uuid,timestamptz,uuid,jsonb) TO watchlog_reviewer;

CREATE FUNCTION public.wl_review_interval_status(p_site_id uuid,p_from timestamptz,p_to timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id);
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to<=p_from OR p_to-p_from>interval '48 hours' THEN
    RAISE EXCEPTION 'Interval range must be at most 48 hours' USING errcode='22023';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('interval_start',g,'status',coalesce(r.status,'missing'),
    'business_date',r.business_date,'attempts',r.attempts,'observations',r.observations,'reviewed_at',r.reviewed_at) ORDER BY g)
    FROM generate_series(date_bin(interval '15 minutes',p_from,'2000-01-01 UTC'::timestamptz),p_to-interval '1 microsecond',interval '15 minutes') g
    LEFT JOIN review_intervals r ON r.site_id=p_site_id AND r.tenant_id=t AND r.interval_start=g),'[]');
END $$;
REVOKE ALL ON FUNCTION public.wl_review_interval_status(uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_interval_status(uuid,timestamptz,timestamptz) TO watchlog_reviewer;
