-- Disposable fixture; no customer data and no network sends.
ALTER TABLE tenants ADD COLUMN account_status text NOT NULL DEFAULT 'active';
CREATE FUNCTION wl_reporting_enabled(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT account_status='active' FROM tenants WHERE id=p_tenant $$;
CREATE TABLE report_snapshots(id uuid PRIMARY KEY,tenant_id uuid REFERENCES tenants(id),site_id uuid REFERENCES sites(id),report_date date,delivery_status text NOT NULL DEFAULT 'pending');
CREATE TABLE report_recipients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,site_id uuid,channel text,destination text,enabled boolean NOT NULL DEFAULT true);
CREATE TABLE report_deliveries(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id uuid,site_id uuid,report_date date,channel text,destination text,status text,provider_id text,sent_at timestamptz DEFAULT now());
\ir ../supabase/migrations/0084_delivery_outbox.sql
\ir ../supabase/migrations/0245_report_transport_history.sql
INSERT INTO report_snapshots(id,tenant_id,site_id,report_date) VALUES
 ('dddddddd-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111',current_date),
 ('dddddddd-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222',current_date);
INSERT INTO report_recipients(tenant_id,site_id,channel,destination,enabled) VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','whatsapp','fixture-wa',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'whatsapp','fixture-wa',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','email','fixture@example.invalid',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','whatsapp','paused-fixture',false),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','whatsapp','old-fixture',true),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','whatsapp','other-fixture',true);
INSERT INTO report_deliveries(tenant_id,site_id,report_date,channel,destination,status,provider_id) VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111',current_date,'whatsapp','old-fixture','sent','historical-provider');
SELECT wl_outbox_enqueue('dddddddd-1111-4111-8111-111111111111','whatsapp','fixture-wa');
SELECT wl_outbox_enqueue('dddddddd-1111-4111-8111-111111111111','email','fixture@example.invalid');
SELECT wl_outbox_enqueue('dddddddd-1111-4111-8111-111111111111','whatsapp','paused-fixture');
SELECT wl_outbox_enqueue('dddddddd-1111-4111-8111-111111111111','whatsapp','old-fixture');
SELECT wl_outbox_enqueue('dddddddd-2222-4222-8222-222222222222','whatsapp','other-fixture');
SET ROLE service_role;
DO $$
DECLARE s uuid:='11111111-1111-4111-8111-111111111111';r uuid:='dddddddd-1111-4111-8111-111111111111';x jsonb; first_id uuid; idem text;
BEGIN
 x:=wl_outbox_claim_v2('whatsapp',100,300,s);
 IF jsonb_array_length(x)<>1 OR x->0->>'destination'<>'fixture-wa' THEN RAISE EXCEPTION 'scope, paused, legacy or duplicate recipient gate'; END IF;
 first_id:=(x->0->>'id')::uuid;idem:=x->0->>'idempotency_key';
 PERFORM wl_outbox_mark(first_id,true,'fixture-provider-wa',null);
 IF wl_refresh_report_transport_status(r)<>'pending' THEN RAISE EXCEPTION 'single success falsely marked all sent'; END IF;
 x:=wl_outbox_claim_v2('email',100,300,s);
 IF jsonb_array_length(x)<>1 THEN RAISE EXCEPTION 'email claim';END IF;
 PERFORM wl_outbox_mark((x->0->>'id')::uuid,false,null,'fixture failure');
 IF wl_refresh_report_transport_status(r)<>'failed' THEN RAISE EXCEPTION 'mixed outcomes hidden';END IF;
 IF jsonb_array_length(wl_outbox_claim_v2('email',100,300,s))<>0 THEN RAISE EXCEPTION 'retry too early';END IF;
 RAISE NOTICE 'PASS site-scoped claim, paused recipient, historical dedup, mixed outcomes, retry interval';
END $$;
RESET ROLE;
UPDATE delivery_outbox SET updated_at=now()-interval '10 minutes' WHERE channel='email';
SET ROLE service_role;
DO $$
DECLARE x jsonb;r uuid:='dddddddd-1111-4111-8111-111111111111';
BEGIN
 x:=wl_outbox_claim_v2('email',100,300,'11111111-1111-4111-8111-111111111111');
 IF jsonb_array_length(x)<>1 OR (x->0->>'attempts')::int<>2 THEN RAISE EXCEPTION 'stale retry';END IF;
 PERFORM wl_outbox_mark((x->0->>'id')::uuid,true,'fixture-provider-email',null);
 IF wl_refresh_report_transport_status(r)<>'delivered' THEN RAISE EXCEPTION 'all enabled endpoints accepted';END IF;
 IF jsonb_array_length(wl_outbox_claim_v2('whatsapp',100,300,'11111111-1111-4111-8111-111111111111'))<>0 THEN RAISE EXCEPTION 'sent row reclaimed';END IF;
 RAISE NOTICE 'PASS stale retry and all-enabled endpoint status';
END $$;
RESET ROLE;
UPDATE tenants SET account_status='suspended' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
SET ROLE service_role;
DO $$BEGIN
 IF jsonb_array_length(wl_outbox_claim_v2('whatsapp',100,300,NULL))<>0 THEN RAISE EXCEPTION 'suspended account could send';END IF;
 RAISE NOTICE 'PASS suspended account gate';
END $$;
RESET ROLE;
SET fixture.tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE x jsonb;count_accepted int;
BEGIN
 x:=wl_my_delivery_history_v2('11111111-1111-4111-8111-111111111111',90);
 SELECT count(*) INTO count_accepted FROM jsonb_array_elements(x->'items') a WHERE a->>'status'='provider_accepted';
 IF x->>'schema'<>'delivery-history-v2' OR count_accepted<>3 THEN RAISE EXCEPTION 'delivery outcomes missing: %',x; END IF;
 IF x::text LIKE '%fixture@example.invalid%' OR x::text LIKE '%fixture-wa%' OR x::text LIKE '%other-fixture%' OR x::text LIKE '%fixture failure%' OR x::text LIKE '%fixture-provider%' THEN RAISE EXCEPTION 'private transport metadata exposed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(x->'items') a WHERE a->>'status'='paused') THEN RAISE EXCEPTION 'paused outcome missing';END IF;
 BEGIN PERFORM wl_my_delivery_history_v2('22222222-2222-4222-8222-222222222222',90);RAISE EXCEPTION 'cross tenant delivery allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM wl_outbox_claim_v2('whatsapp',100,300,NULL);RAISE EXCEPTION 'member could claim delivery'; EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(x->'items') a WHERE a->>'status'='superseded') THEN RAISE EXCEPTION 'old duplicate remains queued';END IF;
 RAISE NOTICE 'PASS scoped receipt history, no destinations/provider IDs/errors, paused records, tenant isolation and service-only claim';
END $$;
RESET ROLE;
DO $$BEGIN
 IF has_function_privilege('anon','wl_my_delivery_history_v2(uuid,int)','EXECUTE') OR has_function_privilege('authenticated','wl_refresh_report_transport_status(uuid)','EXECUTE') THEN RAISE EXCEPTION 'delivery privilege';END IF;
 RAISE NOTICE 'PASS delivery permissions';
END $$;
