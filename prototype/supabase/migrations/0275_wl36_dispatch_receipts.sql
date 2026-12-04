-- WL36 shadow receipt status only. No images, summaries, credentials or customer report text.
CREATE FUNCTION public.wl36_dispatch_receipt(p_site uuid,p_stage text,p_start timestamptz,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); j wl36_interval_jobs; h wl36_hour_receipts; d wl36_day_receipts;
 cat text; ver text; first_at timestamptz; last_at timestamptz; ncat int; nver int;
BEGIN
 IF p_stage='interval' AND p_start IS NOT NULL AND p_date IS NULL THEN
  SELECT jobs.* INTO j FROM wl36_interval_jobs jobs JOIN wl36_interval_intelligence i ON i.job_id=jobs.id AND i.receipt_id=jobs.receipt_id
   WHERE jobs.site_id=p_site AND jobs.tenant_id=t AND jobs.interval_start=p_start AND jobs.finalized_at IS NOT NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('found',false);END IF;
  RETURN jsonb_build_object('found',true,'receiptId',j.receipt_id,'stage',p_stage,'tenantId',t,'siteId',p_site,
   'startUtc',j.interval_start,'endUtc',j.interval_start+interval '15 minutes','businessDate',NULL,
   'category',j.manifest->>'business_type','configVersion',j.manifest->>'analytics_config_version','status','partial',
   'reviewStatus',j.status,'shadow',true);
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
REVOKE ALL ON FUNCTION public.wl36_dispatch_receipt(uuid,text,timestamptz,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl36_dispatch_receipt(uuid,text,timestamptz,date) TO watchlog_reviewer;
