-- Disposable fixture: real calendar and occupancy reads; stub older report inputs only.
ALTER TABLE sites ADD COLUMN site_type text DEFAULT 'office';
ALTER TABLE site_business_context ADD COLUMN site_type text DEFAULT 'office';
ALTER TABLE report_snapshots ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE report_snapshots ADD COLUMN payload_schema text, ADD COLUMN versions jsonb, ADD COLUMN coverage_ratio numeric, ADD COLUMN generated_at timestamptz DEFAULT now(), ADD COLUMN revision int DEFAULT 1, ADD COLUMN pdf_sha256 text, ADD COLUMN pdf_bytes int;
ALTER TABLE report_snapshots ADD UNIQUE(site_id,report_date);
CREATE TABLE inference_config(site_id uuid,version text);
CREATE FUNCTION wl_daily_intelligence(p_site_id uuid,p_date date,p_full boolean) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('schema','fixture-daily','meta',jsonb_build_object('date',p_date),'coverage',jsonb_build_object('coverage_ratio',0.5))$$;
CREATE FUNCTION wl_site_alert_counts(p_site_id uuid,p_date date) RETURNS jsonb LANGUAGE sql AS $$SELECT '{}'::jsonb$$;
CREATE FUNCTION wl_restaurant_day(p_site_id uuid,p_date date) RETURNS jsonb LANGUAGE sql AS $$SELECT '{}'::jsonb$$;
CREATE FUNCTION wl_restaurant_business_day_v2(p_site_id uuid,p_date date) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('schema','restaurant-business-day-v2','calendar_contract','business-day-v2','site_id',p_site_id,'service_date',p_date,'reconciliation',jsonb_build_object('ready',true),'metrics',jsonb_build_object('session_sample_size',6,'estimated_table_sessions',6,'cover_sample_sessions',5,'estimated_covers',15,'average_party_size',3,'party_size_sample_sessions',5,'median_time_to_first_service_minutes',0,'first_service_sample_sessions',3,'median_time_to_first_served_items_minutes',2,'served_items_time_sample_sessions',0))$$;
\ir ../supabase/migrations/0250_frozen_business_measurements.sql
SET fixture.tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE service_role;
DO $$DECLARE s uuid:='11111111-1111-4111-8111-111111111111';a jsonb; b jsonb; x jsonb;
BEGIN
 -- Completed-date fixture deliberately seeded historical rows on 21-23; do not recompute them.
 a:=wl_generate_daily_report(s,'2026-11-23');
 IF a->>'frozen'<>'true' OR a->'payload' ? 'business_measurements' THEN RAISE EXCEPTION 'Historical report modified: %',a; END IF;
 a:=wl_generate_daily_report(s,'2026-11-24');
 IF a->>'frozen'<>'false' OR a#>>'{payload,business_measurements,date}'<>'2026-11-24' THEN RAISE EXCEPTION 'New report lacks governed measurements: %',a;END IF;
 SELECT j.value INTO x FROM jsonb_array_elements(a#>'{payload,business_measurements,measurements}') j WHERE j.value->>'key'='view_peak:aaaaaaaa-1111-4111-8111-111111111111';
 IF x->>'value'<>'4' OR x->>'denominator'<>'2' THEN RAISE EXCEPTION 'Incorrect approved overnight view peak: %',x;END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(a#>'{payload,business_measurements,measurements}') j WHERE j.value->>'key'='queue_length') THEN RAISE EXCEPTION 'Gauge promoted to sum';END IF;
 b:=wl_generate_daily_report(s,'2026-11-24');
 IF b->>'frozen'<>'true' OR a->'payload' IS DISTINCT FROM b->'payload' OR a->'revision' IS DISTINCT FROM b->'revision' THEN RAISE EXCEPTION 'Report did not freeze';END IF;
 BEGIN PERFORM wl_generate_daily_report('22222222-2222-4222-8222-222222222222','2026-11-24');RAISE EXCEPTION 'Foreign site accepted';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
RESET ROLE;
UPDATE site_business_context SET site_type='restaurant' WHERE site_id='11111111-1111-4111-8111-111111111111';
SET ROLE service_role;
DO $$DECLARE r jsonb;
BEGIN
 r:=wl_report_business_measurements('11111111-1111-4111-8111-111111111111','2026-11-24');
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(r->'measurements') j WHERE j.value->>'key'='estimated_covers' AND j.value->>'value'='15' AND j.value->>'denominator'='5') THEN RAISE EXCEPTION 'Covers qualification failed: %',r;END IF;
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(r->'measurements') j WHERE j.value->>'key'='median_time_to_first_service_minutes' AND j.value->>'value'='0') THEN RAISE EXCEPTION 'Zero time lost';END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(r->'measurements') j WHERE j.value->>'key'='median_time_to_first_served_items_minutes') THEN RAISE EXCEPTION 'Missing sample promoted';END IF;
 RAISE NOTICE 'PASS frozen report, immutable legacy, scope, per-view peak, qualified restaurant and zero/unknown';
END $$;
RESET ROLE;
DO $$BEGIN IF has_function_privilege('authenticated','wl_report_business_measurements(uuid,date)','EXECUTE') OR has_function_privilege('anon','wl_generate_daily_report(uuid,date,boolean)','EXECUTE') THEN RAISE EXCEPTION 'Report generation privilege leak';END IF;END $$;
