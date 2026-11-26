-- Approved site-calendar extension. No legacy schedule or saved report is rewritten.
-- Windows use minutes from the business date's local midnight. 16:00–04:00 = 960–1680.
CREATE TABLE public.site_calendar_versions (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 revision bigint NOT NULL,
 effective_from date NOT NULL,
 timezone text NOT NULL,
 weekly jsonb NOT NULL,
 exceptions jsonb NOT NULL DEFAULT '{}'::jsonb,
 approved_by uuid NOT NULL,
 approved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,revision)
);
CREATE INDEX site_calendar_effective_idx ON public.site_calendar_versions(site_id,effective_from DESC,revision DESC);
ALTER TABLE public.site_calendar_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_calendar_versions FROM public,anon,authenticated;

-- Validation is shared by weekly and exceptional schedules. Do not coerce strings or nulls.
CREATE FUNCTION public.wl_calendar_validate_windows(p_windows jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE w jsonb; a int; b int; prev_end int:=0;
BEGIN
 IF jsonb_typeof(p_windows) IS DISTINCT FROM 'array' THEN RETURN false;END IF;
 IF jsonb_array_length(p_windows)>12 THEN RETURN false;END IF;
 FOR w IN SELECT value FROM jsonb_array_elements(p_windows) LOOP
  IF jsonb_typeof(w) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(w) k WHERE k NOT IN ('start','end','label')) THEN RETURN false;END IF;
  IF jsonb_typeof(w->'start') IS DISTINCT FROM 'number' OR jsonb_typeof(w->'end') IS DISTINCT FROM 'number'
   OR (w->>'start') !~ '^[0-9]{1,4}$' OR (w->>'end') !~ '^[0-9]{1,4}$' THEN RETURN false;END IF;
  a:=(w->>'start')::int;b:=(w->>'end')::int;
  IF a>=1440 OR b<=a OR b>a+1440 OR b>2880 OR a<prev_end THEN RETURN false;END IF;
  IF w ? 'label' AND (jsonb_typeof(w->'label') IS DISTINCT FROM 'string' OR length(w->>'label')>60) THEN RETURN false;END IF;
  prev_end:=b;
 END LOOP;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.wl_calendar_validate_windows(jsonb) FROM public,anon,authenticated;

-- Internal read: effective approved version, otherwise legacy weekly schedule.
-- A legacy history cannot claim the schedule was historically verified.
CREATE FUNCTION public.wl_calendar_day_raw(p_tenant uuid,p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE c public.site_calendar_versions; b public.site_business_context; tz text;
 win jsonb:='[]'::jsonb; intervals jsonb:='[]'::jsonb; x jsonb;
 a int; z int; f timestamptz; t timestamptz; state text:='unknown'; source text:='unconfigured';
BEGIN
 SELECT coalesce(nullif(s.timezone,''),'UTC') INTO tz FROM sites s WHERE s.id=p_site AND s.tenant_id=p_tenant;
 IF NOT FOUND THEN RAISE EXCEPTION 'not authorized for this site' USING errcode='42501'; END IF;
 SELECT * INTO c FROM site_calendar_versions WHERE site_id=p_site AND tenant_id=p_tenant AND effective_from<=p_date ORDER BY effective_from DESC,revision DESC LIMIT 1;
 IF FOUND THEN
  tz:=c.timezone;source:='approved_calendar';
  win:=coalesce(c.exceptions->p_date::text,c.weekly->(extract(isodow from p_date)::int::text),'[]'::jsonb);
  state:=CASE WHEN jsonb_array_length(win)=0 THEN 'closed' ELSE 'scheduled' END;
 ELSE
  SELECT * INTO b FROM site_business_context WHERE site_id=p_site AND tenant_id=p_tenant;
  IF b.open_time IS NOT NULL AND b.close_time IS NOT NULL AND b.open_time<>b.close_time AND cardinality(b.working_days)>0 THEN
   source:='legacy_weekly_schedule';
   IF extract(isodow from p_date)::int=any(b.working_days) THEN
    f:=(p_date+b.open_time) AT TIME ZONE tz;
    t:=(p_date+CASE WHEN coalesce(b.overnight,false) OR b.close_time<b.open_time THEN 1 ELSE 0 END+b.close_time) AT TIME ZONE tz;
    IF t>f AND t-f<=interval '26 hours' THEN intervals:=jsonb_build_array(jsonb_build_object('from',f,'to',t,'label','Operating hours'));state:='scheduled'; ELSE state:='invalid'; END IF;
   ELSE state:='closed';END IF;
  END IF;
 END IF;
 IF source='approved_calendar' AND state='scheduled' THEN
  FOR x IN SELECT value FROM jsonb_array_elements(win) LOOP
   a:=(x->>'start')::int;z:=(x->>'end')::int;
   f:=(p_date::timestamp+make_interval(mins=>a)) AT TIME ZONE tz;
   t:=(p_date::timestamp+make_interval(mins=>z)) AT TIME ZONE tz;
   IF t<=f THEN state:='invalid';intervals:='[]'::jsonb;EXIT;END IF;
   intervals:=intervals||jsonb_build_array(jsonb_build_object('from',f,'to',t,'label',coalesce(x->>'label','Operating hours')));
  END LOOP;
 END IF;
 RETURN jsonb_build_object('date',p_date,'timezone',tz,'state',state,'source',source,'revision',c.revision,'windows',intervals);
END $$;
REVOKE ALL ON FUNCTION public.wl_calendar_day_raw(uuid,uuid,date) FROM public,anon,authenticated;

-- No interval can belong to two business dates. If a legacy or new calendar boundary conflicts,
-- withhold measurements for that date rather than double count it.
CREATE FUNCTION public.wl_calendar_day_checked(p_tenant uuid,p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE r jsonb:=wl_calendar_day_raw(p_tenant,p_site,p_date); other jsonb; i int;
BEGIN
 IF r->>'state'<>'scheduled' THEN RETURN r; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(r->'windows') WITH ORDINALITY a(w,n)
 JOIN jsonb_array_elements(r->'windows') WITH ORDINALITY b(w,n) ON a.n<b.n
 WHERE (a.w->>'from')::timestamptz<(b.w->>'to')::timestamptz AND (b.w->>'from')::timestamptz<(a.w->>'to')::timestamptz) THEN
  RETURN r||jsonb_build_object('state','invalid','windows','[]'::jsonb,'reason','Overlapping operating intervals');
 END IF;
 FOR i IN -1..1 LOOP
  IF i=0 THEN CONTINUE;END IF;
  other:=wl_calendar_day_raw(p_tenant,p_site,p_date+i);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(r->'windows') a CROSS JOIN jsonb_array_elements(other->'windows') b
   WHERE (a->>'from')::timestamptz<(b->>'to')::timestamptz AND (b->>'from')::timestamptz<(a->>'to')::timestamptz) THEN
   RETURN r||jsonb_build_object('state','invalid','windows','[]'::jsonb,'reason','Overlapping business dates');
  END IF;
 END LOOP;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.wl_calendar_day_checked(uuid,uuid,date) FROM public,anon,authenticated;

CREATE FUNCTION public.wl_my_business_calendar(p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); c public.site_calendar_versions; b public.site_business_context;
 tz text; local_date date; w jsonb:='{}'::jsonb; i int; can_edit boolean;
BEGIN
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 local_date:=(now() AT TIME ZONE tz)::date;
 SELECT * INTO c FROM site_calendar_versions WHERE site_id=p_site_id AND tenant_id=t ORDER BY revision DESC LIMIT 1;
 SELECT * INTO b FROM site_business_context WHERE site_id=p_site_id AND tenant_id=t;
 SELECT EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id=t AND m.user_id=auth.uid() AND m.role IN ('owner','admin')) INTO can_edit;
 IF c.revision IS NULL THEN
  FOR i IN 1..7 LOOP
   w:=w||jsonb_build_object(i::text,CASE WHEN i=any(b.working_days) AND b.open_time IS NOT NULL AND b.close_time IS NOT NULL AND b.open_time<>b.close_time THEN
    jsonb_build_array(jsonb_build_object('start',floor(extract(epoch from b.open_time)/60)::int,'end',floor(extract(epoch from b.close_time)/60)::int+CASE WHEN b.close_time<b.open_time OR coalesce(b.overnight,false) THEN 1440 ELSE 0 END,'label','Operating hours')) ELSE '[]'::jsonb END);
  END LOOP;
 ELSE w:=c.weekly; END IF;
 RETURN jsonb_build_object('schema','business-calendar-v1','site_id',p_site_id,'timezone',tz,'local_date',local_date,'can_edit',can_edit,'revision',coalesce(c.revision,0),'effective_from',c.effective_from,'weekly',w,'exceptions',coalesce(c.exceptions,'{}'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.wl_my_business_calendar(uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_business_calendar(uuid) TO authenticated;

CREATE FUNCTION public.wl_save_business_calendar(p_site_id uuid,p_expected_revision bigint,p_effective_from date,p_weekly jsonb,p_exceptions jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); rev bigint; tz text; today date; k text; d date; i int;
 cur jsonb; nxt jsonb; x jsonb; y jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM memberships m WHERE m.tenant_id=t AND m.user_id=auth.uid() AND m.role IN ('owner','admin')) THEN RAISE EXCEPTION 'Calendar changes require an account manager' USING errcode='42501';END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 today:=(now() AT TIME ZONE tz)::date;
 IF p_effective_from IS NULL OR p_effective_from<=today OR p_effective_from>today+366 THEN RAISE EXCEPTION 'Choose a future effective date within one year' USING errcode='22023';END IF;
 IF jsonb_typeof(p_weekly) IS DISTINCT FROM 'object' OR jsonb_typeof(p_exceptions) IS DISTINCT FROM 'object' OR octet_length(p_weekly::text)+octet_length(p_exceptions::text)>64000 THEN RAISE EXCEPTION 'Invalid calendar' USING errcode='22023';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_weekly) AS keys(key) WHERE key !~ '^[1-7]$') THEN RAISE EXCEPTION 'Invalid weekday' USING errcode='22023';END IF;
 FOR i IN 1..7 LOOP
  IF NOT wl_calendar_validate_windows(coalesce(p_weekly->i::text,'[]'::jsonb)) THEN RAISE EXCEPTION 'Invalid or overlapping shifts' USING errcode='22023';END IF;
 END LOOP;
 FOR i IN 1..7 LOOP
  cur:=coalesce(p_weekly->i::text,'[]'::jsonb);nxt:=coalesce(p_weekly->(i%7+1)::text,'[]'::jsonb);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(cur) a CROSS JOIN jsonb_array_elements(nxt) b WHERE (a->>'end')::int>1440+(b->>'start')::int) THEN RAISE EXCEPTION 'Overlapping consecutive business days' USING errcode='22023';END IF;
 END LOOP;
 FOR k IN SELECT jsonb_object_keys(p_exceptions) LOOP
  IF k !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Invalid exception date' USING errcode='22023'; END IF;
  d:=k::date;
  IF d<p_effective_from OR d>p_effective_from+366 OR NOT wl_calendar_validate_windows(p_exceptions->k) THEN RAISE EXCEPTION 'Invalid exception windows or date' USING errcode='22023';END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text,44));
 SELECT coalesce(max(revision),0) INTO rev FROM site_calendar_versions WHERE site_id=p_site_id AND tenant_id=t;
 IF p_expected_revision IS DISTINCT FROM rev THEN RAISE EXCEPTION 'Calendar changed elsewhere; reopen it' USING errcode='40001';END IF;
 -- A newer effective version cannot be inserted behind an existing future version.
 IF EXISTS(SELECT 1 FROM site_calendar_versions WHERE site_id=p_site_id AND tenant_id=t AND effective_from>p_effective_from) THEN RAISE EXCEPTION 'Choose a date on or after the latest scheduled version' USING errcode='22023';END IF;
 INSERT INTO site_calendar_versions(site_id,tenant_id,revision,effective_from,timezone,weekly,exceptions,approved_by)
 VALUES(p_site_id,t,rev+1,p_effective_from,tz,p_weekly,p_exceptions,auth.uid());
 -- Check effective boundary and every exception plus adjacent days; rollback the insert on conflict.
 FOR d IN SELECT p_effective_from+g FROM generate_series(-1,7) g UNION SELECT keys.key::date+g FROM jsonb_object_keys(p_exceptions) AS keys(key) CROSS JOIN generate_series(-1,1) g LOOP
  IF wl_calendar_day_checked(t,p_site_id,d)->>'state'='invalid' THEN RAISE EXCEPTION 'Calendar overlaps another business date' USING errcode='22023';END IF;
 END LOOP;
 RETURN wl_my_business_calendar(p_site_id);
END $$;
REVOKE ALL ON FUNCTION public.wl_save_business_calendar(uuid,bigint,date,jsonb,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_save_business_calendar(uuid,bigint,date,jsonb,jsonb) TO authenticated;

-- Read one resolved service day, or the active overnight business date if no date was supplied.
CREATE FUNCTION public.wl_my_business_day_v2(p_site_id uuid,p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); tz text; d date; r jsonb; prev jsonb; f timestamptz; z timestamptz; state text;
BEGIN
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 d:=coalesce(p_date,(now() AT TIME ZONE tz)::date);
 IF p_date IS NULL THEN
  prev:=wl_calendar_day_checked(t,p_site_id,d-1);
  IF prev->>'state'='scheduled' AND EXISTS(SELECT 1 FROM jsonb_array_elements(prev->'windows') x WHERE (x->>'to')::timestamptz>now() AND (x->>'from')::timestamptz<=now()) THEN d:=d-1;END IF;
 END IF;
 r:=wl_calendar_day_checked(t,p_site_id,d);
 SELECT min((x->>'from')::timestamptz),max((x->>'to')::timestamptz) INTO f,z FROM jsonb_array_elements(r->'windows') x;
 state:=r->>'state';
 RETURN r||jsonb_build_object('schema','business-day-v2','site_id',p_site_id,'from',f,'to',z,'complete',state='scheduled' AND z<=now(),'phase',CASE WHEN state<>'scheduled' THEN state WHEN z<=now() THEN 'completed' WHEN f>now() THEN 'upcoming' ELSE 'partial' END);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_business_day_v2(uuid,date) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_business_day_v2(uuid,date) TO authenticated;

-- Select current and preceding *scheduled completed* dates; missing evidence is never imputed.
CREATE FUNCTION public.wl_my_business_dates_v2(p_site_id uuid,p_days int DEFAULT 7,p_end_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); tz text; d date; r jsonb;
 selected jsonb:='[]'::jsonb; prior jsonb:='[]'::jsonb; n int:=0; i int; today date; calendar_known boolean:=false;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30) THEN RAISE EXCEPTION 'Choose 1, 7 or 30 days' USING errcode='22023'; END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 today:=(now() AT TIME ZONE tz)::date;
 d:=least(coalesce(p_end_date,today),today);
 IF NOT EXISTS(SELECT 1 FROM site_calendar_versions WHERE site_id=p_site_id AND tenant_id=t AND effective_from<=d)
 AND NOT EXISTS(SELECT 1 FROM site_business_context WHERE site_id=p_site_id AND tenant_id=t AND open_time IS NOT NULL AND close_time IS NOT NULL AND open_time<>close_time AND cardinality(working_days)>0) THEN
 RETURN jsonb_build_object('schema','business-dates-v2','site_id',p_site_id,'schedule_configured',false,'days',selected,'previous_days',prior);
 END IF;
 FOR i IN 0..730 LOOP
  r:=wl_my_business_day_v2(p_site_id,d-i);
  IF r->>'state' IN('scheduled','closed') THEN calendar_known:=true;END IF;
  IF r->>'state'='scheduled' AND r->>'complete'='true' THEN
   IF n<p_days THEN selected:=jsonb_build_array(r)||selected;ELSE prior:=jsonb_build_array(r)||prior;END IF;
   n:=n+1;IF n=2*p_days THEN EXIT;END IF;
  END IF;
 END LOOP;
 RETURN jsonb_build_object('schema','business-dates-v2','site_id',p_site_id,'schedule_configured',calendar_known,'days',selected,'previous_days',prior);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_business_dates_v2(uuid,int,date) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_business_dates_v2(uuid,int,date) TO authenticated;

-- Reuse the existing qualified occupancy contract with calendar windows.
-- Additive read contract. Keep old consumers intact until they can be migrated.
-- Hour keys are absolute UTC hours; local labels preserve overnight ordering and DST ambiguity.
-- No distinct-person/identity counts are combined with simultaneous occupancy.
CREATE OR REPLACE FUNCTION public.wl_my_room_occupancy_v2(p_site_id uuid,p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 v_tenant uuid:=public.wl_assert_my_site(p_site_id);
 v_site public.sites; v_ctx public.site_business_context; v_tz text;
 v_date date; v_local timestamp; v_from timestamptz; v_to timestamptz;
 v_schedule boolean; v_overnight boolean; v_win jsonb; v_result jsonb;
BEGIN
 SELECT * INTO v_site FROM public.sites WHERE id=p_site_id AND tenant_id=v_tenant;
 IF v_site.id IS NULL THEN RAISE EXCEPTION 'not authorized for this site' USING errcode='42501';END IF;
 SELECT * INTO v_ctx FROM public.site_business_context WHERE site_id=p_site_id AND tenant_id=v_tenant;
 v_tz:=coalesce(nullif(v_site.timezone,''),'UTC');
 v_win:=public.wl_my_business_day_v2(p_site_id,p_date);
 v_date:=(v_win->>'date')::date;
 v_tz:=v_win->>'timezone';
 v_schedule:=v_win->>'state'<>'unknown';
 v_overnight:=false;
 IF v_win->>'state'='scheduled' THEN
  v_from:=(v_win->>'from')::timestamptz;v_to:=(v_win->>'to')::timestamptz;
  v_overnight:=(v_to AT TIME ZONE v_tz)::date>v_date;
 ELSIF v_win->>'state'='unknown' THEN
  v_from:=v_date::timestamp AT TIME ZONE v_tz;
  v_to:=(v_date+1)::timestamp AT TIME ZONE v_tz;
  v_win:=v_win||jsonb_build_object('windows',jsonb_build_array(jsonb_build_object('from',v_from,'to',v_to,'label','Calendar day')));
 END IF;
 WITH intervals AS (
  SELECT (w->>'from')::timestamptz AS f,(w->>'to')::timestamptz AS t,w->>'label' AS shift_label
  FROM jsonb_array_elements(v_win->'windows') w
 ), slots AS (
  SELECT h AS hour_start,to_char(h AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS slot_key,
         to_char(h AT TIME ZONE v_tz,'FMHH12:MI AM') AS local_label,
         (h AT TIME ZONE v_tz)::date AS local_date,i.shift_label
  FROM intervals i CROSS JOIN LATERAL generate_series(date_trunc('hour',i.f,'UTC'),least(i.t,now())-interval '1 hour',interval '1 hour') h
  WHERE h>=i.f AND h+interval '1 hour'<=least(i.t,now())
 ), reviews AS (
  SELECT r.review,s.slot_key,s.hour_start FROM public.chatgpt_hourly_reviews r
  JOIN slots s ON s.hour_start=r.hour_start
  WHERE r.tenant_id=v_tenant AND r.site_id=p_site_id
 ), cams AS (
  SELECT c.id,c.channel,c.name,c.purpose,public.wl_camera_label(c.id) AS label
  FROM public.cameras c WHERE c.tenant_id=v_tenant AND c.site_id=p_site_id AND c.is_configured
    AND coalesce(c.is_canonical,true) AND c.channel !~ '^legacy-'
 ), area_values AS (
  SELECT matched.id cam,r.slot_key,
    max(case when jsonb_typeof(o->'people_max')='number' then (o->>'people_max')::numeric end) mx,
    case when count(*)=1 then max(case when jsonb_typeof(o->'people_avg')='number' then (o->>'people_avg')::numeric end) else null end av
  FROM reviews r
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.review->'occupancy')='array' THEN r.review->'occupancy' ELSE '[]'::jsonb END) o
  JOIN LATERAL (
   SELECT min(c.id::text)::uuid id FROM cams c
   WHERE (nullif(o->>'camera_id','') IS NOT NULL AND c.id::text=o->>'camera_id')
      OR (nullif(o->>'camera_id','') IS NULL AND (
           c.channel=substring(o->>'camera' FROM '\(ch\s*(\d+)\)\s*$')
           OR (o->>'camera' !~ '\(ch\s*\d+\)\s*$' AND lower(btrim(c.name))=lower(btrim(o->>'camera')))))
   HAVING count(*)=1
  ) matched ON true
  WHERE CASE WHEN jsonb_typeof(o->'people_max')='number' THEN (o->>'people_max')::numeric>=0 AND trunc((o->>'people_max')::numeric)=(o->>'people_max')::numeric ELSE false END
  GROUP BY matched.id,r.slot_key
 ), room_rows AS (
  SELECT c.id,c.label,c.purpose,jsonb_object_agg(a.slot_key,jsonb_build_object('max',a.mx,'avg',CASE WHEN a.av>=0 AND a.av<=a.mx THEN a.av ELSE NULL END)) hours
  FROM cams c JOIN area_values a ON a.cam=c.id GROUP BY c.id,c.label,c.purpose
 ), metric_hours AS (
  SELECT cfg.key,cfg.label,r.slot_key,
   CASE WHEN count(*)=1 THEN max(CASE WHEN jsonb_typeof(m->'value')='number' THEN (m->>'value')::numeric END) END val
  FROM reviews r
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.review->'metrics')='array' THEN r.review->'metrics' ELSE '[]'::jsonb END) m
  JOIN public.site_review_metrics cfg ON cfg.tenant_id=v_tenant AND cfg.site_id=p_site_id AND cfg.active AND cfg.key=m->>'key'
  GROUP BY cfg.key,cfg.label,r.slot_key
 ), metric_valid AS (
  SELECT key,label,slot_key,CASE WHEN key IN ('people_entered','people_left') AND (val<0 OR val<>trunc(val)) THEN NULL ELSE val END val
  FROM metric_hours
 ), metric_rows AS (
  SELECT key,label,CASE WHEN key IN ('people_entered','people_left') THEN sum(val) END total,
   count(val) confirmed_hours,jsonb_object_agg(slot_key,val) hours
  FROM metric_valid GROUP BY key,label
 )
 SELECT jsonb_build_object(
  'schema','room-occupancy-v2','site_id',p_site_id,'date',v_date,'timezone',v_tz,
  'window',jsonb_build_object('from',v_from,'to',v_to,'schedule_configured',v_schedule,'overnight',v_overnight,'complete',coalesce((v_win->>'complete')::boolean,false),'state',v_win->>'state','source',v_win->>'source','intervals',v_win->'windows','revision',v_win->'revision'),
  'hour_slots',coalesce((SELECT jsonb_agg(jsonb_build_object('key',slot_key,'label',local_label,'date',local_date,'shift',shift_label) ORDER BY hour_start) FROM slots),'[]'::jsonb),
  'rooms',coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',id,'room',label,'purpose',purpose,'hours',hours) ORDER BY label,id) FROM room_rows),'[]'::jsonb),
  'metrics',coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'label',label,'total',total,'confirmed_hours',confirmed_hours,'hours',hours) ORDER BY key) FROM metric_rows),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.wl_my_room_occupancy_v2(uuid,date) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_room_occupancy_v2(uuid,date) TO authenticated;

-- Bounded period of configured completed business days. Daily peaks remain view-specific.
CREATE OR REPLACE FUNCTION public.wl_my_room_occupancy_period_v2(p_site_id uuid,p_days integer DEFAULT 7,p_end_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 v_tenant uuid:=public.wl_assert_my_site(p_site_id);
 v_selection jsonb; v_date date; v_window jsonb;
 v_day jsonb; v_rows jsonb:='[]'::jsonb; v_peaks jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (7,30) THEN RAISE EXCEPTION 'choose 7 or 30 days' USING errcode='22023';END IF;
 v_selection:=public.wl_my_business_dates_v2(p_site_id,p_days,p_end_date);
 FOR v_window IN SELECT value FROM jsonb_array_elements(v_selection->'days') LOOP
   v_date:=(v_window->>'date')::date;
   v_day:=public.wl_my_room_occupancy_v2(p_site_id,v_date);
   SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',r->'camera_id','room',r->'room','purpose',r->'purpose','peak',p.peak,'confirmed_hours',p.n) ORDER BY r->>'camera_id'),'[]'::jsonb) INTO v_peaks
   FROM jsonb_array_elements(v_day->'rooms') r
   CROSS JOIN LATERAL (SELECT max((h.value->>'max')::numeric) peak,count(*) n FROM jsonb_each(r->'hours') h WHERE jsonb_typeof(h.value->'max')='number') p;
   v_rows:=v_rows||jsonb_build_array(jsonb_build_object('date',v_date,'hours_expected',jsonb_array_length(v_day->'hour_slots'),'views',v_peaks));
 END LOOP;
 RETURN jsonb_build_object('schema','room-occupancy-period-v2','site_id',p_site_id,'schedule_configured',(v_selection->>'schedule_configured')::boolean,'end_date',v_rows->-1->>'date','days',v_rows,'calendar_versioned',true);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_room_occupancy_period_v2(uuid,integer,date) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_room_occupancy_period_v2(uuid,integer,date) TO authenticated;
