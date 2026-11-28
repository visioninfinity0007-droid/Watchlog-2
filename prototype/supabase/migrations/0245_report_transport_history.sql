-- Customer delivery history is a record of transport outcomes, not proof of receipt.
-- Keep historical delivery rows and the original RPC compatible.
CREATE FUNCTION public.wl_my_delivery_history_v2(p_site_id uuid,p_days int DEFAULT 90)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=public.wl_assert_my_site(p_site_id); tz text; since_date date; r jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'Choose 1 to 90 days' USING errcode='22023';END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 since_date:=(now() AT TIME ZONE tz)::date-p_days+1;
 WITH records AS (
  SELECT 'outbox:'||d.id AS id,d.report_date AS date,d.channel,
   CASE WHEN d.status='sent' THEN CASE WHEN nullif(btrim(d.provider_message_id),'') IS NOT NULL AND d.sent_at IS NOT NULL THEN 'provider_accepted' ELSE 'send_recorded' END
    WHEN d.status<>'sent' AND EXISTS(SELECT 1 FROM report_deliveries old WHERE old.tenant_id=t AND old.site_id=p_site_id AND old.report_date=d.report_date AND old.channel=d.channel AND old.destination=d.destination AND old.status='sent') THEN 'superseded'
    WHEN d.status IN ('pending','sending','failed') AND (NOT coalesce(wl_reporting_enabled(t),false) OR NOT EXISTS(
     SELECT 1 FROM report_recipients rr WHERE rr.tenant_id=t AND (rr.site_id IS NULL OR rr.site_id=p_site_id) AND rr.enabled AND rr.channel=d.channel AND rr.destination=d.destination)) THEN 'paused'
    ELSE d.status END AS status,
   d.updated_at AS recorded_at,d.sent_at,d.attempts,'current'::text AS source
  FROM delivery_outbox d WHERE d.tenant_id=t AND d.site_id=p_site_id AND d.report_id IS NOT NULL AND d.report_date>=since_date
  UNION ALL
  SELECT 'legacy:'||d.id,d.report_date,d.channel,
   CASE WHEN d.status='sent' THEN CASE WHEN nullif(btrim(d.provider_id),'') IS NOT NULL THEN 'provider_accepted' ELSE 'send_recorded' END ELSE d.status END,
   d.sent_at,CASE WHEN d.status='sent' THEN d.sent_at END,NULL::int,'historical'
  FROM report_deliveries d WHERE d.tenant_id=t AND d.site_id=p_site_id AND d.report_date>=since_date
   AND NOT EXISTS(SELECT 1 FROM delivery_outbox o WHERE o.tenant_id=t AND o.site_id=p_site_id AND o.report_date=d.report_date AND o.channel=d.channel AND o.destination=d.destination AND nullif(d.provider_id,'') IS NOT NULL AND o.provider_message_id=d.provider_id)
 ), limited AS (SELECT * FROM records ORDER BY recorded_at DESC NULLS LAST,id LIMIT 100)
 SELECT coalesce(jsonb_agg(to_jsonb(limited) ORDER BY recorded_at DESC NULLS LAST,id),'[]'::jsonb) INTO r FROM limited;
 RETURN jsonb_build_object('schema','delivery-history-v2','site_id',p_site_id,'timezone',tz,'items',r);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_delivery_history_v2(uuid,int) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_delivery_history_v2(uuid,int) TO authenticated;

-- Versioned service claim: recheck account and recipient authorization at claim time.
-- Preserve the old primitive for legacy clients; the report runner must use this path.
CREATE FUNCTION public.wl_outbox_claim_v2(p_channel text,p_limit int DEFAULT 50,p_stale_seconds int DEFAULT 300,p_site_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb;
BEGIN
 IF p_channel IS NULL OR p_channel NOT IN ('whatsapp','email') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_stale_seconds IS NULL OR p_stale_seconds NOT BETWEEN 60 AND 86400 THEN
  RAISE EXCEPTION 'Invalid delivery claim' USING errcode='22023';END IF;
 WITH due AS (
  SELECT d.id FROM delivery_outbox d
  JOIN report_snapshots s ON s.id=d.report_id AND s.tenant_id=d.tenant_id AND s.site_id=d.site_id AND s.report_date=d.report_date
  WHERE d.channel=p_channel AND (p_site_id IS NULL OR d.site_id=p_site_id)
   AND coalesce(wl_reporting_enabled(d.tenant_id),false)
   AND EXISTS(SELECT 1 FROM report_recipients rr WHERE rr.tenant_id=d.tenant_id AND (rr.site_id IS NULL OR rr.site_id=d.site_id) AND rr.channel=d.channel AND rr.destination=d.destination AND rr.enabled)
   AND (d.status='pending' OR (d.status IN ('failed','sending') AND d.updated_at<now()-make_interval(secs=>p_stale_seconds)))
   AND NOT EXISTS(SELECT 1 FROM report_deliveries old WHERE old.tenant_id=d.tenant_id AND old.site_id=d.site_id AND old.report_date=d.report_date AND old.channel=d.channel AND old.destination=d.destination AND old.status='sent')
  ORDER BY d.created_at,d.id LIMIT p_limit FOR UPDATE OF d SKIP LOCKED
 ), claimed AS (
  UPDATE delivery_outbox d SET status='sending',attempts=d.attempts+1,updated_at=now()
   FROM due WHERE d.id=due.id RETURNING d.id,d.idempotency_key,d.destination,d.report_id,d.attempts
 )
 SELECT coalesce(jsonb_agg(to_jsonb(claimed) ORDER BY id),'[]'::jsonb) INTO r FROM claimed;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.wl_outbox_claim_v2(text,int,int,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_outbox_claim_v2(text,int,int,uuid) TO service_role;

-- Compatibility snapshot status describes send attempts, not handset/inbox receipts.
-- Evaluate every enabled endpoint (including both channels); one successful send is not all.
CREATE FUNCTION public.wl_refresh_report_transport_status(p_report_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.report_snapshots; result text; n int; accepted_count int; failed_count int;
BEGIN
 SELECT * INTO s FROM report_snapshots WHERE id=p_report_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown report' USING errcode='22023';END IF;
 IF NOT coalesce(wl_reporting_enabled(s.tenant_id),false) THEN result:='skipped';
 ELSE
  WITH endpoints AS (
   SELECT DISTINCT r.channel,r.destination FROM report_recipients r WHERE r.tenant_id=s.tenant_id AND (r.site_id IS NULL OR r.site_id=s.site_id) AND r.enabled
  ), outcomes AS (
   SELECT e.channel,e.destination,
    EXISTS(SELECT 1 FROM delivery_outbox o WHERE o.report_id=s.id AND o.tenant_id=s.tenant_id AND o.site_id=s.site_id AND o.channel=e.channel AND o.destination=e.destination AND o.status='sent' AND nullif(btrim(o.provider_message_id),'') IS NOT NULL AND o.sent_at IS NOT NULL)
     OR EXISTS(SELECT 1 FROM report_deliveries d WHERE d.tenant_id=s.tenant_id AND d.site_id=s.site_id AND d.report_date=s.report_date AND d.channel=e.channel AND d.destination=e.destination AND d.status='sent' AND nullif(btrim(d.provider_id),'') IS NOT NULL) AS accepted,
    EXISTS(SELECT 1 FROM delivery_outbox o WHERE o.report_id=s.id AND o.tenant_id=s.tenant_id AND o.site_id=s.site_id AND o.channel=e.channel AND o.destination=e.destination AND o.status='failed') AS failed
   FROM endpoints e
  )
  SELECT count(*),count(*) FILTER(WHERE o.accepted),count(*) FILTER(WHERE o.failed AND NOT o.accepted) INTO n,accepted_count,failed_count FROM outcomes o;
  result:=CASE WHEN n=0 THEN 'skipped' WHEN n=accepted_count THEN 'delivered' WHEN failed_count>0 THEN 'failed' ELSE 'pending' END;
 END IF;
 UPDATE report_snapshots SET delivery_status=result WHERE id=s.id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_refresh_report_transport_status(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_refresh_report_transport_status(uuid) TO service_role;
