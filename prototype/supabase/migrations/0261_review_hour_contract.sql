create or replace function public.wl_review_hour(p_site_id uuid, p_hour_start timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start);
        v_to timestamptz := date_trunc('hour', p_hour_start) + interval '1 hour';
begin
  return jsonb_build_object(
    'site_id', p_site_id, 'hour_start', v_from, 'hour_end', v_to,
    'timezone', (select timezone from sites where id = p_site_id),
    'stills', coalesce((select jsonb_agg(jsonb_build_object(
        'event_id', n.event_id, 'camera_id', c.id, 'camera', c.name, 'channel', c.channel, 'camera_purpose', c.purpose,
        'captured_at', n.captured_at, 'capture_source', n.capture_source, 'bytes', n.bytes) order by n.captured_at)
      from snapshots n join cameras c on c.id = n.camera_id
      where n.site_id = p_site_id and n.tenant_id=v_tenant and c.site_id=p_site_id and c.tenant_id=v_tenant and n.captured_at >= v_from and n.captured_at < v_to
        and c.is_configured
        and not coalesce(c.image_review_excluded, false)), '[]'::jsonb),
    'private_area_cameras_excluded', (select count(*) from cameras c where c.site_id = p_site_id and c.image_review_excluded),
    -- 0194: recorder inputs that are not monitored cameras (switched off or never set up).
    'unmonitored_inputs_excluded', (select count(*) from cameras c
                                     where c.site_id = p_site_id and not c.is_configured
                                       and coalesce(c.is_canonical, true)
                                       and c.channel !~ '^legacy-profile-'),
    'unmonitored_inputs_note', 'Recorder inputs that are switched off or not set up as cameras are left out. '
                               || 'They are not monitored cameras: never report them as black, dark or faulty.',
    'events_by_type', coalesce((select jsonb_object_agg(event_type, n) from (
        select e.event_type, count(*) n from events e
        where e.site_id = p_site_id and coalesce(e.device_ts, e.received_at) >= v_from and coalesce(e.device_ts, e.received_at) < v_to
        group by 1) q), '{}'::jsonb),
    'monitoring_gaps', coalesce((select jsonb_agg(jsonb_build_object('from', greatest(g.started_at, v_from),
        'to', least(coalesce(g.ended_at, now()), v_to), 'cause', g.cause))
      from agent_unreachable_intervals g
      -- the site's current site PC only: older registrations can leave stale open intervals behind
      where g.site_id = p_site_id
        and g.agent_id = (select a.id from agents a where a.site_id = p_site_id order by a.last_seen_at desc nulls last limit 1)
        and g.started_at < v_to and coalesce(g.ended_at, now()) > v_from), '[]'::jsonb),
    'existing_review', (select jsonb_build_object('summary', r.summary, 'review', r.review, 'updated_at', r.updated_at)
      from chatgpt_hourly_reviews r where r.site_id = p_site_id and r.hour_start = v_from)
  );
end $$;

CREATE TABLE public.review_hour_claims (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 hour_start timestamptz NOT NULL,
 token uuid NOT NULL,
 lease_until timestamptz NOT NULL,
 attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 3),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','complete','partial','unavailable')),
 PRIMARY KEY(site_id,hour_start)
);
ALTER TABLE public.review_hour_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_hour_claims FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_review_claim_hour(p_site_id uuid,p_hour timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); tok uuid:=gen_random_uuid(); r review_hour_claims;
BEGIN
 IF p_hour IS NULL OR p_hour<>date_trunc('hour',p_hour,'UTC') OR p_hour+interval '1 hour'>now() OR p_hour<now()-interval '48 hours' THEN
  RAISE EXCEPTION 'Use a completed UTC hour in the last 48 hours' USING errcode='22023';
 END IF;
 IF EXISTS(SELECT 1 FROM chatgpt_hourly_reviews h WHERE h.site_id=p_site_id AND h.hour_start=p_hour)
    AND NOT EXISTS(SELECT 1 FROM review_hour_claims j WHERE j.site_id=p_site_id AND j.hour_start=p_hour) THEN
  RETURN jsonb_build_object('ok',false,'reason','legacy_review_exists');
 END IF;
 INSERT INTO review_hour_claims(site_id,tenant_id,hour_start,token,lease_until,attempts)
 VALUES(p_site_id,t,p_hour,tok,now()+interval '20 minutes',1)
 ON CONFLICT(site_id,hour_start) DO UPDATE SET token=tok,lease_until=now()+interval '20 minutes',
 attempts=review_hour_claims.attempts+1 WHERE review_hour_claims.tenant_id=t AND review_hour_claims.status<>'complete'
 AND review_hour_claims.attempts<3 AND review_hour_claims.lease_until<=now() RETURNING * INTO r;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','already_claimed_complete_or_retry_limit');END IF;
 RETURN jsonb_build_object('ok',true,'claim_token',tok,'lease_until',r.lease_until,'attempts',r.attempts);
END $$;

CREATE FUNCTION public.wl_review_save_hour_v2(p_site_id uuid,p_hour timestamptz,p_token uuid,p_summary text,p_review jsonb,p_stills bigint[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_review_site_guard(p_site_id); r review_hour_claims; o jsonb; m jsonb; cfg site_review_metrics;
 cam uuid; ids bigint[]; prior bigint[]; rooms jsonb:='[]'; measures jsonb:='[]'; camera_label text; state text; result jsonb; expected int; present int;
BEGIN
 SELECT * INTO r FROM review_hour_claims WHERE site_id=p_site_id AND tenant_id=t AND hour_start=p_hour FOR UPDATE;
 IF NOT FOUND OR r.token IS DISTINCT FROM p_token OR p_token IS NULL OR r.lease_until<=now() OR r.status='complete' THEN
  RETURN jsonb_build_object('ok',false,'reason','missing_or_expired_claim');
 END IF;
 IF jsonb_typeof(p_review) IS DISTINCT FROM 'object' OR jsonb_typeof(p_review->'occupancy') IS DISTINCT FROM 'array'
  OR jsonb_typeof(p_review->'metrics') IS DISTINCT FROM 'array' OR cardinality(coalesce(p_stills,'{}'))>2000
  OR array_position(p_stills,NULL) IS NOT NULL OR EXISTS(SELECT 1 FROM unnest(p_stills) AS refs(eid) WHERE NOT EXISTS(
   SELECT 1 FROM snapshots n JOIN cameras c ON c.id=n.camera_id AND c.site_id=n.site_id AND c.tenant_id=n.tenant_id
   WHERE n.event_id=refs.eid AND n.site_id=p_site_id AND n.tenant_id=t AND c.is_configured
   AND NOT coalesce(c.image_review_excluded,false) AND n.captured_at>=p_hour AND n.captured_at<p_hour+interval '1 hour'
   AND n.image IS NOT NULL AND octet_length(n.image)>0)) THEN
  RAISE EXCEPTION 'Invalid hourly evidence or review fields' USING errcode='22023';
 END IF;
 FOR o IN SELECT value FROM jsonb_array_elements(p_review->'occupancy') LOOP
  cam:=(o->>'camera_id')::uuid;
  SELECT c.name||' (ch '||c.channel||')' INTO camera_label FROM cameras c WHERE c.id=cam AND c.site_id=p_site_id AND c.tenant_id=t
   AND c.is_configured AND NOT coalesce(c.image_review_excluded,false);
  IF NOT FOUND OR jsonb_typeof(o->'event_ids') IS DISTINCT FROM 'array'
   OR jsonb_typeof(o->'people_max') IS DISTINCT FROM 'number' OR jsonb_typeof(o->'people_avg') IS DISTINCT FROM 'number'
   OR jsonb_typeof(o->'sample_count') IS DISTINCT FROM 'number' THEN
   RAISE EXCEPTION 'Unqualified hourly occupancy' USING errcode='22023';
  END IF;
  SELECT array_agg(DISTINCT value::bigint) INTO ids FROM jsonb_array_elements_text(o->'event_ids');
  IF ids IS NULL OR NOT ids<@coalesce(p_stills,'{}') OR (o->>'sample_count')::numeric<>cardinality(ids)
   OR jsonb_array_length(o->'event_ids')<>cardinality(ids)
   OR (o->>'people_max')::numeric<0 OR (o->>'people_max')::numeric>500
   OR (o->>'people_max')::numeric<>trunc((o->>'people_max')::numeric)
   OR (o->>'people_avg')::numeric<0 OR (o->>'people_avg')::numeric>(o->>'people_max')::numeric
   OR (SELECT count(DISTINCT n.event_id) FROM snapshots n WHERE n.event_id=ANY(ids) AND n.camera_id=cam AND n.site_id=p_site_id AND n.tenant_id=t)<>cardinality(ids)
   OR (SELECT count(*) FROM jsonb_array_elements(p_review->'occupancy') q WHERE q->>'camera_id'=cam::text)<>1 THEN
   RAISE EXCEPTION 'Invalid hourly occupancy evidence or count' USING errcode='22023';
  END IF;
  rooms:=rooms||jsonb_build_array(jsonb_build_object('camera_id',cam,'camera',camera_label,
   'people_max',o->'people_max','people_avg',o->'people_avg','sample_count',cardinality(ids),'event_ids',ids));
 END LOOP;
 FOR cfg IN SELECT * FROM site_review_metrics WHERE site_id=p_site_id AND tenant_id=t AND active LOOP
  SELECT value INTO m FROM jsonb_array_elements(p_review->'metrics') WHERE value->>'key'=cfg.key;
  IF NOT FOUND OR (SELECT count(*) FROM jsonb_array_elements(p_review->'metrics') q WHERE q->>'key'=cfg.key)<>1
   OR jsonb_typeof(m->'value') IS NULL OR jsonb_typeof(m->'value') NOT IN('number','null')
   OR coalesce(trim(m->>'note'),'')='' OR NOT wl_review_owner_text_ok(m->>'note') THEN
   RAISE EXCEPTION 'Every enabled metric requires one value and evidence note' USING errcode='22023';
  END IF;
  IF jsonb_typeof(m->'value')='number' THEN
   IF jsonb_typeof(m->'event_ids') IS DISTINCT FROM 'array' OR (m->>'value')::numeric<0 THEN
    RAISE EXCEPTION 'Numeric metrics require evidence' USING errcode='22023';END IF;
   SELECT array_agg(DISTINCT value::bigint) INTO ids FROM jsonb_array_elements_text(m->'event_ids');
   IF ids IS NULL OR NOT ids<@coalesce(p_stills,'{}')
    OR (SELECT count(DISTINCT n.event_id) FROM snapshots n WHERE n.event_id=ANY(ids) AND n.site_id=p_site_id
        AND n.tenant_id=t AND n.camera_id=ANY(cfg.camera_ids))<>cardinality(ids)
    OR (cfg.key IN('people_entered','people_left') AND ((m->>'value')::numeric<=0
       OR (m->>'value')::numeric<>trunc((m->>'value')::numeric) OR cardinality(ids)<2)) THEN
    RAISE EXCEPTION 'Metric evidence or direction count not qualified; use null when unconfirmed' USING errcode='22023';
   END IF;
  ELSE ids:='{}'; END IF;
  measures:=measures||jsonb_build_array(jsonb_build_object('key',cfg.key,'value',m->'value','note',m->>'note','event_ids',ids));
 END LOOP;
 IF jsonb_array_length(measures)<>jsonb_array_length(p_review->'metrics') THEN
  RAISE EXCEPTION 'Unconfigured or duplicate metrics' USING errcode='22023';
 END IF;
 SELECT stills_reviewed INTO prior FROM chatgpt_hourly_reviews WHERE site_id=p_site_id AND tenant_id=t AND hour_start=p_hour;
 IF prior IS NOT NULL AND NOT prior<@coalesce(p_stills,'{}') THEN
  RETURN jsonb_build_object('ok',false,'reason','retry_would_discard_previous_evidence');
 END IF;
 SELECT count(*) INTO expected FROM cameras c WHERE c.site_id=p_site_id AND c.tenant_id=t AND c.is_configured AND NOT coalesce(c.image_review_excluded,false);
 present:=jsonb_array_length(rooms);
 state:=CASE WHEN cardinality(coalesce(p_stills,'{}'))=0 THEN 'unavailable'
  WHEN expected>0 AND expected=present AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(measures) q WHERE jsonb_typeof(q->'value')='null') THEN 'complete'
  ELSE 'partial' END;
 result:=wl_review_save_hour(p_site_id,p_hour,p_summary,p_review||jsonb_build_object('occupancy',rooms,'metrics',measures,
  'review_status',state,'expected_cameras',expected,'represented_cameras',present),p_stills);
 UPDATE review_hour_claims SET status=state,lease_until=now() WHERE site_id=p_site_id AND tenant_id=t AND hour_start=p_hour AND token=p_token;
 RETURN result||jsonb_build_object('status',state,'represented_cameras',present,'expected_cameras',expected);
END $$;
REVOKE ALL ON FUNCTION public.wl_review_claim_hour(uuid,timestamptz),public.wl_review_save_hour_v2(uuid,timestamptz,uuid,text,jsonb,bigint[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_review_claim_hour(uuid,timestamptz),public.wl_review_save_hour_v2(uuid,timestamptz,uuid,text,jsonb,bigint[]) TO watchlog_reviewer;
