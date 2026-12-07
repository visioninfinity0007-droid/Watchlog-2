-- WL36 occupancy processing on explicitly managed sites requires current and full-slot authorization.
-- Legacy/unmanaged sites retain the original manifest and behavior. No grants or enrollment are created.
CREATE FUNCTION public.wl36_occupancy_manifest(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE m jsonb:=wl_review_manifest(p_site); cams jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=p_site) THEN RETURN m;END IF;
 SELECT coalesce(jsonb_agg(v||jsonb_build_object('occupancy_authorized_from',extract(epoch from e.starts_at),
  'occupancy_authorized_until',extract(epoch from e.ends_at)) ORDER BY v->>'camera_id'),'[]'::jsonb) INTO cams
 FROM jsonb_array_elements(m->'cameras') v
 JOIN cameras c ON c.id=(v->>'camera_id')::uuid AND c.site_id=p_site AND c.tenant_id=(m->>'tenant_id')::uuid
 JOIN camera_feature_entitlements e ON e.camera_id=c.id AND e.feature_key='occupancy'
 WHERE c.is_configured AND c.analytics_enabled AND coalesce(c.is_canonical,true)
 AND NOT coalesce(c.image_review_excluded,false) AND e.enabled AND e.starts_at<=now()
 AND (e.ends_at IS NULL OR e.ends_at>now())
 AND (p_start IS NULL OR (e.starts_at<=p_start AND (e.ends_at IS NULL OR e.ends_at>=p_start+interval '15 minutes')));
 -- The current WL36 numerical contract supports visible occupancy only. Other analytics are not authorized by this grant.
 RETURN m||jsonb_build_object('cameras',cams,'custom_metrics','[]'::jsonb,'active_monitoring_rules','[]'::jsonb,
  'restaurant',NULL,'entitlement_scope','managed_occupancy_only',
  'registry_policy','Only authorized visible occupancy is supported here; other features require a separate validated contract.');
END $$;
REVOKE ALL ON FUNCTION public.wl36_occupancy_manifest(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl36_current_job_scope(j public.wl36_interval_jobs)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT NOT EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=j.site_id)
 OR j.manifest_hash=md5(wl36_occupancy_manifest(j.site_id,j.interval_start)::text)
$$;
REVOKE ALL ON FUNCTION public.wl36_current_job_scope(public.wl36_interval_jobs) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;


CREATE OR REPLACE FUNCTION public.wl36_claim_interval(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb; j wl36_interval_jobs; new_id uuid; prior_id uuid; prior_revision int; prior_intelligence jsonb; tok uuid:=gen_random_uuid();
BEGIN
 IF p_start IS NULL OR p_start<>date_bin(interval '15 minutes',p_start,'2000-01-01 UTC'::timestamptz)
   OR p_start+interval '20 minutes'>now() OR p_start<now()-interval '48 hours' THEN
   RAISE EXCEPTION 'WL36 requires settled completed interval in last 48h' USING errcode='22023';
 END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 m:=wl36_occupancy_manifest(p_site,p_start);
 IF m->>'entitlement_scope'='managed_occupancy_only' AND jsonb_array_length(m->'cameras')=0 THEN RETURN jsonb_build_object('ok',false,'reason','no_authorized_occupancy_cameras');END IF;
 IF m->>'business_type' IS NULL OR m->>'analytics_config_version' IS NULL THEN
   RETURN jsonb_build_object('ok',false,'reason','business_context_not_configured');
 END IF;
 -- Serialize new revisions per site and interval, including initially absent jobs.
 PERFORM pg_advisory_xact_lock(hashtextextended('wl36-interval:'||p_site::text||':'||extract(epoch FROM p_start)::text,36));
 SELECT * INTO j FROM wl36_interval_jobs WHERE site_id=p_site AND tenant_id=t AND interval_start=p_start
 ORDER BY revision DESC LIMIT 1 FOR UPDATE;
 IF FOUND THEN
   IF j.manifest_hash<>md5(m::text) THEN RETURN jsonb_build_object('ok',false,'reason','configuration_changed'); END IF;
   IF j.finalized_at IS NOT NULL THEN
     -- Do not mutate a published receipt. New distinct evidence or newly usable evidence creates a revision.
     IF NOT EXISTS (
       SELECT 1 FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
       LEFT JOIN wl36_interval_frames f ON f.job_id=j.id AND f.event_id=n.event_id
       WHERE n.tenant_id=t AND n.site_id=p_site AND n.captured_at>=p_start AND n.captured_at<p_start+interval '15 minutes'
       AND c.is_configured AND NOT coalesce(c.image_review_excluded,false) AND (m->>'entitlement_scope' IS DISTINCT FROM 'managed_occupancy_only' OR EXISTS(SELECT 1 FROM jsonb_array_elements(m->'cameras') a WHERE a->>'camera_id'=c.id::text)) AND n.image IS NOT NULL AND octet_length(n.image)>0
       AND (f.event_id IS NULL OR f.state='unavailable')
     ) THEN RETURN jsonb_build_object('ok',false,'reason','already_finalized','receipt_id',j.receipt_id,'status',j.status,'revision',j.revision);END IF;
     IF j.revision>=4 THEN RETURN jsonb_build_object('ok',false,'reason','revision_limit');END IF;
     prior_id:=j.id;prior_revision:=j.revision;
     INSERT INTO wl36_interval_jobs(tenant_id,site_id,interval_start,manifest,manifest_hash,revision,supersedes_job_id)
       VALUES(t,p_site,p_start,m,md5(m::text),prior_revision+1,prior_id) RETURNING id INTO new_id;
   END IF;
 ELSE
   INSERT INTO wl36_interval_jobs(tenant_id,site_id,interval_start,manifest,manifest_hash)
   VALUES(t,p_site,p_start,m,md5(m::text)) RETURNING id INTO new_id;
 END IF;
 IF new_id IS NOT NULL THEN
   SELECT * INTO STRICT j FROM wl36_interval_jobs WHERE id=new_id FOR UPDATE;
   -- Carry forward inspected counts/notes exactly; re-open only previously unavailable or newly arrived evidence.
   IF prior_id IS NOT NULL THEN
     INSERT INTO wl36_interval_frames(job_id,event_id,camera_id,captured_at,state,people,note)
       SELECT j.id,event_id,camera_id,captured_at,CASE WHEN state='unavailable' THEN 'pending' ELSE state END,people,note
       FROM wl36_interval_frames WHERE job_id=prior_id;
   END IF;
   INSERT INTO wl36_interval_frames(job_id,event_id,camera_id,captured_at)
   SELECT DISTINCT ON(n.event_id) j.id,n.event_id,n.camera_id,n.captured_at FROM snapshots n
   JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
   WHERE n.tenant_id=t AND n.site_id=p_site AND n.captured_at>=p_start AND n.captured_at<p_start+interval '15 minutes'
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false) AND (m->>'entitlement_scope' IS DISTINCT FROM 'managed_occupancy_only' OR EXISTS(SELECT 1 FROM jsonb_array_elements(m->'cameras') a WHERE a->>'camera_id'=c.id::text)) AND n.image IS NOT NULL AND octet_length(n.image)>0
   ORDER BY n.event_id,n.captured_at,n.id ON CONFLICT(job_id,event_id) DO NOTHING;
 END IF;
 IF j.lease_until>now() THEN RETURN jsonb_build_object('ok',false,'reason','claimed');END IF;
 IF j.attempts>=8 THEN RETURN jsonb_build_object('ok',false,'reason','retry_limit');END IF;
 SELECT jsonb_build_object('summary',i.summary,'observations',i.observations,'attention',i.attention,'metric_notes',i.metric_notes,
   'receipt_id',i.receipt_id) INTO prior_intelligence FROM wl36_interval_intelligence i WHERE i.job_id=j.supersedes_job_id;
 -- Re-deliver unconfirmed work after expiry; committed reviewed counts are retained.
 UPDATE wl36_interval_frames SET state='pending' WHERE job_id=j.id AND state='delivered';
 UPDATE wl36_interval_jobs SET claim_token=tok,lease_until=now()+interval '15 minutes',attempts=attempts+1 WHERE id=j.id;
 RETURN jsonb_build_object('ok',true,'job_id',j.id,'tenant_id',t,'site_id',p_site,'interval_start',p_start,
  'claim_token',tok,'manifest',j.manifest,'revision',j.revision,'previous_intelligence',prior_intelligence,'expected_frames',(SELECT count(*) FROM wl36_interval_frames WHERE job_id=j.id),
  'remaining',(SELECT count(*) FROM wl36_interval_frames WHERE job_id=j.id AND state='pending'));
END $$;

CREATE OR REPLACE FUNCTION public.wl36_locked_job(p_site uuid,p_job uuid,p_token uuid)
RETURNS public.wl36_interval_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); j wl36_interval_jobs;
BEGIN
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 SELECT * INTO j FROM wl36_interval_jobs WHERE id=p_job AND site_id=p_site AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR p_token IS NULL OR j.claim_token IS DISTINCT FROM p_token OR j.lease_until IS NULL
  OR j.lease_until<=now() OR j.finalized_at IS NOT NULL THEN
   RAISE EXCEPTION 'WL36 invalid claim' USING errcode='42501';
 END IF;
 IF j.manifest_hash<>md5(wl36_occupancy_manifest(p_site,j.interval_start)::text) THEN RAISE EXCEPTION 'WL36 configuration changed' USING errcode='22023';END IF;
 RETURN j;
END $$;

CREATE OR REPLACE FUNCTION public.wl36_interval_workload(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb; j wl36_interval_jobs;
 eligible integer; eligible_cameras integer; saved integer:=0; unfinished integer:=0;
 newly_available integer:=0; n integer; reason text;
BEGIN
 IF p_start IS NULL OR p_start<>date_bin(interval '15 minutes',p_start,'2000-01-01 UTC'::timestamptz)
 OR p_start+interval '20 minutes'>now() OR p_start<now()-interval '48 hours'
 THEN RAISE EXCEPTION 'WL36 requires settled completed interval in last 48h';END IF;
 m:=wl36_occupancy_manifest(p_site,p_start);
 IF m->>'entitlement_scope'='managed_occupancy_only' AND jsonb_array_length(m->'cameras')=0 THEN RETURN jsonb_build_object('ok',false,'reason','no_authorized_occupancy_cameras');END IF;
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
   AND (m->>'entitlement_scope' IS DISTINCT FROM 'managed_occupancy_only' OR EXISTS(SELECT 1 FROM jsonb_array_elements(m->'cameras') a WHERE a->>'camera_id'=c.id::text))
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

CREATE OR REPLACE FUNCTION public.wl36_recovery_intervals(p_site uuid,p_limit integer DEFAULT 2)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb:=wl36_occupancy_manifest(p_site,NULL); result jsonb;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'WL36 invalid recovery limit';END IF;
 WITH evidence AS (
  SELECT date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz) slot,n.event_id
  FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
  WHERE n.site_id=p_site AND n.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false)
  AND n.captured_at>=now()-interval '47 hours 45 minutes'
  AND n.captured_at<date_bin(interval '15 minutes',now()-interval '5 minutes','2000-01-01 UTC'::timestamptz)-interval '15 minutes'
  AND (m->>'entitlement_scope' IS DISTINCT FROM 'managed_occupancy_only' OR EXISTS(SELECT 1 FROM jsonb_array_elements(wl36_occupancy_manifest(p_site,date_bin(interval '15 minutes',n.captured_at,'2000-01-01 UTC'::timestamptz))->'cameras') a WHERE a->>'camera_id'=c.id::text))
  AND n.image IS NOT NULL AND octet_length(n.image)>0
 ), slots AS (SELECT DISTINCT slot FROM evidence), candidates AS (
  SELECT s.slot,j.id,j.revision,j.attempts,j.finalized_at,
   CASE WHEN j.id IS NULL THEN 'missing' WHEN j.finalized_at IS NULL THEN 'interrupted' ELSE 'late_evidence' END reason
  FROM slots s LEFT JOIN LATERAL (
   SELECT r.* FROM wl36_interval_jobs r WHERE r.site_id=p_site AND r.tenant_id=t AND r.interval_start=s.slot
   ORDER BY revision DESC LIMIT 1) j ON true
  WHERE s.slot>=now()-interval '48 hours'
  AND (j.id IS NULL OR (j.manifest_hash=md5(wl36_occupancy_manifest(p_site,s.slot)::text) AND (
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

CREATE OR REPLACE FUNCTION public.wl36_read_hour(p_site uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); slots jsonb; rows jsonb; complete boolean;
BEGIN
 IF p_hour IS NULL OR p_hour<>date_trunc('hour',p_hour,'UTC') OR p_hour+interval '1 hour'>now()
 THEN RAISE EXCEPTION 'WL36 invalid completed hour';END IF;
 SELECT jsonb_agg(jsonb_build_object('interval_start',g,'receipt_id',j.receipt_id,
 'manifest_hash',j.manifest_hash,'status',coalesce(j.status,'missing')) ORDER BY g),
 count(j.receipt_id)=4 AND count(*) FILTER(WHERE j.status='complete')=4 AND count(DISTINCT j.manifest_hash)=1
 INTO slots,complete FROM generate_series(p_hour,p_hour+interval '45 minutes',interval '15 minutes') g
 LEFT JOIN LATERAL (SELECT r.* FROM wl36_interval_jobs r WHERE r.site_id=p_site AND r.tenant_id=t AND r.interval_start=g AND r.finalized_at IS NOT NULL ORDER BY r.revision DESC LIMIT 1) j ON wl36_current_job_scope(j);
 WITH grouped AS (
 SELECT f.camera_id,max(f.people) peak,avg(f.people) sample_avg,count(*) n
 FROM wl36_interval_frames f JOIN wl36_interval_jobs j ON j.id=f.job_id
 WHERE j.site_id=p_site AND j.tenant_id=t AND j.interval_start>=p_hour AND j.interval_start<p_hour+interval '1 hour'
 AND j.finalized_at IS NOT NULL AND wl36_current_job_scope(j) AND f.state='reviewed'
 AND j.revision=(SELECT max(k.revision) FROM wl36_interval_jobs k WHERE k.site_id=j.site_id AND k.tenant_id=j.tenant_id AND k.interval_start=j.interval_start AND k.finalized_at IS NOT NULL)
 GROUP BY f.camera_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',camera_id,'observed_peak',peak,'observed_sample_average',sample_avg,
 'sample_count',n) ORDER BY camera_id),'[]'::jsonb) INTO rows FROM grouped;
 RETURN jsonb_build_object('site_id',p_site,'tenant_id',t,'hour_start',p_hour,'intervals',slots,
 'occupancy_review_complete',complete,'occupancy',rows,'status','provisional',
 'note','Occupancy measurements only; custom metrics and business rollup not yet enabled. Not continuous coverage.');
END $$;

CREATE OR REPLACE FUNCTION public.wl36_prepare_hour(p_site uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); base jsonb; quarters jsonb; payload jsonb; scope_count int; coverage jsonb;
BEGIN
 base:=wl36_read_hour(p_site,p_hour);
 WITH slots AS (
 SELECT g AS slot,j.id,j.receipt_id,j.manifest_hash,j.status,j.manifest,i.summary,i.observations,i.attention,i.metric_notes
 FROM generate_series(p_hour,p_hour+interval '45 minutes',interval '15 minutes') g
 LEFT JOIN LATERAL (SELECT r.* FROM wl36_interval_jobs r WHERE r.site_id=p_site AND r.tenant_id=t AND r.interval_start=g AND r.finalized_at IS NOT NULL ORDER BY r.revision DESC LIMIT 1) j ON wl36_current_job_scope(j)
 LEFT JOIN wl36_interval_intelligence i ON i.job_id=j.id AND i.receipt_id=j.receipt_id
 ), packed AS (
 SELECT s.slot,jsonb_build_object('interval_start',s.slot,'receipt_id',s.receipt_id,
  'manifest_hash',s.manifest_hash,'category',s.manifest->'business_type','config_version',s.manifest->'analytics_config_version',
  'status',CASE WHEN s.summary IS NULL THEN 'missing_intelligence' ELSE s.status END,
  'camera_manifest',s.manifest->'cameras','summary',s.summary,'observations',s.observations,'attention',s.attention,'metric_notes',s.metric_notes,
  'occupancy',coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',cam,'peak',peak,'sample_sum',ss,'sample_count',n) ORDER BY cam)
   FROM (SELECT f.camera_id cam,max(f.people) peak,sum(f.people) ss,count(*) n FROM wl36_interval_frames f
    WHERE f.job_id=s.id AND f.state='reviewed' GROUP BY f.camera_id) a),'[]'::jsonb)) val
 FROM slots s
 )
 SELECT jsonb_agg(val ORDER BY slot) INTO quarters FROM packed;
 SELECT count(DISTINCT q->>'manifest_hash'),jsonb_build_object('expected_quarters',4,
 'saved_quarters',count(*) FILTER(WHERE q->>'summary' IS NOT NULL),
 'complete_quarters',count(*) FILTER(WHERE q->>'status'='complete'),
 'unknown_quarters',count(*) FILTER(WHERE q->>'status'<>'complete'))
 INTO scope_count,coverage FROM jsonb_array_elements(quarters) q;
 IF scope_count>1 THEN
  base:=base||jsonb_build_object('occupancy','[]'::jsonb,'occupancy_review_complete',false);
 END IF;
 payload:=base||jsonb_build_object('schema','wl36-hour-input-v1','quarters',quarters,'coverage',coverage,'configuration_consistent',scope_count=1,
  'status','provisional','note','Only occupancy and qualitative observations qualified; full custom metrics and publication not enabled.');
 RETURN payload||jsonb_build_object('source_hash',md5(payload::text));
END $$;

CREATE OR REPLACE FUNCTION public.wl36_prepare_day(p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); cal jsonb; partitions jsonb; occ jsonb; payload jsonb; boundary boolean; day_from timestamptz; day_to timestamptz; scope_count int; coverage jsonb;
BEGIN
 IF p_date IS NULL THEN RAISE EXCEPTION 'WL36 business date required';END IF;
 cal:=wl_calendar_day_checked(t,p_site,p_date);
 SELECT min((w->>'from')::timestamptz),max((w->>'to')::timestamptz) INTO day_from,day_to FROM jsonb_array_elements(cal->'windows') w;
 cal:=cal||jsonb_build_object('schema','business-day-v2','site_id',p_site,'from',day_from,'to',day_to,'complete',coalesce(cal->>'state'='scheduled' AND day_to<=now(),false));
 IF cal->>'state' IS DISTINCT FROM 'scheduled' OR cal->>'complete' IS DISTINCT FROM 'true' THEN
  RETURN jsonb_build_object('status','not_eligible','site_id',p_site,'business_date',p_date,'calendar',cal);
 END IF;
 SELECT EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w WHERE
  (w->>'from')::timestamptz<>date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz)
  OR (w->>'to')::timestamptz<>date_bin(interval '15 minutes',(w->>'to')::timestamptz,'2000-01-01 UTC'::timestamptz)) INTO boundary;
 WITH expected AS (
 SELECT DISTINCT q AS slot FROM jsonb_array_elements(cal->'windows') w
 CROSS JOIN LATERAL generate_series(date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz),
 (w->>'to')::timestamptz,interval '15 minutes') q
 WHERE q>=(w->>'from')::timestamptz AND q+interval '15 minutes'<=(w->>'to')::timestamptz
 ), linked AS (
 SELECT e.slot,h.id,h.revision,h.source_hash,CASE WHEN latest.receipt_id::text IS NOT DISTINCT FROM quarter.val->>'receipt_id' THEN quarter.val END AS val,
  latest.receipt_id::text IS DISTINCT FROM quarter.val->>'receipt_id' AS stale
 FROM expected e
 LEFT JOIN LATERAL (SELECT r.id,r.revision,r.source_hash,r.inputs FROM wl36_hour_receipts r
 WHERE r.site_id=p_site AND r.tenant_id=t AND r.hour_start=date_trunc('hour',e.slot,'UTC')
 ORDER BY r.revision DESC LIMIT 1) h ON true
 LEFT JOIN LATERAL (SELECT value val FROM jsonb_array_elements(h.inputs->'quarters')
 WHERE (value->>'interval_start')::timestamptz=e.slot) quarter ON true
 LEFT JOIN LATERAL (SELECT j.receipt_id,j.manifest_hash FROM wl36_interval_jobs j JOIN wl36_interval_intelligence i ON i.job_id=j.id AND i.receipt_id=j.receipt_id
 WHERE j.site_id=p_site AND j.tenant_id=t AND j.interval_start=e.slot AND j.finalized_at IS NOT NULL ORDER BY j.revision DESC LIMIT 1) latest ON (NOT EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=p_site) OR latest.manifest_hash=md5(wl36_occupancy_manifest(p_site,e.slot)::text))
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('interval_start',slot,'hour_receipt_id',id,'hour_revision',revision,
 'hour_source_hash',source_hash,'stale_hour',stale,'quarter',val) ORDER BY slot),'[]'::jsonb) INTO partitions FROM linked;
 WITH counts AS (
 SELECT a->>'camera_id' cam,(a->>'peak')::numeric peak,(a->>'sample_sum')::numeric ss,(a->>'sample_count')::int n
 FROM jsonb_array_elements(partitions) p CROSS JOIN LATERAL jsonb_array_elements(coalesce(p#>'{quarter,occupancy}','[]'::jsonb)) a
 WHERE p#>>'{quarter,summary}' IS NOT NULL
 ), grouped AS (
 SELECT cam,max(peak) peak,sum(ss)/nullif(sum(n),0) avg_people,sum(n) n FROM counts GROUP BY cam
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',cam,'observed_peak',peak,'observed_sample_average',avg_people,'sample_count',n) ORDER BY cam),'[]'::jsonb)
 INTO occ FROM grouped;
 SELECT count(DISTINCT p#>>'{quarter,manifest_hash}'),jsonb_build_object('expected_quarters',count(*),
 'saved_quarters',count(*) FILTER(WHERE p#>>'{quarter,summary}' IS NOT NULL),
 'complete_quarters',count(*) FILTER(WHERE p#>>'{quarter,status}'='complete'),
 'stale_quarters',count(*) FILTER(WHERE p->>'stale_hour'='true'),
 'unknown_quarters',count(*) FILTER(WHERE p#>>'{quarter,status}' IS DISTINCT FROM 'complete'))
 INTO scope_count,coverage FROM jsonb_array_elements(partitions) p;
 IF scope_count>1 THEN occ:='[]'::jsonb;END IF;
 payload:=jsonb_build_object('schema','wl36-day-input-v1','site_id',p_site,'tenant_id',t,'business_date',p_date,
 'calendar',cal,'quarters',partitions,'occupancy',occ,'coverage',coverage,'configuration_consistent',scope_count=1,'unaligned_boundary',boundary,'status','provisional',
 'note','Only observed occupancy and qualitative observations. Business metric, full coverage and publication gates remain.');
 RETURN payload||jsonb_build_object('source_hash',md5(payload::text));
END $$;

CREATE OR REPLACE FUNCTION public.wl36_preview_business_measurements(p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); d wl36_day_receipts; current_inputs jsonb; manifest jsonb;
 rows jsonb; coverage jsonb; pending_metrics jsonb;
BEGIN
 IF p_date IS NULL THEN RAISE EXCEPTION 'WL36 business date required';END IF;
 SELECT * INTO d FROM wl36_day_receipts WHERE site_id=p_site AND tenant_id=t AND business_date=p_date ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','no_saved_daily_intelligence');END IF;
 current_inputs:=wl36_prepare_day(p_site,p_date);
 IF current_inputs->>'source_hash' IS DISTINCT FROM d.source_hash THEN
  RETURN jsonb_build_object('ok',false,'reason','daily_inputs_changed');END IF;
 manifest:=wl36_occupancy_manifest(p_site,NULL);
 IF d.inputs->>'configuration_consistent' IS DISTINCT FROM 'true'
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(d.inputs->'quarters') q
  WHERE q#>>'{quarter,summary}' IS NOT NULL AND q#>>'{quarter,manifest_hash}' IS DISTINCT FROM md5(wl36_occupancy_manifest(p_site,(q->>'interval_start')::timestamptz)::text))
 THEN RETURN jsonb_build_object('ok',false,'reason','configuration_changed_or_mixed');END IF;
 -- Current authorization and frozen camera roles must agree; retain view-level semantics.
 WITH qualified AS (
  SELECT o, c, row_number() OVER(ORDER BY c->>'camera_id') AS n
  FROM jsonb_array_elements(d.inputs->'occupancy') o
  JOIN LATERAL (SELECT value c FROM jsonb_array_elements(manifest->'cameras')
    WHERE value->>'camera_id'=o->>'camera_id') cam ON true
  WHERE jsonb_typeof(o->'sample_count')='number' AND (o->>'sample_count')::numeric>0
   AND jsonb_typeof(o->'observed_peak')='number' AND (o->>'observed_peak')::numeric>=0
   AND (o->>'observed_peak')::numeric=trunc((o->>'observed_peak')::numeric)
   AND jsonb_typeof(o->'observed_sample_average')='number'
   AND (o->>'observed_sample_average')::numeric BETWEEN 0 AND (o->>'observed_peak')::numeric
 ), projected AS (
  SELECT n,1 AS ord,jsonb_build_object('key','view_peak:'||(o->>'camera_id'),
    'label','Peak people seen at once - '||(c->>'camera'),'value',o->'observed_peak',
    'unit','people in one view','denominator',o->'sample_count','denominator_unit','qualified camera observations',
    'camera_id',o->'camera_id','purpose',c->'purpose') AS item FROM qualified
  UNION ALL
  SELECT n,2,jsonb_build_object('key','view_sample_avg:'||(o->>'camera_id'),
    'label','Average people in observed views - '||(c->>'camera'),'value',round((o->>'observed_sample_average')::numeric,2),
    'unit','people in one view','denominator',o->'sample_count','denominator_unit','qualified camera observations',
    'camera_id',o->'camera_id','purpose',c->'purpose') FROM qualified
 )
 SELECT coalesce(jsonb_agg(item ORDER BY n,ord),'[]'::jsonb) INTO rows FROM projected;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',m->>'key','label',m->>'label',
  'value',NULL,'status','unknown','note','No qualified numerical measurement in this pilot.') ORDER BY m->>'key'),'[]'::jsonb)
 INTO pending_metrics FROM jsonb_array_elements(manifest->'custom_metrics') m;
 -- Review completeness counts are not monitored seconds. Do not synthesize a coverage ratio.
 coverage:=jsonb_build_object('known',false,'coverage_ratio',NULL,'coverage_basis',NULL);
 RETURN jsonb_build_object('ok',true,'shadow',true,'status','provisional','receipt_id',d.id,
  'revision',d.revision,'source_hash',d.source_hash,'review_completeness',d.inputs->'coverage',
  'summary',d.summary,'custom_metrics',pending_metrics,
  'business_measurements',jsonb_build_object('schema','business-measurements-v1','site_id',p_site,'date',p_date,
   'site_type',manifest->>'business_type','window',d.inputs->'calendar','measurements',rows,'coverage',coverage,
   'note','Figures describe represented camera observations only, not unique people, attendance, continuous monitoring or complete site totals.'));
END $$;
ALTER FUNCTION public.wl36_prepare_hour(uuid,timestamptz) SET timezone TO 'UTC';
ALTER FUNCTION public.wl36_prepare_day(uuid,date) SET timezone TO 'UTC';
ALTER FUNCTION public.wl36_read_hour(uuid,timestamptz) SET timezone TO 'UTC';
