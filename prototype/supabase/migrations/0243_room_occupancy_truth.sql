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
 v_local:=now() AT TIME ZONE v_tz;
 v_schedule:=v_ctx.open_time IS NOT NULL AND v_ctx.close_time IS NOT NULL AND v_ctx.open_time<>v_ctx.close_time AND coalesce(cardinality(v_ctx.working_days),0)>0;
 v_overnight:=v_schedule AND (coalesce(v_ctx.overnight,false) OR v_ctx.close_time<v_ctx.open_time);
 v_date:=coalesce(p_date,v_local::date);
 IF p_date IS NULL AND v_overnight AND v_local::time<v_ctx.close_time THEN v_date:=v_date-1; END IF;
 IF v_schedule THEN
  v_win:=public.wl_my_business_day_window(p_site_id,v_date);
  v_from:=(v_win->>'from')::timestamptz;v_to:=(v_win->>'to')::timestamptz;
 ELSE
  -- An unset schedule is explicitly a calendar-day selection, not a completed business day.
  v_from:=v_date::timestamp AT TIME ZONE v_tz;
  v_to:=(v_date+1)::timestamp AT TIME ZONE v_tz;
 END IF;
 IF v_to<=v_from OR v_to-v_from>interval '26 hours' THEN RAISE EXCEPTION 'invalid business window' USING errcode='22023';END IF;
 WITH slots AS (
  SELECT h AS hour_start,to_char(h AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS slot_key,
         to_char(h AT TIME ZONE v_tz,'FMHH12:MI AM') AS local_label,
         (h AT TIME ZONE v_tz)::date AS local_date
  FROM generate_series(date_trunc('hour',v_from,'UTC'),least(v_to,now())-interval '1 hour',interval '1 hour') h
  WHERE h>=v_from AND h+interval '1 hour'<=least(v_to,now())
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
  'window',jsonb_build_object('from',v_from,'to',v_to,'schedule_configured',v_schedule,'overnight',v_overnight,'complete',now()>=v_to),
  'hour_slots',coalesce((SELECT jsonb_agg(jsonb_build_object('key',slot_key,'label',local_label,'date',local_date) ORDER BY hour_start) FROM slots),'[]'::jsonb),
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
 v_ctx public.site_business_context; v_last date; v_end date; v_date date;
 v_day jsonb; v_rows jsonb:='[]'::jsonb; v_peaks jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (7,30) THEN RAISE EXCEPTION 'choose 7 or 30 days' USING errcode='22023';END IF;
 SELECT * INTO v_ctx FROM public.site_business_context WHERE site_id=p_site_id AND tenant_id=v_tenant;
 IF v_ctx.open_time IS NULL OR v_ctx.close_time IS NULL OR v_ctx.open_time=v_ctx.close_time OR coalesce(cardinality(v_ctx.working_days),0)=0 THEN
   RETURN jsonb_build_object('schema','room-occupancy-period-v2','site_id',p_site_id,'schedule_configured',false,'days','[]'::jsonb);
 END IF;
 v_last:=public.wl_my_last_completed_business_date(p_site_id,now());
 IF v_last IS NULL THEN
   RETURN jsonb_build_object('schema','room-occupancy-period-v2','site_id',p_site_id,'schedule_configured',true,'days','[]'::jsonb);
 END IF;
 v_end:=least(coalesce(p_end_date,v_last),v_last);
 FOR v_date IN
   SELECT d FROM (SELECT (v_end-i)::date AS d FROM generate_series(0,240) i WHERE extract(isodow from (v_end-i))::integer=any(v_ctx.working_days) ORDER BY d DESC LIMIT p_days) selected ORDER BY d
 LOOP
   v_day:=public.wl_my_room_occupancy_v2(p_site_id,v_date);
   SELECT coalesce(jsonb_agg(jsonb_build_object('camera_id',r->'camera_id','room',r->'room','purpose',r->'purpose','peak',p.peak,'confirmed_hours',p.n) ORDER BY r->>'camera_id'),'[]'::jsonb) INTO v_peaks
   FROM jsonb_array_elements(v_day->'rooms') r
   CROSS JOIN LATERAL (SELECT max((h.value->>'max')::numeric) peak,count(*) n FROM jsonb_each(r->'hours') h WHERE jsonb_typeof(h.value->'max')='number') p;
   v_rows:=v_rows||jsonb_build_array(jsonb_build_object('date',v_date,'hours_expected',jsonb_array_length(v_day->'hour_slots'),'views',v_peaks));
 END LOOP;
 RETURN jsonb_build_object('schema','room-occupancy-period-v2','site_id',p_site_id,'schedule_configured',true,'end_date',v_end,'days',v_rows);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_room_occupancy_period_v2(uuid,integer,date) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_my_room_occupancy_period_v2(uuid,integer,date) TO authenticated;
