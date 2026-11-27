-- Calendar-aware monitoring: aggregate only like measurement units, never a scheduled break.
-- Additive contract; preserve legacy coverage reads and stored reports.
CREATE FUNCTION public.wl_my_business_day_monitoring_v2(p_site_id uuid,p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); cal jsonb; w jsonb; c jsonb;
 a timestamptz; b timestamptz; den numeric; seen numeric; unv numeric;
 basis text; kind text; total numeric:=0; watched numeric:=0; missing numeric:=0;
 known boolean:=true; complete boolean; windows jsonb:='[]'::jsonb; gaps jsonb:='[]'::jsonb;
BEGIN
 cal:=wl_my_business_day_v2(p_site_id,p_date);
 complete:=coalesce((cal->>'complete')::boolean,false);
 IF cal->>'state' IS DISTINCT FROM 'scheduled' THEN known:=false;END IF;
 FOR w IN SELECT value FROM jsonb_array_elements(coalesce(cal->'windows','[]'::jsonb)) LOOP
  a:=(w->>'from')::timestamptz;b:=least((w->>'to')::timestamptz,now());
  IF b<=a THEN CONTINUE;END IF;
  c:=wl_site_coverage_report_classes(p_site_id,a,b);
  IF c->>'coverage_basis'='camera_time' THEN
   kind:='camera_time'; den:=(c->>'camera_time_seconds')::numeric;
   seen:=(c->>'live_camera_seconds')::numeric+(c->>'recovered_camera_seconds')::numeric;
   unv:=(c->>'unverified_camera_seconds')::numeric;
  ELSE
   kind:='wall_time'; den:=extract(epoch FROM b-a);
   seen:=(c#>>'{classes,live_seconds}')::numeric+(c#>>'{classes,recovered_seconds}')::numeric;
   unv:=(c#>>'{classes,unverified_seconds}')::numeric;
  END IF;
  IF c IS NULL OR c->>'known'='false' OR den IS NULL OR den<=0 OR seen IS NULL OR unv IS NULL OR seen<0 OR unv<0 OR abs(seen+unv-den)>0.3 OR (basis IS NOT NULL AND basis<>kind) THEN
   known:=false;
   windows:=windows||jsonb_build_array(jsonb_build_object('from',a,'to',b,'known',false));
  ELSE
   basis:=kind;total:=total+den;watched:=watched+seen;missing:=missing+unv;
   windows:=windows||jsonb_build_array(jsonb_build_object('from',a,'to',b,'known',true,'coverage_basis',kind,'coverage_ratio',least(1,seen/den)));
   gaps:=gaps||coalesce(c->'gaps','[]'::jsonb);
  END IF;
 END LOOP;
 known:=known AND total>0;
 RETURN jsonb_build_object('schema','business-day-monitoring-v2','site_id',p_site_id,'business_date',cal->>'date','window',cal,'observed_windows',windows,
  'fully_monitored',CASE WHEN known AND complete THEN missing=0 ELSE NULL END,
  'coverage',jsonb_build_object('known',known,'coverage_basis',CASE WHEN known THEN basis ELSE NULL END,'coverage_ratio',CASE WHEN known THEN round(least(1,watched/total),4) ELSE NULL END,'gaps',gaps));
END $$;
REVOKE ALL ON FUNCTION public.wl_my_business_day_monitoring_v2(uuid,date) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_my_business_day_monitoring_v2(uuid,date) TO authenticated,service_role;
