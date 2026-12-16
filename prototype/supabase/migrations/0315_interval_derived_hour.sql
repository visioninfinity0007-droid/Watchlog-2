-- Explicit interval-only hourly save; no scheduling or live pilot activation.
-- Preserve legacy reports and independent urgent-event reviews. Never qualify
-- legacy samples as complete hourly intelligence (no configuration/evidence lineage).
CREATE TABLE public.interval_hour_receipts (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 hour_start timestamptz NOT NULL,
 hourly_review_id bigint NOT NULL UNIQUE REFERENCES public.chatgpt_hourly_reviews(id) ON DELETE CASCADE,
 source_hash text NOT NULL,
 saved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,hour_start)
);
ALTER TABLE public.interval_hour_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.interval_hour_receipts FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_interval_hour_inputs(p_site uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE t uuid:=wl_review_site_guard(p_site); tz text; d date; cal jsonb; day_found date;
 partitions jsonb; rows jsonb; measures jsonb; cfg jsonb; refs bigint[]; n int; q int; complete int; source jsonb;
BEGIN
 IF p_hour IS NULL OR NOT isfinite(p_hour) OR p_hour<>date_trunc('hour',p_hour,'UTC') OR p_hour+interval '1 hour 5 minutes'>now() OR p_hour<now()-interval '48 hours' THEN
  RAISE EXCEPTION 'Settled completed UTC hour within 48 hours required' USING errcode='22023';END IF;
 IF NOT coalesce(wl_reporting_enabled(t),false) OR EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=p_site) THEN
  RETURN jsonb_build_object('ok',false,'reason','governed_or_disabled_source');END IF;
 SELECT timezone INTO tz FROM sites WHERE id=p_site AND tenant_id=t;
 FOR d IN SELECT (p_hour AT TIME ZONE tz)::date-1 UNION ALL SELECT (p_hour AT TIME ZONE tz)::date LOOP
  cal:=wl_calendar_day_checked(t,p_site,d);
  IF cal->>'state'='scheduled' AND EXISTS(SELECT 1 FROM jsonb_array_elements(cal->'windows') w WHERE p_hour >= (w->>'from')::timestamptz AND p_hour+interval '1 hour'<=(w->>'to')::timestamptz) THEN
   IF day_found IS NOT NULL THEN RETURN jsonb_build_object('ok',false,'reason','ambiguous_business_date');END IF;
   day_found:=d;
  END IF;
 END LOOP;
 IF day_found IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','outside_full_operating_hour');END IF;
 IF EXISTS(SELECT 1 FROM wl36_customer_releases WHERE tenant_id=t AND site_id=p_site AND business_date=day_found) THEN
  RETURN jsonb_build_object('ok',false,'reason','governed_or_disabled_source');END IF;
 WITH slots AS (SELECT p_hour+i*interval '15 minutes' AS st FROM generate_series(0,3) i)
 SELECT jsonb_agg(jsonb_build_object('start',s.st,'status',coalesce(r.status,'missing'),'reviewed_at',r.reviewed_at,
 'observations',coalesce(r.observations,'[]'::jsonb),'evidence_ids',coalesce(r.evidence_ids,'{}')) ORDER BY s.st),
 count(r.reviewed_at),count(*) FILTER(WHERE r.status='complete' AND r.reviewed_at IS NOT NULL)
 INTO partitions,q,complete FROM slots s LEFT JOIN review_intervals r ON r.site_id=p_site AND r.tenant_id=t AND r.interval_start=s.st AND r.business_date=day_found AND r.status IN ('complete','partial','unavailable');
 IF q<>4 THEN RETURN jsonb_build_object('ok',false,'reason','awaiting_four_saved_intervals','saved_intervals',q,'complete_intervals',complete);END IF;
 -- Current eligible camera configuration is included in the fence; do not expose an excluded or stale camera.
 cfg:=wl_review_manifest(p_site);
 WITH obs AS (
 SELECT (o->>'camera_id')::uuid cam,(o->>'people_max')::numeric peak,(o->>'people_avg')::numeric av,(o->>'sample_count')::int n,o->'event_ids' ids
 FROM jsonb_array_elements(partitions) p CROSS JOIN LATERAL jsonb_array_elements(p->'observations') o
 JOIN cameras c ON c.id=(o->>'camera_id')::uuid AND c.site_id=p_site AND c.tenant_id=t AND c.is_configured AND coalesce(c.is_canonical,true)
 AND c.channel !~ '^legacy-' AND NOT coalesce(c.image_review_excluded,false)
 WHERE p->>'status' IN ('complete','partial')
 ), grouped AS (
 SELECT cam,max(peak) peak,sum(obs.av*obs.n)/nullif(sum(obs.n),0) av,sum(obs.n) n FROM obs GROUP BY cam
 ), ids AS (
 SELECT cam,jsonb_agg(e::bigint ORDER BY e::bigint) ids FROM obs CROSS JOIN LATERAL jsonb_array_elements_text(obs.ids) e GROUP BY cam
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',g.cam,'camera',wl_camera_label(g.cam),'people_max',g.peak,
 'people_avg',g.av,'sample_count',g.n,'event_ids',i.ids) ORDER BY g.cam),'[]'::jsonb)
 INTO rows FROM grouped g JOIN ids i USING(cam);
 SELECT coalesce(array_agg(e::bigint ORDER BY e::bigint),'{}'),count(DISTINCT e::bigint)
 INTO refs,n FROM jsonb_array_elements(rows) r CROSS JOIN LATERAL jsonb_array_elements_text(r->'event_ids') e;
 IF n<>cardinality(refs) OR n>256 OR EXISTS(SELECT 1 FROM jsonb_array_elements(rows) r WHERE (r->>'sample_count')::int<>jsonb_array_length(r->'event_ids')
 OR (r->>'people_max')::numeric NOT BETWEEN 0 AND 500 OR (r->>'people_max')::numeric<>trunc((r->>'people_max')::numeric)
 OR (r->>'people_avg')::numeric NOT BETWEEN 0 AND (r->>'people_max')::numeric) THEN
 RETURN jsonb_build_object('ok',false,'reason','invalid_or_duplicate_saved_evidence');END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',key,'value',null,'note','Not confirmed by saved camera view counts.','event_ids','[]'::jsonb) ORDER BY key),'[]'::jsonb)
 INTO measures FROM site_review_metrics WHERE site_id=p_site AND tenant_id=t AND active;
 source:=jsonb_build_object('site_id',p_site,'tenant_id',t,'hour_start',p_hour,'business_date',day_found,'partitions',partitions,'configuration',cfg);
 RETURN jsonb_build_object('ok',true,'site_id',p_site,'tenant_id',t,'hour_start',p_hour,'business_date',day_found,'source_hash',md5(source::text),
 'saved_intervals',q,'complete_intervals',complete,'occupancy',rows,'metrics',measures,'stills_reviewed',refs,
 'status',CASE WHEN n=0 THEN 'unavailable' ELSE 'partial' END);
END $$;
REVOKE ALL ON FUNCTION public.wl_interval_hour_inputs(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_interval_hour_inputs(uuid,timestamptz) TO watchlog_reviewer;

CREATE FUNCTION public.wl_guard_interval_derived_hour() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM interval_hour_receipts WHERE hourly_review_id=OLD.id) THEN
  RAISE EXCEPTION 'Interval-derived hourly receipt is immutable; reconcile separately' USING errcode='55000';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl_guard_interval_derived_hour() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl_interval_hour_immutable BEFORE UPDATE ON public.chatgpt_hourly_reviews FOR EACH ROW EXECUTE FUNCTION public.wl_guard_interval_derived_hour();

CREATE FUNCTION public.wl_save_interval_hour(p_site uuid,p_hour timestamptz,p_hash text)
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
 INSERT INTO interval_hour_receipts(site_id,tenant_id,hour_start,hourly_review_id,source_hash) VALUES(p_site,t,p_hour,h,p_hash);
 -- Exhaust the legacy claim slot: future retries cannot overwrite the frozen receipt.
 UPDATE review_hour_claims SET attempts=3,status=state,lease_until=now() WHERE site_id=p_site AND hour_start=p_hour AND token=tok;
 RETURN jsonb_build_object('ok',true,'id',h,'site_id',p_site,'hour_start',p_hour,'source_hash',p_hash,'status',state);
END $$;
REVOKE ALL ON FUNCTION public.wl_save_interval_hour(uuid,timestamptz,text) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_save_interval_hour(uuid,timestamptz,text) TO watchlog_reviewer;
