-- Extend the existing disposable calendar/transport fixture.
ALTER TABLE sites ADD COLUMN created_at timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z';
ALTER TABLE report_snapshots ADD COLUMN payload jsonb NOT NULL DEFAULT '{}'::jsonb;
\ir ../supabase/migrations/0246_completed_business_dates.sql
SET fixture.tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE s uuid:='11111111-1111-4111-8111-111111111111';
BEGIN
 IF wl_my_last_completed_business_date(s,'2026-11-25 01:00:00+05')<>'2026-11-23' THEN RAISE EXCEPTION 'overnight incorrectly completed';END IF;
 IF wl_my_last_completed_business_date(s,'2026-11-25 06:00:00+05')<>'2026-11-24' THEN RAISE EXCEPTION 'overnight complete date';END IF;
 IF wl_my_last_completed_business_date(s,'2026-11-26 09:30:00+05')<>'2026-11-24' THEN RAISE EXCEPTION 'holiday or partial exception selected';END IF;
 IF wl_my_last_completed_business_date(s,'2026-11-26 10:30:00+05')<>'2026-11-26' THEN RAISE EXCEPTION 'completed exceptional opening';END IF;
 BEGIN PERFORM wl_my_last_completed_business_date('22222222-2222-4222-8222-222222222222',now());RAISE EXCEPTION 'foreign site resolver allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM wl_report_days_to_build_v2(s,4,now());RAISE EXCEPTION 'tenant can run scheduler';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 RAISE NOTICE 'PASS overnight completion, holiday, exceptional day and resolver permissions';
END $$;
RESET ROLE;
INSERT INTO report_snapshots(id,tenant_id,site_id,report_date,payload)
VALUES('eeeeeeee-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-23','{}'),
('eeeeeeee-2222-4222-8222-222222222222','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-22','{"meta":{"partial_day":true}}'),
('eeeeeeee-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-21','{}');
SET ROLE service_role;
DO $$
DECLARE s uuid:='11111111-1111-4111-8111-111111111111';ds date[];
BEGIN
 SELECT array_agg(d) INTO ds FROM wl_report_days_to_build_v2(s,4,'2026-11-26 10:30:00+05') d;
 IF ds IS DISTINCT FROM ARRAY['2026-11-22','2026-11-24']::date[] THEN RAISE EXCEPTION 'scheduler day set: %',ds;END IF;
 SELECT array_agg(d) INTO ds FROM wl_report_days_to_build_v2(s,1,'2026-11-25 01:00:00+05') d;
 IF ds IS DISTINCT FROM ARRAY['2026-11-23']::date[] THEN RAISE EXCEPTION 'scheduler chose incomplete overnight: %',ds;END IF;
 RAISE NOTICE 'PASS scheduler excludes holidays and in-progress days; includes missing/partial completed dates';
END $$;
RESET ROLE;
DO $$BEGIN
 IF has_function_privilege('anon','wl_my_last_completed_business_date(uuid,timestamptz)','EXECUTE') OR has_function_privilege('authenticated','wl_completed_dates_at(uuid,uuid,timestamptz,int)','EXECUTE') THEN RAISE EXCEPTION 'resolver privileges';END IF;
 RAISE NOTICE 'PASS private resolver and anonymous denial';
END $$;
