-- Isolated SQL contract fixture only. Use an empty disposable DB, never production.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
 IF EXISTS(SELECT FROM pg_tables WHERE schemaname='public') THEN RAISE EXCEPTION 'Use an empty fixture database';END IF;
 IF to_regrole('anon') IS NULL THEN CREATE ROLE anon;END IF;
 IF to_regrole('authenticated') IS NULL THEN CREATE ROLE authenticated;END IF;
 IF to_regrole('service_role') IS NULL THEN CREATE ROLE service_role;END IF;
END $$;
CREATE TABLE public.sites(id uuid PRIMARY KEY,tenant_id uuid NOT NULL,site_type text,timezone text);
CREATE TABLE public.site_business_context(site_id uuid,tenant_id uuid,site_type text);
INSERT INTO sites VALUES
 ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','restaurant','Asia/Karachi'),
 ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','restaurant','Asia/Karachi'),
 ('33333333-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','office','Asia/Karachi');
CREATE FUNCTION public.wl_assert_my_site(p_site_id uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE t uuid;
BEGIN
 SELECT tenant_id INTO t FROM sites WHERE id=p_site_id;
 IF t IS DISTINCT FROM nullif(current_setting('fixture.tenant',true),'')::uuid THEN RAISE EXCEPTION 'Foreign site' USING ERRCODE='42501';END IF;
 RETURN t;
END $$;
CREATE FUNCTION public.wl_my_business_day_v2(p_site_id uuid,p_date date DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE d date:=coalesce(p_date,'2026-11-25'); a timestamptz; b timestamptz; st text; windows jsonb; phase text;
BEGIN
 PERFORM wl_assert_my_site(p_site_id);
 a:=(d+'18:00'::time) AT TIME ZONE 'Asia/Karachi';b:=((d+1)+'02:00'::time) AT TIME ZONE 'Asia/Karachi';
 st:=CASE WHEN d='2026-11-20' THEN 'closed' ELSE 'scheduled' END;
 phase:=CASE WHEN st='closed' THEN 'closed' WHEN d='2026-11-28' THEN 'upcoming' ELSE 'completed' END;
 windows:=CASE WHEN st='closed' THEN '[]'::jsonb WHEN d='2026-11-27' THEN jsonb_build_array(jsonb_build_object('from',a,'to',a+interval '2 hours'),jsonb_build_object('from',a+interval '3 hours','to',b)) ELSE jsonb_build_array(jsonb_build_object('from',a,'to',b)) END;
 RETURN jsonb_build_object('schema','business-day-v2','site_id',p_site_id,'date',d,'timezone','Asia/Karachi','state',st,'phase',phase,'complete',phase='completed','from',a,'to',b,'windows',windows);
END $$;
CREATE FUNCTION public.wl_my_business_dates_v2(p_site_id uuid,p_days int DEFAULT 7,p_end_date date DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('schema','business-dates-v2','site_id',p_site_id,'schedule_configured',true,
 'days',(SELECT jsonb_agg(wl_my_business_day_v2(p_site_id,d) ORDER BY d)
 FROM (SELECT d::date FROM generate_series('2026-11-18'::date,'2026-11-25'::date,'1 day') d WHERE d::date<>'2026-11-20') x))
$$;
CREATE FUNCTION public.wl_restaurant_business_day(p_site_id uuid,p_date date DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE a timestamptz; b timestamptz; n int; c int; cv int; d date:=coalesce(p_date,'2026-11-25');
BEGIN
 PERFORM wl_assert_my_site(p_site_id);
 a:=(d+'18:00'::time) AT TIME ZONE 'Asia/Karachi';b:=((d+1)+'02:00'::time) AT TIME ZONE 'Asia/Karachi';
 IF d='2026-11-26' THEN b:=b+interval '1 hour';END IF;
 n:=CASE WHEN d IN('2026-11-24','2026-11-25') THEN 0 ELSE 6 END;
 c:=CASE WHEN d IN('2026-11-23','2026-11-24','2026-11-25') THEN 0 ELSE 5 END;
 cv:=CASE WHEN c>0 THEN 15 ELSE NULL END;
 RETURN jsonb_build_object('enabled',true,'schema','restaurant-business-day-v1','service_date',d,
 'window',jsonb_build_object('start',a,'end',b),'reconciliation',jsonb_build_object('ready',true),
 'cover_scope','full_service_day','coverage','{}'::jsonb,
 'metrics',jsonb_build_object('estimated_covers',cv,'cover_sample_sessions',c,'estimated_table_sessions',n,'session_sample_size',n,
 'party_size_sample_sessions',c,'average_party_size',CASE WHEN c>0 THEN 3 END,
 'party_size_mix',jsonb_build_object('three_to_four',c),'served_sessions',0,'served_rate_sample_sessions',0,
 'samples',jsonb_build_object('first_service_minutes',CASE WHEN n>0 THEN '[0,4]'::jsonb ELSE '[]'::jsonb END,'served_items_minutes','[]'::jsonb,'minimum_dwell_minutes','[]'::jsonb)));
END $$;
\ir ../supabase/migrations/0249_restaurant_calendar_period_truth.sql
SET LOCAL fixture.tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DO $$BEGIN
 IF has_function_privilege('anon','public.wl_restaurant_business_day_v2(uuid,date)','EXECUTE')
 OR has_function_privilege('anon','public.wl_restaurant_business_period_v2(uuid,int,date)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous execute allowed';END IF;
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE s uuid:='11111111-1111-4111-8111-111111111111'; j jsonb; p jsonb;
BEGIN
 j:=wl_restaurant_business_day_v2(s,'2026-11-19');
 IF j->>'schema'<>'restaurant-business-day-v2' OR j->>'cover_scope'<>'represented_period' OR (j#>>'{metrics,estimated_covers}')::int<>15 OR j#>>'{metrics,served_sessions}' IS NOT NULL THEN RAISE EXCEPTION 'Qualified day/coverage/sample gate';END IF;
 j:=wl_restaurant_business_day_v2(s,'2026-11-24');
 IF j#>>'{metrics,estimated_table_sessions}' IS NOT NULL OR j#>>'{metrics,estimated_covers}' IS NOT NULL THEN RAISE EXCEPTION 'No session day treated as zero';END IF;
 FOR j IN SELECT wl_restaurant_business_day_v2(s,d) FROM unnest(ARRAY['2026-11-20','2026-11-26','2026-11-27','2026-11-28']::date[]) d LOOP
  IF j#>>'{reconciliation,ready}'<>'false' THEN RAISE EXCEPTION 'Closed, incompatible, split or upcoming window accepted';END IF;
 END LOOP;
 p:=wl_restaurant_business_period_v2(s,7,'2026-11-25');
 IF p->>'schema'<>'restaurant-business-period-v2' OR (p->>'selected_service_days')::int<>7
 OR (p#>>'{summary,reconciled_service_days}')::int<>5 OR (p#>>'{summary,cover_service_days}')::int<>4
 OR (p#>>'{summary,total_estimated_covers}')::int<>60 OR (p#>>'{summary,avg_estimated_covers_per_qualified_day}')::numeric<>15
 OR (p#>>'{summary,avg_table_sessions_per_reconciled_day}')::numeric<>6 THEN RAISE EXCEPTION 'Incorrect metric-specific day denominators: %',p->'summary';END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(p->'daily') x WHERE x->>'service_date'='2026-11-20') THEN RAISE EXCEPTION 'Holiday included';END IF;
 IF (wl_restaurant_business_day_v2('33333333-3333-4333-8333-333333333333','2026-11-19')->>'enabled')::boolean THEN RAISE EXCEPTION 'Nonrestaurant enabled';END IF;
 BEGIN PERFORM wl_restaurant_business_day_v2('22222222-2222-4222-8222-222222222222','2026-11-19');RAISE EXCEPTION 'Cross-tenant day accepted';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM wl_restaurant_business_period_v2('22222222-2222-4222-8222-222222222222',7,NULL);RAISE EXCEPTION 'Cross-tenant period accepted';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM wl_restaurant_business_period_v2(s,10,NULL);RAISE EXCEPTION 'Unapproved period accepted';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
END $$;
RESET ROLE;
SELECT 'PASS restaurant calendar and metric-specific denominator fixture' AS result;
ROLLBACK;
