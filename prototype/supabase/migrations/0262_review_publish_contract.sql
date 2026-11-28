-- Freeze review completeness together with the canonical business measurements.
-- Existing saved report payloads remain immutable until an explicitly authorized revision.
CREATE FUNCTION public.wl_review_day_completeness(p_site_id uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); cal jsonb; monitoring jsonb;
 expected int; saved int; qualified int; boundary int; quarters int; reviewed_quarters int;
BEGIN
 cal:=wl_my_business_day_v2(p_site_id,p_date);
 IF cal->>'state' IS DISTINCT FROM 'scheduled' OR cal->>'complete' IS DISTINCT FROM 'true' THEN
  RETURN jsonb_build_object('schema','review-completeness-v1','status','not_eligible');
 END IF;
 monitoring:=wl_my_business_day_monitoring_v2(p_site_id,p_date);
 WITH eligible AS (
  SELECT DISTINCT h AS hour_start
  FROM jsonb_array_elements(cal->'windows') w
  CROSS JOIN LATERAL generate_series(date_trunc('hour',(w->>'from')::timestamptz,'UTC'),
    date_trunc('hour',(w->>'to')::timestamptz,'UTC'),interval '1 hour') h
  WHERE h < (w->>'to')::timestamptz AND h+interval '1 hour' > (w->>'from')::timestamptz
 ), scoped AS (
  SELECT e.hour_start,r.id,r.review,r.stills_reviewed,EXISTS(
    SELECT 1 FROM jsonb_array_elements(cal->'windows') w WHERE e.hour_start >= (w->>'from')::timestamptz
      AND e.hour_start+interval '1 hour' <= (w->>'to')::timestamptz) AS full_hour
  FROM eligible e LEFT JOIN chatgpt_hourly_reviews r ON r.site_id=p_site_id AND r.tenant_id=t AND r.hour_start=e.hour_start
 )
 SELECT count(*),count(id),count(*) FILTER(WHERE full_hour AND review->>'review_status'='complete' AND cardinality(stills_reviewed)>0),
  count(*) FILTER(WHERE NOT full_hour) INTO expected,saved,qualified,boundary FROM scoped;
 WITH slots AS (
  SELECT DISTINCT q AS interval_start
  FROM jsonb_array_elements(cal->'windows') w
  CROSS JOIN LATERAL generate_series(date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz),
   (w->>'to')::timestamptz,interval '15 minutes') q
  WHERE q >= (w->>'from')::timestamptz AND q+interval '15 minutes' <= (w->>'to')::timestamptz
 )
 SELECT count(*),count(*) FILTER(WHERE r.status='complete')
 INTO quarters,reviewed_quarters FROM slots q LEFT JOIN review_intervals r ON r.site_id=p_site_id AND r.tenant_id=t
 AND r.interval_start=q.interval_start AND r.business_date=p_date;
 RETURN jsonb_build_object('schema','review-completeness-v1','status',
  CASE WHEN expected>0 AND expected-boundary=qualified AND quarters>0 AND quarters=reviewed_quarters
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w WHERE
      (w->>'from')::timestamptz<>date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz)
      OR (w->>'to')::timestamptz<>date_bin(interval '15 minutes',(w->>'to')::timestamptz,'2000-01-01 UTC'::timestamptz))
    AND monitoring->>'fully_monitored'='true' THEN 'reviewed' ELSE 'provisional' END,
  'expected_hours',expected,'saved_hours',saved,'qualified_hours',qualified,'boundary_hours',boundary,
  'expected_quarter_hours',quarters,'complete_quarter_hours',reviewed_quarters,
  'fully_monitored',monitoring->'fully_monitored');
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

  v_payload:=v_payload||jsonb_build_object('business_measurements',public.wl_report_business_measurements(p_site_id,v_date));
  v_payload:=v_payload||jsonb_build_object('review_completeness',public.wl_review_day_completeness(p_site_id,v_date));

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
REVOKE ALL ON FUNCTION public.wl_generate_daily_report(uuid,date,boolean) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_generate_daily_report(uuid,date,boolean) TO service_role;


CREATE FUNCTION public.wl_review_publish_day_v2(p_site_id uuid,p_date date,p_report_id uuid,p_revision integer,
 p_summary text,p_highlights jsonb,p_action_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); r report_snapshots; cal jsonb; result jsonb; fingerprint text; state text;
BEGIN
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 cal:=wl_my_business_day_v2(p_site_id,p_date);
 IF cal->>'state' IS DISTINCT FROM 'scheduled' OR cal->>'complete' IS DISTINCT FROM 'true' THEN
  RETURN jsonb_build_object('ok',false,'reason','business_day_not_eligible');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text||':'||p_date::text,250));
 SELECT * INTO r FROM report_snapshots WHERE id=p_report_id AND site_id=p_site_id AND tenant_id=t AND report_date=p_date FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','report_scope_mismatch');END IF;
 IF r.payload#>>'{business_measurements,schema}' IS DISTINCT FROM 'business-measurements-v1'
 OR r.payload#>>'{business_measurements,site_id}' IS DISTINCT FROM p_site_id::text
 OR r.payload#>>'{business_measurements,date}' IS DISTINCT FROM p_date::text
 OR r.payload#>>'{review_completeness,schema}' IS DISTINCT FROM 'review-completeness-v1'
 OR coalesce(r.payload#>>'{review_completeness,status}','') NOT IN('reviewed','provisional') THEN
  RETURN jsonb_build_object('ok',false,'reason','legacy_or_unqualified_frozen_report');
 END IF;
 fingerprint:=md5(jsonb_build_array(p_summary,p_highlights,p_action_items)::text);
 state:=r.payload#>>'{review_completeness,status}';
 IF r.payload#>>'{review_audit,daily_compile,fingerprint}'=fingerprint THEN
  RETURN jsonb_build_object('ok',true,'already_published',true,'report_id',r.id,'revision',r.revision,'business_date',p_date,'status',state);
 END IF;
 IF r.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('ok',false,'reason','revision_changed');END IF;
 IF r.payload#>>'{review_audit,daily_compile,fingerprint}' IS NOT NULL THEN
  RETURN jsonb_build_object('ok',false,'reason','already_compiled_revision');
 END IF;
 -- Existing publisher enforces owner language and action-item structure. It cannot change the frozen numerical block.
 result:=wl_review_publish_day(p_site_id,p_date,p_summary,p_highlights,p_action_items);
 UPDATE report_snapshots SET payload=(payload-'custom_metrics')||jsonb_build_object('review_audit',
  jsonb_set(payload->'review_audit','{daily_compile}',(payload#>'{review_audit,daily_compile}')||
    jsonb_build_object('fingerprint',fingerprint,'source_revision',p_revision,'status',state),true)),
  pdf_sha256=NULL,pdf_bytes=NULL
 WHERE id=r.id AND tenant_id=t AND site_id=p_site_id;
 RETURN result||jsonb_build_object('status',state,'source_revision',p_revision);
END $$;
REVOKE ALL ON FUNCTION public.wl_review_publish_day_v2(uuid,date,uuid,integer,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_publish_day_v2(uuid,date,uuid,integer,text,jsonb,jsonb) TO watchlog_reviewer;
