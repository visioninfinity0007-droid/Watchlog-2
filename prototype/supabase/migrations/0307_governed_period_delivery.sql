CREATE FUNCTION public.wl_saved_report_period_internal(t uuid,p_site uuid,p_days integer,p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE tz text; last_date date; d date; cal jsonb; finish timestamptz;
 r report_snapshots; b jsonb; rows jsonb; days jsonb:='[]'; state text; n int:=0; qualified int:=0; complete int:=0;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (7,28,29,30,31) THEN RAISE EXCEPTION 'Invalid period' USING errcode='22023'; END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site AND tenant_id=t;
 IF NOT FOUND OR tz IS NULL THEN RAISE EXCEPTION 'Site unavailable' USING errcode='42501'; END IF;
 last_date:=coalesce(p_end,(now() AT TIME ZONE tz)::date-1);
 IF NOT isfinite(last_date) OR last_date<date '2000-01-01' OR last_date>=(now() AT TIME ZONE tz)::date THEN RAISE EXCEPTION 'Completed dates only' USING errcode='22023'; END IF;
 FOR i IN 0..p_days-1 LOOP
  d:=last_date-i; cal:=wl_calendar_day_checked(t,p_site,d);
  finish:=NULL;
  IF cal->>'state'='scheduled' THEN SELECT max((w->>'to')::timestamptz) INTO finish FROM jsonb_array_elements(cal->'windows') w; END IF;
  SELECT * INTO r FROM report_snapshots WHERE tenant_id=t AND site_id=p_site AND report_date=d;
  rows:='[]'; b:=r.payload->'business_measurements';
  state:=CASE WHEN r.id IS NULL THEN 'missing' WHEN r.payload#>>'{meta,partial_day}'='true' THEN 'provisional' ELSE 'unqualified' END;
  IF r.id IS NOT NULL THEN n:=n+1; END IF;
  IF cal->>'state'='scheduled' AND finish IS NOT NULL AND finish<=now() THEN complete:=complete+1; END IF;
  IF r.id IS NOT NULL AND b->>'schema'='business-measurements-v1' AND b->>'site_id'=p_site::text AND b->>'date'=d::text
   AND r.payload#>>'{meta,date}'=d::text AND coalesce(r.payload#>>'{meta,site_id}',p_site::text)=p_site::text
   AND jsonb_typeof(b->'measurements')='array' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('key',v->>'key','label',v->>'label','unit',v->>'unit','value',v->'value','denominator',v->'denominator','denominator_unit',v->>'denominator_unit') ORDER BY ord),'[]')
   INTO rows FROM jsonb_array_elements(b->'measurements') WITH ORDINALITY AS x(v,ord)
   WHERE jsonb_typeof(v->'value')='number' AND jsonb_typeof(v->'denominator')='number'
    AND CASE WHEN jsonb_typeof(v->'value')='number' AND jsonb_typeof(v->'denominator')='number' THEN
      (v->>'value')::numeric BETWEEN 0 AND 9007199254740991 AND (v->>'denominator')::numeric BETWEEN 1 AND 9007199254740991
      AND (v->>'denominator')::numeric=trunc((v->>'denominator')::numeric) ELSE false END
    AND nullif(v->>'label','') IS NOT NULL AND nullif(v->>'unit','') IS NOT NULL AND nullif(v->>'denominator_unit','') IS NOT NULL;
   IF jsonb_array_length(rows)>0 THEN
    qualified:=qualified+1;
    state:=CASE WHEN state='provisional' OR r.payload#>>'{review_completeness,status}' IS DISTINCT FROM 'reviewed' OR cal->>'state' IS DISTINCT FROM 'scheduled' OR finish IS NULL OR finish>now() THEN 'provisional' ELSE 'reviewed' END;
   END IF;
  END IF;
  days:=days||jsonb_build_array(jsonb_build_object('date',d,'calendar_state',cal->>'state','status',state,'report_id',r.id,'revision',r.revision,'measurements',rows));
 END LOOP;
 RETURN jsonb_build_object('schema','saved-report-period-v1','site_id',p_site,'end_date',last_date,'days_requested',p_days,'saved_days',n,'qualified_days',qualified,'completed_scheduled_days',complete,'days',days);
END $$;
REVOKE ALL ON FUNCTION public.wl_saved_report_period_internal(uuid,uuid,integer,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE OR REPLACE FUNCTION public.wl_my_saved_report_period(p_site uuid,p_days integer DEFAULT 7,p_end date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_days IS NULL OR p_days NOT IN (7,30) THEN RAISE EXCEPTION 'Invalid comparison period' USING errcode='22023';END IF;
 RETURN wl_saved_report_period_internal(wl_assert_my_site(p_site),p_site,p_days,p_end);
END $$;

-- Owner-approved recurring period delivery is separate from daily recipient settings.
CREATE TABLE public.period_report_preferences(
 site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 recipient_id uuid NOT NULL,
 cadence text NOT NULL CHECK(cadence IN ('weekly','monthly')),
 channel text NOT NULL CHECK(channel IN ('email','whatsapp')),
 destination text NOT NULL,
 enabled boolean NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 approved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,recipient_id,cadence)
);
CREATE TABLE public.period_report_runs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
 cadence text NOT NULL CHECK(cadence IN ('weekly','monthly')),
 end_date date NOT NULL,
 payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(site_id,cadence,end_date)
);
CREATE TABLE public.period_report_outbox(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 run_id uuid NOT NULL REFERENCES period_report_runs(id) ON DELETE CASCADE,
 recipient_id uuid NOT NULL,
 preference_revision integer NOT NULL,
 channel text NOT NULL CHECK(channel IN ('email','whatsapp')),
 destination text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','provider_accepted','unconfirmed','cancelled')),
 claim_token uuid,
 claimed_at timestamptz,
 completed_at timestamptz,
 provider_id text,
 UNIQUE(run_id,channel,destination)
);
ALTER TABLE period_report_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE period_report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE period_report_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON period_report_preferences,period_report_runs,period_report_outbox FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_my_period_delivery(p_site uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site);
BEGIN
 RETURN jsonb_build_object('site_id',p_site,'schema','period-delivery-v1','can_edit',EXISTS(SELECT 1 FROM memberships WHERE user_id=auth.uid() AND tenant_id=t AND role='owner'),
 'preferences',coalesce((SELECT jsonb_agg(jsonb_build_object('recipient_id',p.recipient_id,'cadence',p.cadence,'revision',p.revision,
 'enabled',p.enabled AND EXISTS(SELECT 1 FROM report_recipients r WHERE r.id=p.recipient_id AND r.tenant_id=t AND (r.site_id IS NULL OR r.site_id=p_site) AND r.enabled AND r.channel=p.channel AND r.destination=p.destination)))
 FROM period_report_preferences p WHERE p.tenant_id=t AND p.site_id=p_site),'[]'::jsonb),
 'history',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.end_date DESC,h.cadence) FROM
 (SELECT r.end_date,r.cadence,count(*) AS endpoints,count(*) FILTER(WHERE o.status='provider_accepted') AS provider_accepted,
 count(*) FILTER(WHERE o.status='unconfirmed' OR (o.status='sending' AND o.claimed_at<now()-interval '10 minutes')) AS unconfirmed,
 count(*) FILTER(WHERE o.status='cancelled') AS cancelled
 FROM period_report_runs r JOIN period_report_outbox o ON o.run_id=r.id WHERE r.tenant_id=t AND r.site_id=p_site GROUP BY r.id,r.end_date,r.cadence ORDER BY r.end_date DESC LIMIT 30) h),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.wl_my_period_delivery(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_my_period_delivery(uuid) TO authenticated;

CREATE FUNCTION public.wl_set_period_delivery(p_site uuid,p_recipient uuid,p_cadence text,p_enabled boolean,p_expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site); r report_recipients; old period_report_preferences; v int;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE user_id=auth.uid() AND tenant_id=t AND role='owner') THEN RAISE EXCEPTION 'Owner required' USING errcode='42501';END IF;
 IF p_cadence IS NULL OR p_cadence NOT IN ('weekly','monthly') OR p_enabled IS NULL OR p_expected IS NULL OR p_expected<0 THEN RAISE EXCEPTION 'Invalid preference' USING errcode='22023';END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 SELECT * INTO r FROM report_recipients WHERE id=p_recipient AND tenant_id=t AND (site_id IS NULL OR site_id=p_site) FOR UPDATE;
 IF NOT FOUND OR (p_enabled AND NOT r.enabled) OR r.channel NOT IN ('email','whatsapp') THEN RAISE EXCEPTION 'Recipient unavailable' USING errcode='42501';END IF;
 SELECT * INTO old FROM period_report_preferences WHERE site_id=p_site AND recipient_id=p_recipient AND cadence=p_cadence;
 v:=coalesce(old.revision,0);
 IF v<>p_expected THEN RAISE EXCEPTION 'Preference changed' USING errcode='40001';END IF;
 INSERT INTO period_report_preferences(site_id,tenant_id,recipient_id,cadence,channel,destination,enabled,revision,approved_by)
 VALUES(p_site,t,r.id,p_cadence,r.channel,r.destination,p_enabled,v+1,auth.uid())
 ON CONFLICT(site_id,recipient_id,cadence) DO UPDATE SET channel=excluded.channel,destination=excluded.destination,enabled=excluded.enabled,revision=excluded.revision,approved_by=excluded.approved_by,approved_at=now();
 RETURN wl_my_period_delivery(p_site);
END $$;
REVOKE ALL ON FUNCTION public.wl_set_period_delivery(uuid,uuid,text,boolean,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_set_period_delivery(uuid,uuid,text,boolean,integer) TO authenticated;

-- Service-only bounded due-period staging. Previous calendar week or previous calendar month.
-- No retroactive opt-in; no past-period catch-up after its 3-day scheduling window.
CREATE FUNCTION public.wl_stage_period_delivery_internal(p_site uuid,p_cadence text,p_now timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s sites; today date; start_date date; end_date date; n int; run_id uuid; enqueued int;
BEGIN
 IF p_cadence IS NULL OR p_cadence NOT IN ('weekly','monthly') THEN RAISE EXCEPTION 'Invalid cadence' USING errcode='22023';END IF;
 SELECT * INTO s FROM sites WHERE id=p_site FOR UPDATE;
 IF NOT FOUND OR NOT coalesce(wl_reporting_enabled(s.tenant_id),false) THEN RETURN jsonb_build_object('enqueued',0,'reason','unavailable');END IF;
 today:=(p_now AT TIME ZONE s.timezone)::date;
 IF p_cadence='weekly' THEN end_date:=today-extract(isodow FROM today)::int;start_date:=end_date-6;
 ELSE end_date:=date_trunc('month',today)::date-1;start_date:=date_trunc('month',end_date)::date;END IF;
 IF today>end_date+3 THEN RETURN jsonb_build_object('enqueued',0,'reason','outside_due_window');END IF;
 IF NOT EXISTS(SELECT 1 FROM period_report_preferences p JOIN report_recipients r ON r.id=p.recipient_id
 WHERE p.site_id=s.id AND p.tenant_id=s.tenant_id AND p.cadence=p_cadence AND p.enabled AND p.approved_at<(end_date+1)::timestamp AT TIME ZONE s.timezone
 AND r.enabled AND r.tenant_id=s.tenant_id AND (r.site_id IS NULL OR r.site_id=s.id) AND r.channel=p.channel AND r.destination=p.destination) THEN
 RETURN jsonb_build_object('enqueued',0,'reason','no_approved_endpoints');END IF;
 n:=end_date-start_date+1;
 INSERT INTO period_report_runs(tenant_id,site_id,cadence,end_date,payload)
 VALUES(s.tenant_id,s.id,p_cadence,end_date,wl_saved_report_period_internal(s.tenant_id,s.id,n,end_date))
 ON CONFLICT ON CONSTRAINT period_report_runs_site_id_cadence_end_date_key DO NOTHING RETURNING id INTO run_id;
 IF run_id IS NULL THEN RETURN jsonb_build_object('enqueued',0,'reason','already_staged');END IF;
 INSERT INTO period_report_outbox(run_id,recipient_id,preference_revision,channel,destination)
 SELECT DISTINCT ON (p.channel,p.destination) run_id,p.recipient_id,p.revision,p.channel,p.destination FROM period_report_preferences p JOIN report_recipients r ON r.id=p.recipient_id
 WHERE p.site_id=s.id AND p.tenant_id=s.tenant_id AND p.cadence=p_cadence AND p.enabled AND p.approved_at<(end_date+1)::timestamp AT TIME ZONE s.timezone
 AND r.enabled AND r.tenant_id=s.tenant_id AND (r.site_id IS NULL OR r.site_id=s.id) AND r.channel=p.channel AND r.destination=p.destination ORDER BY p.channel,p.destination,p.recipient_id;
 GET DIAGNOSTICS enqueued=ROW_COUNT;
 RETURN jsonb_build_object('run_id',run_id,'enqueued',enqueued,'end_date',end_date);
END $$;
REVOKE ALL ON FUNCTION public.wl_stage_period_delivery_internal(uuid,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE FUNCTION public.wl_stage_period_delivery(p_site uuid,p_cadence text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT wl_stage_period_delivery_internal(p_site,p_cadence,now())
$$;
REVOKE ALL ON FUNCTION public.wl_stage_period_delivery(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_stage_period_delivery(uuid,text) TO service_role;

CREATE FUNCTION public.wl_period_delivery_claim(p_site uuid,p_limit integer DEFAULT 10) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_site IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid claim' USING errcode='22023';END IF;
 -- Ambiguous/crashed attempts are never auto-retried.
 UPDATE period_report_outbox o SET status='unconfirmed',completed_at=now() FROM period_report_runs r
 WHERE o.run_id=r.id AND r.site_id=p_site AND o.status='sending' AND o.claimed_at<now()-interval '10 minutes';
 UPDATE period_report_outbox o SET status='cancelled',completed_at=now() FROM period_report_runs r
 WHERE o.run_id=r.id AND r.site_id=p_site AND o.status='pending' AND (r.created_at<now()-interval '3 days' OR NOT coalesce(wl_reporting_enabled(r.tenant_id),false)
 OR NOT EXISTS(SELECT 1 FROM period_report_preferences p JOIN report_recipients rr ON rr.id=p.recipient_id
 WHERE p.site_id=r.site_id AND p.tenant_id=r.tenant_id AND p.cadence=r.cadence AND p.recipient_id=o.recipient_id AND p.revision=o.preference_revision AND p.enabled
 AND p.channel=o.channel AND p.destination=o.destination AND rr.enabled AND rr.tenant_id=r.tenant_id AND (rr.site_id IS NULL OR rr.site_id=r.site_id) AND rr.channel=o.channel AND rr.destination=o.destination));
 WITH due AS (SELECT o.id FROM period_report_outbox o JOIN period_report_runs r ON r.id=o.run_id WHERE r.site_id=p_site AND o.status='pending' ORDER BY r.created_at,o.id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED),
 claimed AS (UPDATE period_report_outbox o SET status='sending',claimed_at=now(),claim_token=gen_random_uuid() FROM due WHERE o.id=due.id RETURNING o.*)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'claim_token',c.claim_token,'channel',c.channel,'destination',c.destination,'payload',r.payload,'cadence',r.cadence,'site_id',r.site_id)), '[]'::jsonb) INTO result
 FROM claimed c JOIN period_report_runs r ON r.id=c.run_id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_period_delivery_claim(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_period_delivery_claim(uuid,integer) TO service_role;
CREATE FUNCTION public.wl_period_delivery_mark(p_id uuid,p_token uuid,p_provider_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_token IS NULL OR length(coalesce(p_provider_id,''))>200 THEN RAISE EXCEPTION 'Invalid receipt' USING errcode='22023';END IF;
 UPDATE period_report_outbox SET status=CASE WHEN nullif(btrim(p_provider_id),'') IS NOT NULL THEN 'provider_accepted' ELSE 'unconfirmed' END,
 provider_id=nullif(btrim(p_provider_id),''),completed_at=now()
 WHERE id=p_id AND claim_token=p_token AND status='sending';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.wl_period_delivery_mark(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_period_delivery_mark(uuid,uuid,text) TO service_role;

CREATE FUNCTION public.wl_period_delivery_check(p_id uuid,p_token uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM period_report_outbox o JOIN period_report_runs r ON r.id=o.run_id
 JOIN period_report_preferences p ON p.site_id=r.site_id AND p.tenant_id=r.tenant_id AND p.cadence=r.cadence AND p.recipient_id=o.recipient_id AND p.revision=o.preference_revision
 JOIN report_recipients rr ON rr.id=o.recipient_id AND rr.tenant_id=r.tenant_id AND (rr.site_id IS NULL OR rr.site_id=r.site_id)
 WHERE o.id=p_id AND o.claim_token=p_token AND o.status='sending' AND o.claimed_at>=now()-interval '10 minutes'
 AND r.created_at>=now()-interval '3 days' AND coalesce(wl_reporting_enabled(r.tenant_id),false)
 AND p.enabled AND p.channel=o.channel AND p.destination=o.destination AND rr.enabled AND rr.channel=o.channel AND rr.destination=o.destination)
$$;
REVOKE ALL ON FUNCTION public.wl_period_delivery_check(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_period_delivery_check(uuid,uuid) TO service_role;
