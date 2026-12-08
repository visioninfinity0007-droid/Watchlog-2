-- Scoped stored-record reconciliation, not warehouse transaction completeness.
-- Never aggregate across providers or expose source identifiers, quantities or payloads.
CREATE FUNCTION public.wl_my_warehouse_record_day(p_site uuid,p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=public.wl_visit_register_scope(p_site); profile text; d jsonb; ws timestamptz; we timestamptz; rows jsonb; n integer;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) OR p_date<date '2000-01-01' THEN
  RAISE EXCEPTION 'Valid business date required' USING errcode='22023';END IF;
 SELECT coalesce(b.site_type,s.site_type) INTO profile FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id WHERE s.id=p_site AND s.tenant_id=t;
 IF coalesce(profile,'') NOT IN ('warehouse','dark_store') THEN
  RETURN jsonb_build_object('schema','warehouse-record-day-v1','site_id',p_site,'date',p_date,'status','not_applicable','source_window_completeness','unknown','sources','[]'::jsonb);
 END IF;
 d:=public.wl_goal_day_internal(t,p_site,p_date);
 IF d->>'state' IS DISTINCT FROM 'scheduled' OR d->>'complete' IS DISTINCT FROM 'true' THEN
  RETURN jsonb_build_object('schema','warehouse-record-day-v1','site_id',p_site,'date',p_date,'status','calendar_unconfirmed','source_window_completeness','unknown','sources','[]'::jsonb);
 END IF;
 ws:=(d->>'from')::timestamptz;we:=(d->>'to')::timestamptz;
 IF ws IS NULL OR we IS NULL OR we<=ws OR we-ws>interval '26 hours' THEN
  RETURN jsonb_build_object('schema','warehouse-record-day-v1','site_id',p_site,'date',p_date,'status','calendar_unconfirmed','source_window_completeness','unknown','sources','[]'::jsonb);
 END IF;
 IF (SELECT count(*) FROM (SELECT 1 FROM warehouse_integrations WHERE tenant_id=t AND site_id=p_site LIMIT 101) q)>100 THEN
  RETURN jsonb_build_object('schema','warehouse-record-day-v1','site_id',p_site,'date',p_date,'status','limit_exceeded','source_window_completeness','unknown','sources','[]'::jsonb);
 END IF;
 -- Bound the number of candidate revisions read; never show partial counts as complete.
 SELECT count(*) INTO n FROM (SELECT 1 FROM warehouse_source_records WHERE tenant_id=t AND site_id=p_site AND occurred_at>=ws AND occurred_at<we LIMIT 10001) q;
 IF n>10000 THEN
  RETURN jsonb_build_object('schema','warehouse-record-day-v1','site_id',p_site,'date',p_date,'status','limit_exceeded','source_window_completeness','unknown','sources','[]'::jsonb);
 END IF;
 WITH candidates AS (
  SELECT DISTINCT integration_id,source_id FROM warehouse_source_records WHERE tenant_id=t AND site_id=p_site AND occurred_at>=ws AND occurred_at<we
 ), latest AS (
  SELECT c.integration_id,r.kind,r.occurred_at FROM candidates c
  CROSS JOIN LATERAL(SELECT kind,occurred_at FROM warehouse_source_records r WHERE r.integration_id=c.integration_id AND r.source_id=c.source_id AND r.tenant_id=t AND r.site_id=p_site ORDER BY revision DESC LIMIT 1) r
  WHERE r.occurred_at>=ws AND r.occurred_at<we
 ), counts AS (
  SELECT integration_id,count(*) AS total,
   jsonb_build_object('stock_movement',count(*) FILTER(WHERE kind='stock_movement'),'goods_received',count(*) FILTER(WHERE kind='goods_received'),
   'dispatch',count(*) FILTER(WHERE kind='dispatch'),'loading_schedule',count(*) FILTER(WHERE kind='loading_schedule'),
   'inventory_adjustment',count(*) FILTER(WHERE kind='inventory_adjustment'),'transaction',count(*) FILTER(WHERE kind='transaction'),
   'order_status',count(*) FILTER(WHERE kind='order_status'),'exception',count(*) FILTER(WHERE kind='exception')) AS kinds
  FROM latest GROUP BY integration_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'enabled',i.enabled,'state',CASE WHEN c.total IS NULL THEN 'no_records' ELSE 'recorded' END,
 'record_count',c.total,'kinds',c.kinds) ORDER BY i.created_at,i.id),'[]'::jsonb) INTO rows
 FROM warehouse_integrations i LEFT JOIN counts c ON c.integration_id=i.id WHERE i.tenant_id=t AND i.site_id=p_site;
 RETURN jsonb_build_object('schema','warehouse-record-day-v1','site_id',p_site,'date',p_date,'status','stored_records_only','source_window_completeness','unknown',
 'window_start',ws,'window_end',we,'sources',rows);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_warehouse_record_day(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_my_warehouse_record_day(uuid,date) TO authenticated;
-- Match the time-window predicate without scanning every record of a large site.
CREATE INDEX warehouse_records_site_window_idx ON public.warehouse_source_records(tenant_id,site_id,occurred_at);
