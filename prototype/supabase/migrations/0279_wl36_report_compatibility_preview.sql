-- WL36 read-only compatibility projection. Never publish or replace an existing report.
-- A frozen daily receipt must match the latest dependency chain and approved configuration.
CREATE FUNCTION public.wl36_preview_business_measurements(p_site uuid,p_date date)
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
 manifest:=wl_review_manifest(p_site);
 IF d.inputs->>'configuration_consistent' IS DISTINCT FROM 'true'
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(d.inputs->'quarters') q
  WHERE q#>>'{quarter,summary}' IS NOT NULL AND q#>>'{quarter,manifest_hash}' IS DISTINCT FROM md5(manifest::text))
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
REVOKE ALL ON FUNCTION public.wl36_preview_business_measurements(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl36_preview_business_measurements(uuid,date) TO watchlog_reviewer;
