-- Test only against the disposable cluster. Mock the governed coverage primitive, not authorization or calendar logic.
CREATE FUNCTION public.wl_site_coverage_report_classes(p_site_id uuid,p_from timestamptz,p_to timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE mode text:=current_setting('fixture.coverage_mode',true); den numeric:=extract(epoch FROM p_to-p_from); unv numeric;
BEGIN
 PERFORM wl_assert_my_site(p_site_id);
 IF mode='unknown' THEN RETURN '{"known":false,"coverage_ratio":null}'::jsonb;END IF;
 IF mode='mixed' AND extract(hour FROM p_from AT TIME ZONE 'Asia/Karachi')>=13 OR mode='camera' THEN
  RETURN jsonb_build_object('known',true,'coverage_basis','camera_time','camera_time_seconds',den*2,'live_camera_seconds',den,'recovered_camera_seconds',0,'unverified_camera_seconds',den,'gaps','[]'::jsonb);
 END IF;
 unv:=CASE WHEN mode='partial' AND extract(hour FROM p_from AT TIME ZONE 'Asia/Karachi')>=13 THEN den/2 ELSE 0 END;
 RETURN jsonb_build_object('wall_seconds',den,'classes',jsonb_build_object('live_seconds',den-unv,'recovered_seconds',0,'unverified_seconds',unv),'gaps','[]'::jsonb);
END $$;
\ir ../supabase/migrations/0247_calendar_monitoring_truth.sql
SET fixture.tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$DECLARE s uuid:='11111111-1111-4111-8111-111111111111'; r jsonb;
BEGIN
 PERFORM set_config('fixture.coverage_mode','partial',false);
 r:=wl_my_business_day_monitoring_v2(s,'2026-11-23');
 IF r#>>'{coverage,coverage_ratio}'<>'0.7500' OR r->>'fully_monitored'<>'false' OR jsonb_array_length(r->'observed_windows')<>2 THEN RAISE EXCEPTION 'Split coverage incorrectly includes break: %',r;END IF;
 PERFORM set_config('fixture.coverage_mode','camera',false);
 r:=wl_my_business_day_monitoring_v2(s,'2026-11-23');
 IF r#>>'{coverage,coverage_ratio}'<>'0.5000' OR r#>>'{coverage,coverage_basis}'<>'camera_time' THEN RAISE EXCEPTION 'Camera-time basis lost: %',r;END IF;
 PERFORM set_config('fixture.coverage_mode','mixed',false);
 r:=wl_my_business_day_monitoring_v2(s,'2026-11-23');
 IF r#>>'{coverage,known}'<>'false' OR r#>>'{coverage,coverage_ratio}' IS NOT NULL OR r->>'fully_monitored' IS NOT NULL THEN RAISE EXCEPTION 'Mixed units combined: %',r;END IF;
 PERFORM set_config('fixture.coverage_mode','unknown',false);
 r:=wl_my_business_day_monitoring_v2(s,'2026-11-23');
 IF r#>>'{coverage,known}'<>'false' OR r#>>'{coverage,coverage_ratio}' IS NOT NULL OR r->>'fully_monitored' IS NOT NULL THEN RAISE EXCEPTION 'Unknown became zero: %',r;END IF;
 PERFORM set_config('fixture.coverage_mode','full',false);
 r:=wl_my_business_day_monitoring_v2(s,'2026-11-24');
 IF r->>'fully_monitored'<>'true' OR r#>>'{coverage,coverage_ratio}'<>'1.0000' THEN RAISE EXCEPTION 'Overnight coverage: %',r;END IF;
 r:=wl_my_business_day_monitoring_v2(s,'2026-11-25');
 IF r#>>'{coverage,known}'<>'false' OR r->>'fully_monitored' IS NOT NULL THEN RAISE EXCEPTION 'Closed holiday falsely monitored: %',r;END IF;
 BEGIN PERFORM wl_my_business_day_monitoring_v2('22222222-2222-4222-8222-222222222222',NULL);RAISE EXCEPTION 'Cross-tenant monitoring read';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 RAISE NOTICE 'PASS split-window coverage, camera-time units, mixed and unknown, overnight, holiday, and scope';
END $$;
RESET ROLE;
DO $$BEGIN IF has_function_privilege('anon','wl_my_business_day_monitoring_v2(uuid,date)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous monitoring read';END IF;END $$;
