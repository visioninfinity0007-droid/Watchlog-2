-- Disposable database only; nothing is persisted. psql -X -v ON_ERROR_STOP=1 -f this file.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
 IF EXISTS(SELECT FROM pg_tables WHERE schemaname IN ('public','auth')) THEN RAISE EXCEPTION 'Use an empty fixture database';END IF;
 IF to_regrole('anon') IS NULL THEN CREATE ROLE anon;END IF;
 IF to_regrole('authenticated') IS NULL THEN CREATE ROLE authenticated;END IF;
 IF to_regrole('service_role') IS NULL THEN CREATE ROLE service_role;END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('fixture.uid',true),'')::uuid $$;
CREATE TABLE public.tenants(id uuid PRIMARY KEY,name text,account_status text DEFAULT 'active');
CREATE TABLE public.memberships(tenant_id uuid,user_id uuid,role text,PRIMARY KEY(tenant_id,user_id));
CREATE TABLE public.sites(id uuid PRIMARY KEY,tenant_id uuid);
CREATE TABLE public.site_business_context(site_id uuid PRIMARY KEY,tenant_id uuid,site_type text,discovery_profile jsonb);
CREATE FUNCTION public.wl_my_tenant() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT m.tenant_id FROM public.memberships m JOIN public.tenants t ON t.id=m.tenant_id
 WHERE m.user_id=auth.uid() AND t.account_status='active' LIMIT 1
$$;
CREATE FUNCTION public.wl_bootstrap_tenant(p_company text,p_site_name text,p_timezone text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t uuid:=wl_my_tenant(); s uuid:=gen_random_uuid();
BEGIN
 IF t IS NOT NULL THEN RETURN jsonb_build_object('tenant_id',t,'existing',true);END IF;
 t:=gen_random_uuid();
 INSERT INTO tenants(id,name) VALUES(t,p_company);
 INSERT INTO memberships VALUES(t,auth.uid(),'owner');
 INSERT INTO sites VALUES(s,t);
 RETURN jsonb_build_object('tenant_id',t,'site_id',s,'existing',false);
END $$;
\ir ../supabase/migrations/0248_watchlog_crm_outbox.sql
INSERT INTO auth.users VALUES
 ('11111111-1111-4111-8111-111111111111','owner@example.invalid',now(),NULL,NULL),
 ('22222222-2222-4222-8222-222222222222','viewer@example.invalid',now(),NULL,NULL),
 ('33333333-3333-4333-8333-333333333333','other@example.invalid',now(),NULL,NULL),
 ('44444444-4444-4444-8444-444444444444','new@example.invalid',now(),NULL,NULL);
INSERT INTO tenants(id,name) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Fixture'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Other');
INSERT INTO memberships VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','viewer'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','33333333-3333-4333-8333-333333333333','owner');
INSERT INTO sites VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),('dddddddd-dddd-4ddd-8ddd-dddddddddddd','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
INSERT INTO site_business_context VALUES
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','office','{"source":"customer_confirmed","answers":{"priorities":"Not automatically disclosed"}}'),
 ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','school','{"source":"customer_confirmed"}');
DO $$BEGIN
 IF has_table_privilege('authenticated','public.watchlog_crm_outbox','SELECT')
 OR has_function_privilege('anon','public.wl_my_crm_share_status()','EXECUTE')
 OR has_function_privilege('authenticated','public.wl_crm_claim_one()','EXECUTE')
 OR has_function_privilege('authenticated','public.wl_crm_finish(uuid,bigint,uuid,text,uuid)','EXECUTE')
 OR has_function_privilege('service_role','public.wl_set_my_crm_share(bigint,boolean,uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'Privilege gate failed'; END IF;
END $$;
SET LOCAL fixture.uid='22222222-2222-4222-8222-222222222222';
SET LOCAL ROLE authenticated;
DO $$BEGIN
 BEGIN PERFORM public.wl_my_crm_share_status();RAISE EXCEPTION 'Viewer read allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM public.wl_set_my_crm_share(0,true,NULL,NULL);RAISE EXCEPTION 'Viewer write allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
RESET ROLE;
SET LOCAL fixture.uid='11111111-1111-4111-8111-111111111111';
SET LOCAL ROLE authenticated;
DO $$
DECLARE q jsonb;
BEGIN
 q:=public.wl_my_crm_share_status();
 IF q->>'revision'<>'0' OR (q->>'sharing')::boolean THEN RAISE EXCEPTION 'Not disabled by default';END IF;
 BEGIN PERFORM public.wl_set_my_crm_share(0,true,'dddddddd-dddd-4ddd-8ddd-dddddddddddd','Cross tenant');RAISE EXCEPTION 'Foreign site approved';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
 BEGIN PERFORM public.wl_set_my_crm_share(0,true,NULL,'Unapproved context');RAISE EXCEPTION 'Unapproved summary allowed';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
 q:=public.wl_set_my_crm_share(0,true,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','Explicitly approved aggregate workplace usage');
 IF q->>'revision'<>'1' OR q->>'status'<>'pending' THEN RAISE EXCEPTION 'Queue creation';END IF;
 BEGIN PERFORM public.wl_set_my_crm_share(0,false,NULL,NULL);RAISE EXCEPTION 'Stale preference allowed';EXCEPTION WHEN serialization_failure THEN NULL;END;
END $$;
RESET ROLE;
DO $$BEGIN
 IF EXISTS(SELECT FROM public.watchlog_crm_outbox WHERE payload::text LIKE '%Not automatically disclosed%') THEN RAISE EXCEPTION 'Raw discovery exported';END IF;
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE q jsonb;
BEGIN
 q:=public.wl_crm_claim_one();
 IF q->>'tenant_id'<>'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' OR q->'payload'->>'industry'<>'office' OR q->'payload'->>'approved_requirements'<>'Explicitly approved aggregate workplace usage' THEN RAISE EXCEPTION 'Wrong scope/payload';END IF;
 PERFORM set_config('fixture.lease',q->>'lease_id',true);
 IF public.wl_crm_claim_one() IS NOT NULL THEN RAISE EXCEPTION 'Unexpired lease reclaimed';END IF;
 IF public.wl_crm_finish((q->>'tenant_id')::uuid,1,gen_random_uuid(),'synced','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') THEN RAISE EXCEPTION 'Forged lease accepted';END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT public.wl_set_my_crm_share(1,false,NULL,NULL);
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$BEGIN
 IF public.wl_crm_finish('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,current_setting('fixture.lease')::uuid,'synced','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') THEN RAISE EXCEPTION 'Revoked lease accepted';END IF;
 IF public.wl_crm_claim_one() IS NOT NULL THEN RAISE EXCEPTION 'Revoked account claimed';END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT public.wl_set_my_crm_share(2,true,NULL,NULL);
RESET ROLE;
UPDATE tenants SET account_status='suspended' WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL ROLE service_role;
DO $$BEGIN
 IF public.wl_crm_claim_one() IS NOT NULL THEN RAISE EXCEPTION 'Suspended account claimed';END IF;
END $$;
RESET ROLE;
UPDATE tenants SET account_status='active' WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
UPDATE auth.users SET email='changed@example.invalid' WHERE id='11111111-1111-4111-8111-111111111111';
SET LOCAL ROLE service_role;
DO $$BEGIN
 IF public.wl_crm_claim_one() IS NOT NULL THEN RAISE EXCEPTION 'Changed account contact claimed';END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT public.wl_set_my_crm_share(3,true,NULL,NULL);
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE q jsonb;
BEGIN
 q:=public.wl_crm_claim_one();
 IF q->>'revision'<>'4' OR q->'payload'->>'email'<>'changed@example.invalid' THEN RAISE EXCEPTION 'Reapproval not respected';END IF;
 IF NOT public.wl_crm_finish((q->>'tenant_id')::uuid,4,(q->>'lease_id')::uuid,'retry',NULL) THEN RAISE EXCEPTION 'Retry receipt';END IF;
 IF public.wl_crm_claim_one() IS NOT NULL THEN RAISE EXCEPTION 'Backoff bypass';END IF;
END $$;
RESET ROLE;
UPDATE watchlog_crm_outbox SET next_attempt_at=now()-interval '1 minute' WHERE tenant_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL ROLE service_role;
DO $$
DECLARE q jsonb;
BEGIN
 q:=public.wl_crm_claim_one();
 IF q->>'revision'<>'4' THEN RAISE EXCEPTION 'Retry wrong revision';END IF;
 IF NOT public.wl_crm_finish((q->>'tenant_id')::uuid,4,(q->>'lease_id')::uuid,'synced','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') THEN RAISE EXCEPTION 'Sync receipt';END IF;
 IF public.wl_crm_claim_one() IS NOT NULL THEN RAISE EXCEPTION 'Synced item reclaimed';END IF;
END $$;
RESET ROLE;
SET LOCAL fixture.uid='44444444-4444-4444-8444-444444444444';
SET LOCAL ROLE authenticated;
DO $$
DECLARE q jsonb; p jsonb;
BEGIN
 q:=public.wl_bootstrap_tenant_with_crm('New account','Main site','Asia/Karachi');
 IF (q->>'existing')::boolean THEN RAISE EXCEPTION 'New bootstrap not created';END IF;
 p:=public.wl_my_crm_share_status();
 IF p->>'revision'<>'1' OR NOT (p->>'sharing')::boolean THEN RAISE EXCEPTION 'Opt-in signup not queued';END IF;
 q:=public.wl_bootstrap_tenant_with_crm('New account','Main site','Asia/Karachi');
 IF NOT (q->>'existing')::boolean OR public.wl_my_crm_share_status()->>'revision'<>'1' THEN RAISE EXCEPTION 'Signup replay created revision';END IF;
END $$;
RESET ROLE;
SELECT 'PASS WatchLog CRM outbox SQL fixture' AS result;
ROLLBACK;
