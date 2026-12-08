-- Current business-day interval projection; not a frozen daily report or hourly review.
-- Legacy saved interval observations have no entitlement/configuration lineage:
-- managed sites must use their explicitly released WL36 projections instead.
CREATE FUNCTION public.wl_my_saved_interval_views(p_site uuid,p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site); cal jsonb; d date; expected int; saved int; complete int; views jsonb;
BEGIN
 cal:=wl_my_business_day_v2(p_site,p_date); d:=(cal->>'date')::date;
 IF EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=p_site)
 OR EXISTS(SELECT 1 FROM wl36_customer_releases WHERE tenant_id=t AND site_id=p_site AND business_date=d) THEN
  RETURN jsonb_build_object('schema','saved-interval-views-v1','site_id',p_site,'date',d,'status','governed_source_required','views','[]'::jsonb);
 END IF;
 IF cal->>'state' IS DISTINCT FROM 'scheduled' THEN
  RETURN jsonb_build_object('schema','saved-interval-views-v1','site_id',p_site,'date',d,'status','calendar_unconfirmed','views','[]'::jsonb);
 END IF;
 WITH slots AS (
 SELECT DISTINCT q AS start_at FROM jsonb_array_elements(cal->'windows') w
 CROSS JOIN LATERAL generate_series(date_bin(interval '15 minutes',(w->>'from')::timestamptz,'2000-01-01 UTC'::timestamptz),
 least((w->>'to')::timestamptz,now())-interval '15 minutes',interval '15 minutes') q
 WHERE q>=(w->>'from')::timestamptz
 ), records AS (
 SELECT r.* FROM slots s JOIN review_intervals r ON r.site_id=p_site AND r.tenant_id=t AND r.interval_start=s.start_at
 WHERE r.business_date=d AND r.reviewed_at IS NOT NULL AND r.status IN ('complete','partial','unavailable')
 ), samples AS (
 SELECT c.id,c.name,c.purpose,r.interval_start,(o->>'people_max')::numeric peak,(o->>'people_avg')::numeric av,(o->>'sample_count')::int n
 FROM records r CROSS JOIN LATERAL jsonb_array_elements(r.observations) o
 JOIN cameras c ON c.id=(o->>'camera_id')::uuid AND c.site_id=p_site AND c.tenant_id=t
 WHERE r.status IN ('complete','partial') AND c.is_configured AND coalesce(c.is_canonical,true)
 AND c.channel !~ '^legacy-' AND NOT coalesce(c.image_review_excluded,false)
 AND (o->>'sample_count')::int>0
 ), grouped AS (
 SELECT id,name,purpose,max(peak) peak,round(sum(av*n)/sum(n),2) sample_average,sum(n) sample_count,count(*) represented_intervals
 FROM samples GROUP BY id,name,purpose
 )
 SELECT (SELECT count(*) FROM slots),(SELECT count(*) FROM records),(SELECT count(*) FROM records WHERE status='complete'),
 coalesce((SELECT jsonb_agg(jsonb_build_object('camera_id',id,'label',name,'purpose',purpose,'peak',peak,'sample_average',sample_average,
 'sample_count',sample_count,'represented_intervals',represented_intervals) ORDER BY name,id) FROM grouped),'[]'::jsonb)
 INTO expected,saved,complete,views;
 RETURN jsonb_build_object('schema','saved-interval-views-v1','site_id',p_site,'date',d,'status','available','expected_intervals',expected,
 'saved_intervals',saved,'complete_intervals',complete,'views',views);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_saved_interval_views(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_my_saved_interval_views(uuid,date) TO authenticated;
