-- WL-36: immutable shadow intelligence and downstream receipt chain.
-- No customer/report/ticket publication here; legacy production tables untouched.
CREATE TABLE public.wl36_interval_intelligence (
 job_id uuid PRIMARY KEY REFERENCES public.wl36_interval_jobs(id) ON DELETE CASCADE,
 receipt_id uuid NOT NULL UNIQUE,
 summary text NOT NULL,
 observations jsonb NOT NULL,
 attention jsonb NOT NULL,
 metric_notes jsonb NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.wl36_hour_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 hour_start timestamptz NOT NULL,
 revision integer NOT NULL,
 source_hash text NOT NULL,
 inputs jsonb NOT NULL,
 summary text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(site_id,hour_start,revision),
 UNIQUE(site_id,hour_start,source_hash)
);
CREATE TABLE public.wl36_day_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 business_date date NOT NULL,
 revision integer NOT NULL,
 source_hash text NOT NULL,
 inputs jsonb NOT NULL,
 summary text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(site_id,business_date,revision),
 UNIQUE(site_id,business_date,source_hash)
);
ALTER TABLE public.wl36_interval_intelligence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wl36_hour_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wl36_day_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wl36_interval_intelligence,public.wl36_hour_receipts,public.wl36_day_receipts FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl36_finalize_intelligence(p_site uuid,p_job uuid,p_token uuid,p_summary text,
 p_observations jsonb,p_attention jsonb,p_metric_notes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); j wl36_interval_jobs; previous wl36_interval_intelligence;
 result jsonb; r jsonb; cfg jsonb;
BEGIN
 SELECT * INTO j FROM wl36_interval_jobs WHERE id=p_job AND site_id=p_site AND tenant_id=t FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'WL36 wrong site/job' USING errcode='42501';END IF;
 IF j.finalized_at IS NOT NULL THEN
  SELECT * INTO previous FROM wl36_interval_intelligence WHERE job_id=j.id;
  IF FOUND AND previous.summary=p_summary AND previous.observations=p_observations
   AND previous.attention=p_attention AND previous.metric_notes=p_metric_notes THEN
   RETURN jsonb_build_object('ok',true,'already_finalized',true,'receipt_id',previous.receipt_id,'job_id',j.id,'status',j.status);
  END IF;
  RETURN jsonb_build_object('ok',false,'reason','already_finalized');
 END IF;
 j:=wl36_locked_job(p_site,p_job,p_token);
 IF coalesce(length(trim(p_summary)),0) NOT BETWEEN 1 AND 2000 OR NOT wl_review_owner_text_ok(p_summary)
  OR jsonb_typeof(p_observations) IS DISTINCT FROM 'array' OR jsonb_array_length(p_observations)>100
  OR jsonb_typeof(p_attention) IS DISTINCT FROM 'array' OR jsonb_array_length(p_attention)>100
  OR jsonb_typeof(p_metric_notes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_metric_notes)>100
 THEN RAISE EXCEPTION 'WL36 invalid intelligence structure or owner text' USING errcode='22023';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_observations) UNION ALL SELECT value FROM jsonb_array_elements(p_attention) LOOP
  IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(r) k WHERE k NOT IN('event_id','note','severity'))
   OR coalesce(length(trim(r->>'note')),0) NOT BETWEEN 1 AND 500 OR NOT wl_review_owner_text_ok(r->>'note')
   OR (r ? 'severity' AND coalesce(r->>'severity','') NOT IN('low','medium','high'))
   OR NOT EXISTS(SELECT 1 FROM wl36_interval_frames f WHERE f.job_id=j.id AND f.event_id=(r->>'event_id')::bigint AND f.state='reviewed')
  THEN RAISE EXCEPTION 'WL36 observation or attention lacks qualified evidence' USING errcode='22023';END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_attention) a WHERE coalesce(a->>'severity','') NOT IN('low','medium','high'))
 THEN RAISE EXCEPTION 'WL36 attention severity required';END IF;
 -- Explicit unknowns for custom metrics until deterministic metric-specific qualification is wired.
 -- Never reuse a count of stills as a crossing, sale, unique person, session or inventory measure.
 FOR cfg IN SELECT value FROM jsonb_array_elements(j.manifest->'custom_metrics') LOOP
  SELECT value INTO r FROM jsonb_array_elements(p_metric_notes) WHERE value->>'key'=cfg->>'key';
  IF NOT FOUND OR (SELECT count(*) FROM jsonb_array_elements(p_metric_notes) x WHERE x->>'key'=cfg->>'key')<>1
   OR jsonb_typeof(r->'value') IS DISTINCT FROM 'null'
   OR coalesce(length(trim(r->>'note')),0) NOT BETWEEN 1 AND 500 OR NOT wl_review_owner_text_ok(r->>'note')
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(r) k WHERE k NOT IN('key','value','note'))
  THEN RAISE EXCEPTION 'WL36 each custom metric requires explicit unknown and evidence note';END IF;
 END LOOP;
 IF jsonb_array_length(p_metric_notes)<>jsonb_array_length(j.manifest->'custom_metrics')
 THEN RAISE EXCEPTION 'WL36 unconfigured custom metric';END IF;
 result:=wl36_finish_interval(p_site,p_job,p_token);
 IF result->>'ok' IS DISTINCT FROM 'true' THEN RETURN result;END IF;
 INSERT INTO wl36_interval_intelligence(job_id,receipt_id,summary,observations,attention,metric_notes)
 VALUES(j.id,(result->>'receipt_id')::uuid,p_summary,p_observations,p_attention,p_metric_notes);
 RETURN result||jsonb_build_object('intelligence_saved',true);
END $$;

CREATE FUNCTION public.wl36_prepare_hour(p_site uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); base jsonb; quarters jsonb; payload jsonb;
BEGIN
 base:=wl36_read_hour(p_site,p_hour);
 WITH slots AS (
 SELECT g AS slot,j.id,j.receipt_id,j.manifest_hash,j.status,j.manifest,i.summary,i.observations,i.attention,i.metric_notes
 FROM generate_series(p_hour,p_hour+interval '45 minutes',interval '15 minutes') g
 LEFT JOIN wl36_interval_jobs j ON j.site_id=p_site AND j.tenant_id=t AND j.interval_start=g AND j.finalized_at IS NOT NULL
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

CREATE FUNCTION public.wl36_save_hour(p_site uuid,p_hour timestamptz,p_hash text,p_summary text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); data jsonb; r wl36_hour_receipts; rev int;
BEGIN
 IF coalesce(length(trim(p_summary)),0) NOT BETWEEN 1 AND 3000 OR NOT wl_review_owner_text_ok(p_summary)
 THEN RAISE EXCEPTION 'WL36 invalid owner summary';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wl36-hour:'||p_site::text||':'||extract(epoch FROM p_hour)::text,36));
 data:=wl36_prepare_hour(p_site,p_hour);
 IF data->>'source_hash' IS DISTINCT FROM p_hash THEN RETURN jsonb_build_object('ok',false,'reason','inputs_changed');END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(data->'quarters') q WHERE q->>'receipt_id' IS NOT NULL AND q->>'summary' IS NOT NULL)
 THEN RETURN jsonb_build_object('ok',false,'reason','no_interval_intelligence');END IF;
 SELECT * INTO r FROM wl36_hour_receipts WHERE site_id=p_site AND tenant_id=t AND hour_start=p_hour AND source_hash=p_hash;
 IF FOUND THEN RETURN jsonb_build_object('ok',true,'already_saved',true,'receipt_id',r.id,'revision',r.revision,'status','provisional');END IF;
 SELECT coalesce(max(revision),0)+1 INTO rev FROM wl36_hour_receipts WHERE site_id=p_site AND tenant_id=t AND hour_start=p_hour;
 INSERT INTO wl36_hour_receipts(tenant_id,site_id,hour_start,revision,source_hash,inputs,summary)
 VALUES(t,p_site,p_hour,rev,p_hash,data,p_summary) RETURNING * INTO r;
 RETURN jsonb_build_object('ok',true,'receipt_id',r.id,'revision',r.revision,'status','provisional','site_id',p_site,'hour_start',p_hour);
END $$;

-- Only frozen hourly receipts are read; raw frames are not queried here.
CREATE FUNCTION public.wl36_prepare_day(p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); cal jsonb; partitions jsonb; occ jsonb; payload jsonb; boundary boolean; day_from timestamptz; day_to timestamptz;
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
 SELECT e.slot,h.id,h.revision,h.source_hash,quarter.val
 FROM expected e
 LEFT JOIN LATERAL (SELECT r.id,r.revision,r.source_hash,r.inputs FROM wl36_hour_receipts r
 WHERE r.site_id=p_site AND r.tenant_id=t AND r.hour_start=date_trunc('hour',e.slot,'UTC')
 ORDER BY r.revision DESC LIMIT 1) h ON true
 LEFT JOIN LATERAL (SELECT value val FROM jsonb_array_elements(h.inputs->'quarters')
 WHERE (value->>'interval_start')::timestamptz=e.slot) quarter ON true
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('interval_start',slot,'hour_receipt_id',id,'hour_revision',revision,
 'hour_source_hash',source_hash,'quarter',val) ORDER BY slot),'[]'::jsonb) INTO partitions FROM linked;
 WITH counts AS (
 SELECT a->>'camera_id' cam,(a->>'peak')::numeric peak,(a->>'sample_sum')::numeric ss,(a->>'sample_count')::int n
 FROM jsonb_array_elements(partitions) p CROSS JOIN LATERAL jsonb_array_elements(coalesce(p#>'{quarter,occupancy}','[]'::jsonb)) a
 WHERE p#>>'{quarter,summary}' IS NOT NULL
 ), grouped AS (
 SELECT cam,max(peak) peak,sum(ss)/nullif(sum(n),0) avg_people,sum(n) n FROM counts GROUP BY cam
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',cam,'observed_peak',peak,'observed_sample_average',avg_people,'sample_count',n) ORDER BY cam),'[]'::jsonb)
 INTO occ FROM grouped;
 payload:=jsonb_build_object('schema','wl36-day-input-v1','site_id',p_site,'tenant_id',t,'business_date',p_date,
 'calendar',cal,'quarters',partitions,'occupancy',occ,'unaligned_boundary',boundary,'status','provisional',
 'note','Only observed occupancy and qualitative observations. Business metric, full coverage and publication gates remain.');
 RETURN payload||jsonb_build_object('source_hash',md5(payload::text));
END $$;
CREATE FUNCTION public.wl36_save_day(p_site uuid,p_date date,p_hash text,p_summary text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); data jsonb; r wl36_day_receipts; rev int;
BEGIN
 IF coalesce(length(trim(p_summary)),0) NOT BETWEEN 1 AND 5000 OR NOT wl_review_owner_text_ok(p_summary)
 THEN RAISE EXCEPTION 'WL36 invalid owner summary';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('wl36-day:'||p_site::text||':'||p_date::text,36));
 data:=wl36_prepare_day(p_site,p_date);
 IF data->>'status'='not_eligible' THEN RETURN jsonb_build_object('ok',false,'reason','not_eligible');END IF;
 IF data->>'source_hash' IS DISTINCT FROM p_hash THEN RETURN jsonb_build_object('ok',false,'reason','inputs_changed');END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(data->'quarters') q WHERE q#>>'{quarter,summary}' IS NOT NULL)
 THEN RETURN jsonb_build_object('ok',false,'reason','no_hour_intelligence');END IF;
 SELECT * INTO r FROM wl36_day_receipts WHERE site_id=p_site AND tenant_id=t AND business_date=p_date AND source_hash=p_hash;
 IF FOUND THEN RETURN jsonb_build_object('ok',true,'already_saved',true,'receipt_id',r.id,'revision',r.revision,'status','provisional');END IF;
 SELECT coalesce(max(revision),0)+1 INTO rev FROM wl36_day_receipts WHERE site_id=p_site AND tenant_id=t AND business_date=p_date;
 INSERT INTO wl36_day_receipts(tenant_id,site_id,business_date,revision,source_hash,inputs,summary)
 VALUES(t,p_site,p_date,rev,p_hash,data,p_summary) RETURNING * INTO r;
 RETURN jsonb_build_object('ok',true,'receipt_id',r.id,'revision',r.revision,'status','provisional','site_id',p_site,'business_date',p_date);
END $$;

REVOKE ALL ON FUNCTION public.wl36_finalize_intelligence(uuid,uuid,uuid,text,jsonb,jsonb,jsonb),
 public.wl36_prepare_hour(uuid,timestamptz),public.wl36_save_hour(uuid,timestamptz,text,text),
 public.wl36_prepare_day(uuid,date),public.wl36_save_day(uuid,date,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl36_finalize_intelligence(uuid,uuid,uuid,text,jsonb,jsonb,jsonb),
 public.wl36_prepare_hour(uuid,timestamptz),public.wl36_save_hour(uuid,timestamptz,text,text),
 public.wl36_prepare_day(uuid,date),public.wl36_save_day(uuid,date,text,text) TO watchlog_reviewer;
