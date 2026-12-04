-- WL36 late-arrival revisions: retain historical receipts and reviewed evidence; only newer work is analyzed.
ALTER TABLE public.wl36_interval_jobs ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 4),
 ADD COLUMN supersedes_job_id uuid REFERENCES public.wl36_interval_jobs(id) ON DELETE CASCADE;
ALTER TABLE public.wl36_interval_jobs DROP CONSTRAINT wl36_interval_jobs_site_id_interval_start_key;
ALTER TABLE public.wl36_interval_jobs ADD UNIQUE(site_id,interval_start,revision);
CREATE OR REPLACE FUNCTION public.wl36_claim_interval(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); m jsonb; j wl36_interval_jobs; new_id uuid; prior_id uuid; prior_revision int; prior_intelligence jsonb; tok uuid:=gen_random_uuid();
BEGIN
 IF p_start IS NULL OR p_start<>date_bin(interval '15 minutes',p_start,'2000-01-01 UTC'::timestamptz)
   OR p_start+interval '20 minutes'>now() OR p_start<now()-interval '48 hours' THEN
   RAISE EXCEPTION 'WL36 requires settled completed interval in last 48h' USING errcode='22023';
 END IF;
 m:=wl_review_manifest(p_site);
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
       AND c.is_configured AND NOT coalesce(c.image_review_excluded,false) AND n.image IS NOT NULL AND octet_length(n.image)>0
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
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false) AND n.image IS NOT NULL AND octet_length(n.image)>0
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
 LEFT JOIN LATERAL (SELECT r.* FROM wl36_interval_jobs r WHERE r.site_id=p_site AND r.tenant_id=t AND r.interval_start=g AND r.finalized_at IS NOT NULL ORDER BY r.revision DESC LIMIT 1) j ON true;
 WITH grouped AS (
 SELECT f.camera_id,max(f.people) peak,avg(f.people) sample_avg,count(*) n
 FROM wl36_interval_frames f JOIN wl36_interval_jobs j ON j.id=f.job_id
 WHERE j.site_id=p_site AND j.tenant_id=t AND j.interval_start>=p_hour AND j.interval_start<p_hour+interval '1 hour'
 AND j.finalized_at IS NOT NULL AND f.state='reviewed'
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
DECLARE t uuid:=wl_review_site_guard(p_site); base jsonb; quarters jsonb; payload jsonb;
BEGIN
 base:=wl36_read_hour(p_site,p_hour);
 WITH slots AS (
 SELECT g AS slot,j.id,j.receipt_id,j.manifest_hash,j.status,j.manifest,i.summary,i.observations,i.attention,i.metric_notes
 FROM generate_series(p_hour,p_hour+interval '45 minutes',interval '15 minutes') g
 LEFT JOIN LATERAL (SELECT r.* FROM wl36_interval_jobs r WHERE r.site_id=p_site AND r.tenant_id=t AND r.interval_start=g AND r.finalized_at IS NOT NULL ORDER BY r.revision DESC LIMIT 1) j ON true
 LEFT JOIN wl36_interval_intelligence i ON i.job_id=j.id AND i.receipt_id=j.receipt_id
 ), packed AS (
 SELECT s.slot,jsonb_build_object('interval_start',s.slot,'receipt_id',s.receipt_id,
  'manifest_hash',s.manifest_hash,'category',s.manifest->'business_type','config_version',s.manifest->'analytics_config_version',
  'status',CASE WHEN s.summary IS NULL THEN 'missing_intelligence' ELSE s.status END,
  'summary',s.summary,'observations',s.observations,'attention',s.attention,'metric_notes',s.metric_notes,
  'occupancy',coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',cam,'peak',peak,'sample_sum',ss,'sample_count',n) ORDER BY cam)
   FROM (SELECT f.camera_id cam,max(f.people) peak,sum(f.people) ss,count(*) n FROM wl36_interval_frames f
    WHERE f.job_id=s.id AND f.state='reviewed' GROUP BY f.camera_id) a),'[]'::jsonb)) val
 FROM slots s
 )
 SELECT jsonb_agg(val ORDER BY slot) INTO quarters FROM packed;
 payload:=base||jsonb_build_object('schema','wl36-hour-input-v1','quarters',quarters,
  'status','provisional','note','Only occupancy and qualitative observations qualified; full custom metrics and publication not enabled.');
 RETURN payload||jsonb_build_object('source_hash',md5(payload::text));
END $$;
CREATE OR REPLACE FUNCTION public.wl36_dispatch_receipt(p_site uuid,p_stage text,p_start timestamptz,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); j wl36_interval_jobs; h wl36_hour_receipts; d wl36_day_receipts;
 cat text; ver text; first_at timestamptz; last_at timestamptz; ncat int; nver int;
BEGIN
 IF p_stage='interval' AND p_start IS NOT NULL AND p_date IS NULL THEN
  SELECT jobs.* INTO j FROM wl36_interval_jobs jobs JOIN wl36_interval_intelligence i ON i.job_id=jobs.id AND i.receipt_id=jobs.receipt_id
   WHERE jobs.site_id=p_site AND jobs.tenant_id=t AND jobs.interval_start=p_start AND jobs.finalized_at IS NOT NULL ORDER BY jobs.revision DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('found',false);END IF;
  RETURN jsonb_build_object('found',true,'receiptId',j.receipt_id,'stage',p_stage,'tenantId',t,'siteId',p_site,
   'startUtc',j.interval_start,'endUtc',j.interval_start+interval '15 minutes','businessDate',NULL,
   'category',j.manifest->>'business_type','configVersion',j.manifest->>'analytics_config_version','status','partial',
   'reviewStatus',j.status,'revision',j.revision,'shadow',true);
 ELSIF p_stage='hour' AND p_start IS NOT NULL AND p_date IS NULL THEN
  SELECT * INTO h FROM wl36_hour_receipts WHERE site_id=p_site AND tenant_id=t AND hour_start=p_start ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('found',false);END IF;
  SELECT min(q->>'category'),min(q->>'config_version'),count(DISTINCT q->>'category'),count(DISTINCT q->>'config_version')
   INTO cat,ver,ncat,nver FROM jsonb_array_elements(h.inputs->'quarters') q WHERE q->>'summary' IS NOT NULL;
  IF ncat<>1 OR nver<>1 THEN RETURN jsonb_build_object('found',false,'reason','mixed_or_unknown_configuration');END IF;
  RETURN jsonb_build_object('found',true,'receiptId',h.id,'stage',p_stage,'tenantId',t,'siteId',p_site,
   'startUtc',h.hour_start,'endUtc',h.hour_start+interval '1 hour','businessDate',NULL,
   'category',cat,'configVersion',ver,'status','partial','reviewStatus','provisional','revision',h.revision,'shadow',true);
 ELSIF p_stage='day' AND p_date IS NOT NULL AND p_start IS NULL THEN
  SELECT * INTO d FROM wl36_day_receipts WHERE site_id=p_site AND tenant_id=t AND business_date=p_date ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('found',false);END IF;
  SELECT min(q#>>'{quarter,category}'),min(q#>>'{quarter,config_version}'),
   count(DISTINCT q#>>'{quarter,category}'),count(DISTINCT q#>>'{quarter,config_version}')
   INTO cat,ver,ncat,nver FROM jsonb_array_elements(d.inputs->'quarters') q WHERE q#>>'{quarter,summary}' IS NOT NULL;
  IF ncat<>1 OR nver<>1 THEN RETURN jsonb_build_object('found',false,'reason','mixed_or_unknown_configuration');END IF;
  first_at:=(d.inputs#>>'{calendar,from}')::timestamptz;last_at:=(d.inputs#>>'{calendar,to}')::timestamptz;
  RETURN jsonb_build_object('found',true,'receiptId',d.id,'stage',p_stage,'tenantId',t,'siteId',p_site,
   'startUtc',first_at,'endUtc',last_at,'businessDate',p_date,
   'category',cat,'configVersion',ver,'status','partial','reviewStatus','provisional','revision',d.revision,'shadow',true);
 ELSE RAISE EXCEPTION 'WL36 invalid receipt scope' USING errcode='22023';
 END IF;
END $$;
