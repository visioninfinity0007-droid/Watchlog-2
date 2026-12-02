-- Treat missing quarter data and JSON null as unknown, not as an array or a zero.
CREATE OR REPLACE FUNCTION public.wl36_publish_pilot_day(p_site uuid,p_date date,p_receipt uuid,p_approval text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); p jsonb; d wl36_day_receipts; existing wl36_customer_releases;
 snapshot_id uuid; site_row sites; room_data jsonb; hours jsonb; rooms jsonb; tz text;
 payload jsonb; observations jsonb; concerns jsonb;
BEGIN
 -- Service-only execution grant, not an MCP write. Approval must document acceptance of this exact
 -- provisional receipt, including customer permission, quality, context and the independent ticket path.
 IF p_receipt IS NULL OR p_date IS NULL OR coalesce(length(trim(p_approval)),0) NOT BETWEEN 8 AND 200
 THEN RAISE EXCEPTION 'WL36 explicit pilot acceptance reference required';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site::text||':'||p_date::text,250));
 SELECT * INTO existing FROM wl36_customer_releases WHERE site_id=p_site AND tenant_id=t AND business_date=p_date;
 IF FOUND THEN
  IF existing.receipt_id=p_receipt THEN RETURN jsonb_build_object('ok',true,'already_published',true,'report_id',existing.report_id,'receipt_id',existing.receipt_id,'status','provisional');END IF;
  RETURN jsonb_build_object('ok',false,'reason','date_already_released');
 END IF;
 IF EXISTS(SELECT 1 FROM report_snapshots WHERE site_id=p_site AND report_date=p_date) THEN
  RETURN jsonb_build_object('ok',false,'reason','existing_report_preserved');END IF;
 p:=wl36_preview_business_measurements(p_site,p_date);
 IF p->>'ok' IS DISTINCT FROM 'true' THEN RETURN p;END IF;
 IF p->>'receipt_id' IS DISTINCT FROM p_receipt::text THEN RETURN jsonb_build_object('ok',false,'reason','receipt_changed');END IF;
 SELECT * INTO STRICT d FROM wl36_day_receipts WHERE id=p_receipt AND site_id=p_site AND tenant_id=t AND business_date=p_date;
 SELECT * INTO STRICT site_row FROM sites WHERE id=p_site AND tenant_id=t;
 IF coalesce((d.inputs#>>'{coverage,saved_quarters}')::int,0)<1
  OR coalesce((d.inputs#>>'{coverage,stale_quarters}')::int,0)>0
  OR jsonb_array_length(p#>'{business_measurements,measurements}')=0
 THEN RETURN jsonb_build_object('ok',false,'reason','no_current_qualified_measurements');END IF;
 tz:=coalesce(nullif(d.inputs#>>'{calendar,timezone}',''),site_row.timezone,'UTC');
 -- Group the exact represented quarter-hour slots into UTC hours. Never count a quarter as an hour.
 WITH slots AS (
  SELECT date_trunc('hour',(q->>'interval_start')::timestamptz,'UTC') AS hour_at,
   min((q->>'interval_start')::timestamptz) AS first_at,
   count(*) AS quarters
  FROM jsonb_array_elements(d.inputs->'quarters') q GROUP BY 1
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',to_char(hour_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'label',to_char(first_at AT TIME ZONE tz,'FMHH12:MI AM'),'date',(first_at AT TIME ZONE tz)::date,
  'scheduled_quarters',quarters) ORDER BY hour_at),'[]'::jsonb) INTO hours FROM slots;
 WITH samples AS (
  SELECT to_char(date_trunc('hour',(q->>'interval_start')::timestamptz,'UTC') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') slot,
   a->>'camera_id' cam,a,c
  FROM jsonb_array_elements(d.inputs->'quarters') q
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(q#>'{quarter,occupancy}')='array' THEN q#>'{quarter,occupancy}' ELSE '[]'::jsonb END) a
  JOIN LATERAL (SELECT value c FROM jsonb_array_elements(CASE WHEN jsonb_typeof(q#>'{quarter,camera_manifest}')='array' THEN q#>'{quarter,camera_manifest}' ELSE '[]'::jsonb END) WHERE value->>'camera_id'=a->>'camera_id') cm ON true
  WHERE q#>>'{quarter,summary}' IS NOT NULL AND q->>'stale_hour'='false'
  AND jsonb_typeof(a->'sample_count')='number' AND (a->>'sample_count')::int>0
 ), per_hour AS (
  SELECT cam,slot,max(c->>'camera') label,max(c->>'purpose') purpose,
   max((a->>'peak')::numeric) peak,sum((a->>'sample_sum')::numeric) sample_sum,
   sum((a->>'sample_count')::int) sample_count,count(*) represented_quarters
  FROM samples GROUP BY cam,slot
 ), grouped AS (
  SELECT cam,max(label) label,max(purpose) purpose,
   jsonb_object_agg(slot,jsonb_build_object('max',peak,'avg',round(sample_sum/sample_count,2),
    'sample_count',sample_count,'represented_quarters',represented_quarters)) AS values
  FROM per_hour GROUP BY cam
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',cam,'room',label,'purpose',purpose,'hours',values) ORDER BY label,cam),'[]'::jsonb)
 INTO rooms FROM grouped;
 room_data:=jsonb_build_object('schema','room-occupancy-v2','site_id',p_site,'date',p_date,'timezone',tz,
  'window',(d.inputs->'calendar')||jsonb_build_object('schedule_configured',true),
  'hour_slots',hours,'rooms',rooms,'metrics','[]'::jsonb,'source','wl36','status','provisional');
 -- No new camera images, raw event scans, or legacy numerical sections are introduced into this report.
 -- Operational monitoring coverage remains separately unknown until a qualified source is integrated.
 -- Render approved receipt observations without turning repeated images into incident counts.
 SELECT coalesce(jsonb_agg(jsonb_build_object('title','Camera observation','body',note,'severity','info') ORDER BY note),'[]'::jsonb)
 INTO observations FROM (SELECT DISTINCT a->>'note' AS note
  FROM jsonb_array_elements(d.inputs->'quarters') q
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(q#>'{quarter,observations}')='array' THEN q#>'{quarter,observations}' ELSE '[]'::jsonb END) a
  WHERE q->>'stale_hour'='false' AND nullif(trim(a->>'note'),'') IS NOT NULL ORDER BY note LIMIT 20) o;
 SELECT coalesce(jsonb_agg(jsonb_build_object('title','Recorded concern','body',note,'severity',CASE rank WHEN 3 THEN 'critical' WHEN 2 THEN 'warning' ELSE 'info' END)
 ORDER BY rank DESC,note),'[]'::jsonb) INTO concerns FROM (
  SELECT a->>'note' note,max(CASE a->>'severity' WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END) rank
  FROM jsonb_array_elements(d.inputs->'quarters') q
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(q#>'{quarter,attention}')='array' THEN q#>'{quarter,attention}' ELSE '[]'::jsonb END) a
  WHERE q->>'stale_hour'='false' AND nullif(trim(a->>'note'),'') IS NOT NULL GROUP BY 1
  ORDER BY rank DESC,note LIMIT 20) c;
 payload:=jsonb_build_object('schema','daily_intelligence.v4',
  'meta',jsonb_build_object('site',site_row.name,'site_id',p_site,'site_type',p#>>'{business_measurements,site_type}',
    'date',p_date,'timezone',tz,'generated_at',now(),'partial_day',false),
  'site_type',p#>>'{business_measurements,site_type}',
  'business_measurements',p->'business_measurements',
  'review_completeness',jsonb_build_object('schema','review-completeness-v1','status','provisional',
   'expected_quarter_hours',d.inputs#>'{coverage,expected_quarters}','complete_quarter_hours',d.inputs#>'{coverage,complete_quarters}',
   'fully_monitored',false),
  'narrative_summary',d.summary,
  'coverage',jsonb_build_object('known',false,'coverage_ratio',NULL),
  'site_insights',observations,'incidents',concerns,'camera_coverage','[]'::jsonb,
  'action_items','[]'::jsonb,'priority_actions','[]'::jsonb,
  'honesty',jsonb_build_array('Available camera observations only. Specialized analytics and unobserved periods remain unknown. Security tickets are managed separately.'),
  'wl36_source',jsonb_build_object('receipt_id',p_receipt,'source_hash',d.source_hash,'status','provisional'));
 INSERT INTO report_snapshots(tenant_id,site_id,report_date,payload,payload_schema,versions,coverage_ratio,delivery_status)
 VALUES(t,p_site,p_date,payload,'daily_intelligence.v4',jsonb_build_object('business_measurements','business-measurements-v1','wl36','pilot-v1'),NULL,'skipped')
 RETURNING id INTO snapshot_id;
 INSERT INTO wl36_customer_releases(site_id,tenant_id,business_date,receipt_id,report_id,source_hash,approval_ref,room_projection)
 VALUES(p_site,t,p_date,p_receipt,snapshot_id,d.source_hash,p_approval,room_data);
 RETURN jsonb_build_object('ok',true,'report_id',snapshot_id,'receipt_id',p_receipt,'status','provisional','revision',1);
END $$;
