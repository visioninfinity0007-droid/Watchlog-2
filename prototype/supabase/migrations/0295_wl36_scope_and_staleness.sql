-- WL36: no blended totals across configuration changes and no daily totals from stale hourly sources.
-- Camera roles and labels are frozen at interval claim; this metadata is not continuous coverage.
CREATE OR REPLACE FUNCTION public.wl36_prepare_hour(p_site uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); base jsonb; quarters jsonb; payload jsonb; scope_count int; coverage jsonb;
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
 LEFT JOIN LATERAL (SELECT j.receipt_id FROM wl36_interval_jobs j JOIN wl36_interval_intelligence i ON i.job_id=j.id AND i.receipt_id=j.receipt_id
 WHERE j.site_id=p_site AND j.tenant_id=t AND j.interval_start=e.slot AND j.finalized_at IS NOT NULL ORDER BY j.revision DESC LIMIT 1) latest ON true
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
