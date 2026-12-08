-- Freeze legacy interval-derived hourly measurements into a daily projection.
-- Only dates with an explicitly saved interval-hour receipt enter this path.
-- Older receipts with no saved date are not reclassified using mutable calendars.
ALTER TABLE public.interval_hour_receipts ADD COLUMN business_date date;
CREATE INDEX interval_hour_receipts_business_date_idx ON public.interval_hour_receipts(tenant_id,site_id,business_date);
CREATE OR REPLACE FUNCTION public.wl_save_interval_hour(p_site uuid,p_hour timestamptz,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); i jsonb; receipt interval_hour_receipts; h bigint; tok uuid:=gen_random_uuid(); claim review_hour_claims; refs bigint[]; state text;
BEGIN
 IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{32}$' THEN RAISE EXCEPTION 'Exact source fence required' USING errcode='22023';END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 -- Lock saved quarter rows before computing the fence; no rescanning.
 PERFORM 1 FROM review_intervals WHERE site_id=p_site AND tenant_id=t AND interval_start>=p_hour AND interval_start<p_hour+interval '1 hour' FOR UPDATE;
 i:=wl_interval_hour_inputs(p_site,p_hour);
 IF i->>'ok' IS DISTINCT FROM 'true' THEN RETURN i;END IF;
 IF i->>'source_hash' IS DISTINCT FROM p_hash THEN RETURN jsonb_build_object('ok',false,'reason','inputs_changed');END IF;
 SELECT * INTO receipt FROM interval_hour_receipts WHERE site_id=p_site AND tenant_id=t AND hour_start=p_hour;
 IF FOUND THEN RETURN CASE WHEN receipt.source_hash=p_hash THEN jsonb_build_object('ok',true,'already_saved',true,'id',receipt.hourly_review_id,'site_id',p_site,'hour_start',p_hour,'source_hash',p_hash)
 ELSE jsonb_build_object('ok',false,'reason','existing_receipt_changed_inputs') END;END IF;
 IF EXISTS(SELECT 1 FROM chatgpt_hourly_reviews WHERE site_id=p_site AND hour_start=p_hour) THEN RETURN jsonb_build_object('ok',false,'reason','existing_hour_review');END IF;
 -- Reserve the shared legacy claim slot; do not compete with active or previous claims.
 INSERT INTO review_hour_claims(site_id,tenant_id,hour_start,token,lease_until,attempts,status)
 VALUES(p_site,t,p_hour,tok,now()+interval '20 minutes',1,'pending')
 ON CONFLICT(site_id,hour_start) DO NOTHING RETURNING * INTO claim;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','existing_hour_claim');END IF;
 SELECT coalesce(array_agg(e::bigint),'{}') INTO refs FROM jsonb_array_elements_text(i->'stills_reviewed') e;
 state:=i->>'status';
 INSERT INTO chatgpt_hourly_reviews(tenant_id,site_id,hour_start,summary,review,stills_reviewed)
 VALUES(t,p_site,p_hour,'Saved camera view counts describe sampled activity only. Direction and other business measures remain unconfirmed.',
 jsonb_build_object('occupancy',i->'occupancy','metrics',i->'metrics','observations','[]'::jsonb,'attention','[]'::jsonb,
 'review_status',state,'quality_notes','Only recorded observations are represented; missing activity remains unknown.',
 'interval_receipt',jsonb_build_object('source_hash',p_hash,'saved_intervals',i->'saved_intervals','complete_intervals',i->'complete_intervals')),refs)
 ON CONFLICT(site_id,hour_start) DO NOTHING RETURNING id INTO h;
 IF h IS NULL THEN DELETE FROM review_hour_claims WHERE site_id=p_site AND hour_start=p_hour AND token=tok;RETURN jsonb_build_object('ok',false,'reason','existing_hour_review');END IF;
 INSERT INTO interval_hour_receipts(site_id,tenant_id,hour_start,hourly_review_id,source_hash,business_date) VALUES(p_site,t,p_hour,h,p_hash,(i->>'business_date')::date);
 -- Exhaust the legacy claim slot: future retries cannot overwrite the frozen receipt.
 UPDATE review_hour_claims SET attempts=3,status=state,lease_until=now() WHERE site_id=p_site AND hour_start=p_hour AND token=tok;
 RETURN jsonb_build_object('ok',true,'id',h,'site_id',p_site,'hour_start',p_hour,'source_hash',p_hash,'status',state);
END $$;

CREATE FUNCTION public.wl_interval_receipt_day(p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE t uuid:=wl_assert_my_site(p_site); cal jsonb; monitoring jsonb; kind text; rows jsonb; metrics jsonb;
 expected int; full_hours int; saved int; complete int; quarters int; other_hours int; allowed boolean;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) THEN RETURN NULL;END IF;
 cal:=wl_my_business_day_v2(p_site,p_date);
 -- An existing unanchored receipt blocks legacy mixing in any overlapping day,
 -- but is excluded from numerical aggregation until explicitly reconciled.
 IF NOT EXISTS(SELECT 1 FROM interval_hour_receipts r WHERE r.tenant_id=t AND r.site_id=p_site
 AND (r.business_date=p_date OR (r.business_date IS NULL AND EXISTS(
 SELECT 1 FROM jsonb_array_elements(cal->'windows') w WHERE r.hour_start<(w->>'to')::timestamptz
 AND r.hour_start+interval '1 hour'>(w->>'from')::timestamptz)))) THEN RETURN NULL;END IF;
 IF EXISTS(SELECT 1 FROM wl36_customer_releases WHERE tenant_id=t AND site_id=p_site AND business_date=p_date) THEN RETURN NULL;END IF;
 allowed:=coalesce(wl_reporting_enabled(t),false) AND NOT EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=p_site)
 AND EXISTS(SELECT 1 FROM ai_site_egress_policy WHERE site_id=p_site AND external_egress_allowed);
 SELECT coalesce(b.site_type,s.site_type,'other') INTO kind FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id WHERE s.id=p_site AND s.tenant_id=t;
 monitoring:=wl_my_business_day_monitoring_v2(p_site,p_date);
 WITH slots AS (
 SELECT DISTINCT h AS st FROM jsonb_array_elements(cal->'windows') w
 CROSS JOIN LATERAL generate_series(date_trunc('hour',(w->>'from')::timestamptz,'UTC'),(w->>'to')::timestamptz,interval '1 hour') h
 WHERE cal->>'state'='scheduled' AND h<(w->>'to')::timestamptz AND h+interval '1 hour'>(w->>'from')::timestamptz
 ), eligible AS (
 SELECT st FROM slots WHERE st+interval '1 hour'<=now() AND EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w
 WHERE st>=(w->>'from')::timestamptz AND st+interval '1 hour'<=(w->>'to')::timestamptz)
 ), receipts AS (
 SELECT h.review FROM eligible e JOIN interval_hour_receipts r ON r.tenant_id=t AND r.site_id=p_site AND r.business_date=p_date AND r.hour_start=e.st
 JOIN chatgpt_hourly_reviews h ON h.id=r.hourly_review_id AND h.tenant_id=t AND h.site_id=p_site AND h.hour_start=e.st
 WHERE allowed AND h.review#>>'{interval_receipt,source_hash}'=r.source_hash AND h.review->>'review_status' IN ('partial','unavailable')
 ), samples AS (
 SELECT c.id,(o->>'people_max')::numeric peak,(o->>'people_avg')::numeric av,(o->>'sample_count')::int n
 FROM receipts r CROSS JOIN LATERAL jsonb_array_elements(r.review->'occupancy') o
 JOIN cameras c ON c.id=(o->>'camera_id')::uuid AND c.site_id=p_site AND c.tenant_id=t AND c.is_configured AND coalesce(c.is_canonical,true)
 AND c.channel !~ '^legacy-' AND NOT coalesce(c.image_review_excluded,false)
 WHERE r.review->>'review_status'='partial' AND (o->>'sample_count')::int>0
 ), grouped AS (
 SELECT id,max(peak) peak,round(sum(av*n)/nullif(sum(n),0),2) av,sum(n) n FROM samples GROUP BY id
 ), output AS (
 SELECT id,0 AS ord,jsonb_build_object('key','view_peak:'||id,'label','Peak people seen at once - '||wl_camera_label(id),'value',peak,'unit','people in one view','denominator',n,'denominator_unit','qualified camera observations') row FROM grouped
 UNION ALL
 SELECT id,1,jsonb_build_object('key','view_sample_avg:'||id,'label','Average people in observed views - '||wl_camera_label(id),'value',av,'unit','people in one view','denominator',n,'denominator_unit','qualified camera observations') FROM grouped
 )
 SELECT (SELECT count(*) FROM slots),(SELECT count(*) FROM eligible),
 (SELECT count(*) FROM receipts),coalesce((SELECT sum((review#>>'{interval_receipt,complete_intervals}')::int) FROM receipts),0),
 (SELECT count(*) FROM eligible e JOIN chatgpt_hourly_reviews h ON h.site_id=p_site AND h.tenant_id=t AND h.hour_start=e.st
 WHERE NOT EXISTS(SELECT 1 FROM interval_hour_receipts r WHERE r.hourly_review_id=h.id)),
 coalesce((SELECT jsonb_agg(row ORDER BY id,ord) FROM output),'[]'::jsonb)
 INTO expected,full_hours,saved,complete,other_hours,rows;
 SELECT count(DISTINCT q) INTO quarters FROM jsonb_array_elements(cal->'windows') w
 CROSS JOIN LATERAL generate_series(date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz),(w->>'to')::timestamptz,interval '15 minutes') q
 WHERE cal->>'state'='scheduled' AND q>=(w->>'from')::timestamptz AND q+interval '15 minutes'<=(w->>'to')::timestamptz;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',key,'label',label,'status','not_confirmed') ORDER BY key),'[]'::jsonb) INTO metrics FROM site_review_metrics WHERE tenant_id=t AND site_id=p_site AND active;
 RETURN jsonb_build_object('business_measurements',jsonb_build_object('schema','business-measurements-v1','site_id',p_site,'date',p_date,'site_type',kind,'window',cal,'coverage',monitoring->'coverage','measurements',rows,'note','Only saved hourly camera observations are represented; missing activity remains unknown.'),
 'review_completeness',jsonb_build_object('schema','review-completeness-v1','status',CASE WHEN cal->>'state'='scheduled' AND cal->>'complete'='true' THEN 'provisional' ELSE 'not_eligible' END,
 'source_basis','saved_interval_hours','source_available',allowed,'expected_hours',expected,'saved_hours',saved,'qualified_hours',0,
 'boundary_hours',expected-full_hours,'expected_quarter_hours',quarters,'complete_quarter_hours',complete,'saved_quarter_hours',saved*4,
 'other_saved_hours_excluded',other_hours,'configured_metrics',metrics,'fully_monitored',monitoring->'fully_monitored'));
END $$;
REVOKE ALL ON FUNCTION public.wl_interval_receipt_day(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

-- Preserve the old public contracts for non-pilot dates and keep helper access private.
ALTER FUNCTION public.wl_report_business_measurements(uuid,date) RENAME TO wl_legacy_report_business_measurements;
REVOKE ALL ON FUNCTION public.wl_legacy_report_business_measurements(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE FUNCTION public.wl_report_business_measurements(p_site_id uuid,p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p jsonb:=wl_interval_receipt_day(p_site_id,p_date);
BEGIN
 IF p IS NOT NULL THEN RETURN p->'business_measurements';END IF;
 RETURN wl_legacy_report_business_measurements(p_site_id,p_date);
END $$;
REVOKE ALL ON FUNCTION public.wl_report_business_measurements(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_report_business_measurements(uuid,date) TO service_role;

ALTER FUNCTION public.wl_review_day_completeness(uuid,date) RENAME TO wl_legacy_review_day_completeness;
REVOKE ALL ON FUNCTION public.wl_legacy_review_day_completeness(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE FUNCTION public.wl_review_day_completeness(p_site_id uuid,p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p jsonb:=wl_interval_receipt_day(p_site_id,p_date);
BEGIN
 IF p IS NOT NULL THEN RETURN p->'review_completeness';END IF;
 RETURN wl_legacy_review_day_completeness(p_site_id,p_date);
END $$;
REVOKE ALL ON FUNCTION public.wl_review_day_completeness(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE OR REPLACE FUNCTION public.wl_generate_daily_report(p_site_id uuid, p_date date DEFAULT NULL::date, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $$
declare
  v_site public.sites;
  v_ctx public.site_business_context;
  v_is_restaurant boolean;
  v_local_now timestamp;
  v_date date;
  v_existing uuid;
  v_payload jsonb;
  v_inf text;
  v_id uuid;
  v_rev int;
  v_interval_projection jsonb;
begin
  select * into v_site from public.sites where id=p_site_id;
  if v_site.id is null then raise exception 'no such site' using errcode='22023'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id;
  v_is_restaurant:=coalesce(v_ctx.site_type,v_site.site_type,'other')='restaurant';
  v_local_now:=now() at time zone v_site.timezone;

  if p_date is not null then
    v_date:=p_date;
  elsif v_is_restaurant
    and coalesce(v_ctx.overnight,false)
    and v_ctx.open_time is not null
    and v_ctx.close_time is not null
    and v_ctx.close_time<=v_ctx.open_time
    and v_local_now::time<v_ctx.open_time then
      v_date:=v_local_now::date-1;
  else
    v_date:=v_local_now::date;
  end if;

  PERFORM public.wl_assert_my_site(p_site_id);
  -- Serialize report generation so two concurrent workers do not rewrite the same completed revision.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text||':'||v_date::text,250));

  -- 0177: a snapshot saved while its day was still in progress (meta.partial_day) is not final.
  -- It is rebuilt on the next request instead of being frozen as the day's report.
  select id into v_existing
    from public.report_snapshots
   where site_id=p_site_id and report_date=v_date
     and not coalesce((payload->'meta'->>'partial_day')::boolean,false);
  if v_existing is not null and not p_force then
    return (select jsonb_build_object(
      'report_id',id,'frozen',true,'revision',revision,
      'generated_at',generated_at,'payload',payload)
      from public.report_snapshots where id=v_existing);
  end if;

  v_payload:=public.wl_daily_intelligence(p_site_id,v_date,true);
  -- 0223: the day's alerts counted once (raised / open / checked and closed), the same as every page.
  v_payload:=v_payload||jsonb_build_object('alerts',public.wl_site_alert_counts(p_site_id,v_date));
  if v_is_restaurant then
    v_payload:=v_payload||jsonb_build_object(
      'restaurant',public.wl_restaurant_day(p_site_id,v_date)
    );
  end if;

  v_interval_projection:=public.wl_interval_receipt_day(p_site_id,v_date);
  IF v_interval_projection IS NOT NULL THEN
    v_payload:=v_payload||v_interval_projection;
  ELSE
    v_payload:=v_payload||jsonb_build_object('business_measurements',public.wl_legacy_report_business_measurements(p_site_id,v_date));
    v_payload:=v_payload||jsonb_build_object('review_completeness',public.wl_legacy_review_day_completeness(p_site_id,v_date));
  END IF;

  select version into v_inf
    from public.inference_config
   where site_id=p_site_id or site_id is null
   order by (site_id is not null) desc
   limit 1;

  insert into public.report_snapshots(
    tenant_id,site_id,report_date,payload,payload_schema,versions,coverage_ratio
  )
  values(
    v_site.tenant_id,p_site_id,v_date,v_payload,v_payload->>'schema',
    jsonb_build_object(
      'inference',coalesce(v_inf,'inference-v1'),
      'journeys','topology-v2',
      'day_state','state-machine-v1',
      'intelligence',v_payload->>'schema',
      'business_measurements','business-measurements-v1',
      'restaurant',case when v_is_restaurant then 'restaurant-day-v3' else null end
    ),
    (v_payload->'coverage'->>'coverage_ratio')::numeric
  )
  on conflict(site_id,report_date) do update
     set payload=excluded.payload,
         payload_schema=excluded.payload_schema,
         versions=excluded.versions,
         coverage_ratio=excluded.coverage_ratio,
         generated_at=now(),
         revision=public.report_snapshots.revision+1,
         delivery_status='pending',
         pdf_sha256=null,
         pdf_bytes=null
  returning id,revision,payload into v_id,v_rev,v_payload;

  return jsonb_build_object(
    'report_id',v_id,'frozen',false,'revision',v_rev,
    'generated_at',now(),'payload',v_payload
  );
end $$;
