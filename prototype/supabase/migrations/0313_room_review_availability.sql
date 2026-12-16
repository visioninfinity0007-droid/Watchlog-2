-- Explain availability without treating connectivity as completed interpretation.
-- Preserve explicitly released historical room projections unchanged.
CREATE OR REPLACE FUNCTION public.wl_my_room_occupancy_v2(p_site_id uuid,p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); d date; result jsonb; expected int; saved int; qualified int; mapped int; generic int; metrics jsonb;
BEGIN
 d:=coalesce(p_date,(wl_my_business_day_v2(p_site_id,NULL)->>'date')::date);
 SELECT room_projection INTO result FROM wl36_customer_releases WHERE tenant_id=t AND site_id=p_site_id AND business_date=d;
 IF FOUND THEN RETURN result;END IF;
 result:=wl36_legacy_room_occupancy_v2(p_site_id,p_date);
 IF result->>'site_id' IS DISTINCT FROM p_site_id::text OR result->>'date' IS DISTINCT FROM d::text THEN
  RAISE EXCEPTION 'Room projection scope mismatch' USING errcode='42501';END IF;
 SELECT count(*) INTO expected FROM jsonb_array_elements(result->'hour_slots');
 SELECT count(*) INTO saved FROM chatgpt_hourly_reviews r WHERE r.tenant_id=t AND r.site_id=p_site_id
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(result->'hour_slots') s WHERE r.hour_start=(s->>'key')::timestamptz);
 SELECT count(DISTINCT h.key) INTO qualified FROM jsonb_array_elements(result->'rooms') r
 CROSS JOIN LATERAL jsonb_each(r->'hours') h WHERE jsonb_typeof(h.value->'max')='number'
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(result->'hour_slots') s WHERE s->>'key'=h.key);
 SELECT count(*),count(*) FILTER(WHERE purpose IS NULL OR purpose IN ('custom','general')) INTO mapped,generic
 FROM cameras WHERE tenant_id=t AND site_id=p_site_id AND is_configured AND coalesce(is_canonical,true)
 AND channel !~ '^legacy-' AND NOT coalesce(image_review_excluded,false);
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',key,'label',label) ORDER BY key),'[]'::jsonb) INTO metrics
 FROM site_review_metrics WHERE tenant_id=t AND site_id=p_site_id AND active;
 RETURN result||jsonb_build_object('availability',jsonb_build_object('schema','room-review-availability-v1',
 'expected_hours',expected,'saved_hours',saved,'qualified_room_hours',qualified,'eligible_cameras',mapped,
 'generic_role_cameras',generic,'configured_metrics',metrics));
END $$;
