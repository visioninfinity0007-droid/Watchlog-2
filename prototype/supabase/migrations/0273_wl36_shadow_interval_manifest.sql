-- WL-36 additive shadow foundation. Existing production writers are unchanged.
-- Do not deploy/enable until combined rehearsal and retention/privacy acceptance.
CREATE TABLE public.wl36_interval_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  interval_start timestamptz NOT NULL,
  manifest jsonb NOT NULL,
  manifest_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','partial','complete','unavailable')),
  claim_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
  receipt_id uuid,
  finalized_at timestamptz,
  UNIQUE(site_id,interval_start),
  CHECK(interval_start=date_bin(interval '15 minutes',interval_start,'2000-01-01 UTC'::timestamptz))
);
CREATE TABLE public.wl36_interval_frames (
  job_id uuid NOT NULL REFERENCES public.wl36_interval_jobs(id) ON DELETE CASCADE,
  event_id bigint NOT NULL,
  camera_id uuid NOT NULL,
  captured_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','delivered','unavailable','reviewed','unclear')),
  people int CHECK(people BETWEEN 0 AND 500),
  note text,
  PRIMARY KEY(job_id,event_id),
  CHECK((state='reviewed' AND people IS NOT NULL) OR (state<>'reviewed' AND people IS NULL))
);
CREATE INDEX wl36_frames_pending ON public.wl36_interval_frames(job_id,state,captured_at,event_id);
ALTER TABLE public.wl36_interval_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wl36_interval_frames ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wl36_interval_jobs,public.wl36_interval_frames FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl36_claim_interval(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb; j wl36_interval_jobs; new_id uuid; tok uuid:=gen_random_uuid();
BEGIN
 IF p_start IS NULL OR p_start<>date_bin(interval '15 minutes',p_start,'2000-01-01 UTC'::timestamptz)
   OR p_start+interval '20 minutes'>now() OR p_start<now()-interval '48 hours' THEN
   RAISE EXCEPTION 'WL36 requires settled completed interval in last 48h' USING errcode='22023';
 END IF;
 m:=wl_review_manifest(p_site);
 IF m->>'business_type' IS NULL OR m->>'analytics_config_version' IS NULL THEN
   RETURN jsonb_build_object('ok',false,'reason','business_context_not_configured');
 END IF;
 INSERT INTO wl36_interval_jobs(tenant_id,site_id,interval_start,manifest,manifest_hash)
 VALUES(t,p_site,p_start,m,md5(m::text)) ON CONFLICT(site_id,interval_start) DO NOTHING RETURNING id INTO new_id;
 SELECT * INTO STRICT j FROM wl36_interval_jobs WHERE site_id=p_site AND tenant_id=t AND interval_start=p_start FOR UPDATE;
 IF new_id IS NOT NULL THEN
   INSERT INTO wl36_interval_frames(job_id,event_id,camera_id,captured_at)
   SELECT DISTINCT ON(n.event_id) j.id,n.event_id,n.camera_id,n.captured_at FROM snapshots n
   JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
   WHERE n.tenant_id=t AND n.site_id=p_site AND n.captured_at>=p_start AND n.captured_at<p_start+interval '15 minutes'
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false) AND n.image IS NOT NULL AND octet_length(n.image)>0
   ORDER BY n.event_id,n.captured_at,n.id;
 END IF;
 IF j.manifest_hash<>md5(m::text) THEN RETURN jsonb_build_object('ok',false,'reason','configuration_changed'); END IF;
 IF j.finalized_at IS NOT NULL THEN RETURN jsonb_build_object('ok',false,'reason','already_finalized','receipt_id',j.receipt_id,'status',j.status);END IF;
 IF j.lease_until>now() THEN RETURN jsonb_build_object('ok',false,'reason','claimed');END IF;
 IF j.attempts>=8 THEN RETURN jsonb_build_object('ok',false,'reason','retry_limit');END IF;
 -- Re-deliver unconfirmed work after expiry; committed reviewed counts are retained.
 UPDATE wl36_interval_frames SET state='pending' WHERE job_id=j.id AND state='delivered';
 UPDATE wl36_interval_jobs SET claim_token=tok,lease_until=now()+interval '15 minutes',attempts=attempts+1 WHERE id=j.id;
 RETURN jsonb_build_object('ok',true,'job_id',j.id,'tenant_id',t,'site_id',p_site,'interval_start',p_start,
  'claim_token',tok,'manifest',j.manifest,'expected_frames',(SELECT count(*) FROM wl36_interval_frames WHERE job_id=j.id),
  'remaining',(SELECT count(*) FROM wl36_interval_frames WHERE job_id=j.id AND state='pending'));
END $$;

-- Private helper: all subsequent operations lock and recheck the original site, permission, version and lease.
CREATE FUNCTION public.wl36_locked_job(p_site uuid,p_job uuid,p_token uuid)
RETURNS public.wl36_interval_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); j wl36_interval_jobs;
BEGIN
 SELECT * INTO j FROM wl36_interval_jobs WHERE id=p_job AND site_id=p_site AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR p_token IS NULL OR j.claim_token IS DISTINCT FROM p_token OR j.lease_until IS NULL
  OR j.lease_until<=now() OR j.finalized_at IS NOT NULL THEN
   RAISE EXCEPTION 'WL36 invalid claim' USING errcode='42501';
 END IF;
 IF j.manifest_hash<>md5(wl_review_manifest(p_site)::text) THEN RAISE EXCEPTION 'WL36 configuration changed' USING errcode='22023';END IF;
 RETURN j;
END $$;
CREATE FUNCTION public.wl36_next_frames(p_site uuid,p_job uuid,p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j wl36_interval_jobs:=wl36_locked_job(p_site,p_job,p_token);
BEGIN
 RETURN coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.captured_at,f.event_id)
  FROM (SELECT event_id,camera_id,captured_at FROM wl36_interval_frames WHERE job_id=j.id AND state='pending'
  ORDER BY captured_at,event_id LIMIT 6) f),'[]'::jsonb);
END $$;

-- Called only by the connector after scoped retrieval, not exposed as an MCP tool.
CREATE FUNCTION public.wl36_note_delivery(p_site uuid,p_job uuid,p_token uuid,p_results jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j wl36_interval_jobs:=wl36_locked_job(p_site,p_job,p_token); r jsonb; n int:=0;
BEGIN
 IF jsonb_typeof(p_results) IS DISTINCT FROM 'array' OR jsonb_array_length(p_results) NOT BETWEEN 1 AND 6
 THEN RAISE EXCEPTION 'WL36 invalid delivery batch';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_results) LOOP
  IF jsonb_typeof(r->'available') IS DISTINCT FROM 'boolean' OR jsonb_typeof(r->'event_id') IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION 'WL36 invalid delivery result';END IF;
  UPDATE wl36_interval_frames SET state=CASE WHEN (r->>'available')::boolean THEN 'delivered' ELSE 'unavailable' END
   WHERE job_id=j.id AND event_id=(r->>'event_id')::bigint AND state='pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'WL36 delivery outside pending manifest';END IF;
  n:=n+1;
 END LOOP;
 UPDATE wl36_interval_jobs SET lease_until=now()+interval '15 minutes' WHERE id=j.id;
 RETURN jsonb_build_object('ok',true,'processed',n);
END $$;
CREATE FUNCTION public.wl36_save_frames(p_site uuid,p_job uuid,p_token uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j wl36_interval_jobs:=wl36_locked_job(p_site,p_job,p_token); r jsonb; n int:=0; v int;
BEGIN
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 6
 THEN RAISE EXCEPTION 'WL36 invalid observation batch';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(r) k WHERE k NOT IN('event_id','people','note'))
   OR jsonb_typeof(r->'event_id') IS DISTINCT FROM 'number'
   OR jsonb_typeof(r->'people') IS NULL OR jsonb_typeof(r->'people') NOT IN('number','null')
   OR coalesce(length(r->>'note'),0)>500 OR (r->>'note' IS NOT NULL AND NOT wl_review_owner_text_ok(r->>'note'))
   THEN RAISE EXCEPTION 'WL36 invalid observation';END IF;
  v:=(r->>'people')::int;
  IF v IS NOT NULL AND ((r->>'people')::numeric<>v OR v NOT BETWEEN 0 AND 500)
   THEN RAISE EXCEPTION 'WL36 invalid visible count';END IF;
  UPDATE wl36_interval_frames SET state=CASE WHEN v IS NULL THEN 'unclear' ELSE 'reviewed' END,people=v,note=r->>'note'
   WHERE job_id=j.id AND event_id=(r->>'event_id')::bigint AND state='delivered';
  IF NOT FOUND THEN RAISE EXCEPTION 'WL36 observation outside delivered manifest';END IF;
  n:=n+1;
 END LOOP;
 UPDATE wl36_interval_jobs SET lease_until=now()+interval '15 minutes' WHERE id=j.id;
 RETURN jsonb_build_object('ok',true,'saved',n);
END $$;
CREATE FUNCTION public.wl36_finish_interval(p_site uuid,p_job uuid,p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j wl36_interval_jobs:=wl36_locked_job(p_site,p_job,p_token); total int; qualified int; missing int; cams int; covered int; s text; receipt uuid:=gen_random_uuid();
BEGIN
 SELECT count(*),count(*) FILTER(WHERE state='reviewed'),count(*) FILTER(WHERE state IN('pending','delivered')),
 count(DISTINCT camera_id) FILTER(WHERE state='reviewed') INTO total,qualified,missing,covered
 FROM wl36_interval_frames WHERE job_id=j.id;
 IF missing>0 THEN RETURN jsonb_build_object('ok',false,'reason','pending_frames','remaining',missing);END IF;
 cams:=jsonb_array_length(j.manifest->'cameras');
 s:=CASE WHEN qualified=0 THEN 'unavailable' WHEN qualified=total AND covered=cams AND cams>0 THEN 'complete' ELSE 'partial' END;
 UPDATE wl36_interval_jobs SET status=s,receipt_id=receipt,finalized_at=now(),claim_token=NULL,lease_until=NULL WHERE id=j.id;
 RETURN jsonb_build_object('ok',true,'receipt_id',receipt,'job_id',j.id,'site_id',p_site,'tenant_id',j.tenant_id,
 'interval_start',j.interval_start,'status',s,'expected_frames',total,'qualified_frames',qualified,
 'expected_cameras',cams,'represented_cameras',covered);
END $$;

CREATE FUNCTION public.wl36_read_hour(p_site uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); slots jsonb; rows jsonb; complete boolean;
BEGIN
 IF p_hour IS NULL OR p_hour<>date_trunc('hour',p_hour,'UTC') OR p_hour+interval '1 hour'>now()
 THEN RAISE EXCEPTION 'WL36 invalid completed hour';END IF;
 SELECT jsonb_agg(jsonb_build_object('interval_start',g,'receipt_id',j.receipt_id,
 'manifest_hash',j.manifest_hash,'status',coalesce(j.status,'missing')) ORDER BY g),
 count(j.receipt_id)=4 AND count(*) FILTER(WHERE j.status='complete')=4 AND count(DISTINCT j.manifest_hash)=1
 INTO slots,complete FROM generate_series(p_hour,p_hour+interval '45 minutes',interval '15 minutes') g
 LEFT JOIN wl36_interval_jobs j ON j.site_id=p_site AND j.tenant_id=t AND j.interval_start=g AND j.finalized_at IS NOT NULL;
 WITH grouped AS (
 SELECT f.camera_id,max(f.people) peak,avg(f.people) sample_avg,count(*) n
 FROM wl36_interval_frames f JOIN wl36_interval_jobs j ON j.id=f.job_id
 WHERE j.site_id=p_site AND j.tenant_id=t AND j.interval_start>=p_hour AND j.interval_start<p_hour+interval '1 hour'
 AND j.finalized_at IS NOT NULL AND f.state='reviewed'
 GROUP BY f.camera_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',camera_id,'observed_peak',peak,'observed_sample_average',sample_avg,
 'sample_count',n) ORDER BY camera_id),'[]'::jsonb) INTO rows FROM grouped;
 RETURN jsonb_build_object('site_id',p_site,'tenant_id',t,'hour_start',p_hour,'intervals',slots,
 'occupancy_review_complete',complete,'occupancy',rows,'status','provisional',
 'note','Occupancy measurements only; custom metrics and business rollup not yet enabled. Not continuous coverage.');
END $$;

REVOKE ALL ON FUNCTION public.wl36_locked_job(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
REVOKE ALL ON FUNCTION public.wl36_claim_interval(uuid,timestamptz),public.wl36_next_frames(uuid,uuid,uuid),
 public.wl36_note_delivery(uuid,uuid,uuid,jsonb),public.wl36_save_frames(uuid,uuid,uuid,jsonb),public.wl36_finish_interval(uuid,uuid,uuid),
 public.wl36_read_hour(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl36_claim_interval(uuid,timestamptz),public.wl36_next_frames(uuid,uuid,uuid),
 public.wl36_note_delivery(uuid,uuid,uuid,jsonb),public.wl36_save_frames(uuid,uuid,uuid,jsonb),public.wl36_finish_interval(uuid,uuid,uuid),
 public.wl36_read_hour(uuid,timestamptz) TO watchlog_reviewer;
