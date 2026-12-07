-- POS integration foundation: aggregate source receipts, not a financial ledger.
-- No vendor credentials, outbound calls, automatic activation or camera-derived revenue.
CREATE TABLE public.pos_source_approvals (
 site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 source_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 enabled boolean NOT NULL,
 approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 approved_at timestamptz NOT NULL DEFAULT now(),
 reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 200)
);
CREATE TABLE public.pos_source_approval_history (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 source_id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),enabled boolean NOT NULL,
 approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 approved_at timestamptz NOT NULL,reason text NOT NULL,
 PRIMARY KEY(site_id,revision)
);
ALTER TABLE pos_source_approval_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pos_source_approval_history FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TABLE public.pos_window_receipts (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 source_id uuid NOT NULL,
 source_revision integer NOT NULL CHECK(source_revision>0),
 business_date date NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 request_id uuid NOT NULL,
 window_start timestamptz NOT NULL,
 window_end timestamptz NOT NULL,
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 state text NOT NULL CHECK(state IN ('source_complete','incomplete','page_limit')),
 pages integer NOT NULL CHECK(pages BETWEEN 1 AND 20),
 sale_records integer,
 refund_records integer,
 gross_sales_minor bigint,
 refund_minor bigint,
 received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,business_date,revision),
 UNIQUE(site_id,request_id),
 FOREIGN KEY(site_id,source_revision) REFERENCES pos_source_approval_history(site_id,revision) ON DELETE CASCADE,
 CHECK(window_start<window_end),
 CHECK((state='source_complete' AND sale_records IS NOT NULL AND refund_records IS NOT NULL
 AND gross_sales_minor IS NOT NULL AND refund_minor IS NOT NULL
 AND sale_records>=0 AND refund_records>=0 AND sale_records::bigint+refund_records::bigint<=pages*200
 AND gross_sales_minor BETWEEN 0 AND sale_records::bigint*1000000000000
 AND refund_minor BETWEEN 0 AND refund_records::bigint*1000000000000)
 OR (state<>'source_complete' AND sale_records IS NULL AND refund_records IS NULL AND gross_sales_minor IS NULL AND refund_minor IS NULL))
);
ALTER TABLE pos_source_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_window_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pos_source_approvals,pos_window_receipts FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_my_pos_source(p_site uuid,p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_visit_register_scope(p_site); a pos_source_approvals; r pos_window_receipts; projection jsonb;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) THEN RAISE EXCEPTION 'Valid date required' USING errcode='22023';END IF;
 SELECT * INTO a FROM pos_source_approvals WHERE site_id=p_site AND tenant_id=t;
 SELECT * INTO r FROM pos_window_receipts WHERE site_id=p_site AND tenant_id=t AND business_date=p_date ORDER BY revision DESC LIMIT 1;
 IF FOUND THEN
 projection:=jsonb_build_object('state',r.state,'source_revision',r.source_revision,'revision',r.revision,'currency',r.currency,
 'pages',r.pages,'sale_records',r.sale_records,'refund_records',r.refund_records,'gross_sales_minor',r.gross_sales_minor,'refund_minor',r.refund_minor,
 'window_start',r.window_start,'window_end',r.window_end);
 END IF;
 RETURN jsonb_build_object('schema','pos-source-v1','site_id',p_site,'date',p_date,'source_id',a.source_id,'source_revision',coalesce(a.revision,0),
 'enabled',coalesce(a.enabled,false),'currency',a.currency,'can_approve',EXISTS(SELECT 1 FROM memberships WHERE user_id=auth.uid() AND tenant_id=t AND role='owner'),
 'receipt',projection);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_pos_source(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_my_pos_source(uuid,date) TO authenticated;

CREATE FUNCTION public.wl_approve_pos_source(p_site uuid,p_source uuid,p_currency text,p_enabled boolean,p_expected integer,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_visit_register_scope(p_site); a pos_source_approvals; v integer; tz text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE user_id=auth.uid() AND tenant_id=t AND role='owner') THEN RAISE EXCEPTION 'Owner approval required' USING errcode='42501';END IF;
 IF p_source IS NULL OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$' OR p_enabled IS NULL OR p_expected IS NULL OR p_expected<0 OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 200 THEN RAISE EXCEPTION 'Explicit approval required' USING errcode='22023';END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 SELECT * INTO a FROM pos_source_approvals WHERE site_id=p_site AND tenant_id=t;
 v:=coalesce(a.revision,0);
 IF v<>p_expected THEN RAISE EXCEPTION 'Source changed; refresh' USING errcode='40001';END IF;
 IF v>0 AND (a.source_id<>p_source OR a.currency<>p_currency) THEN RAISE EXCEPTION 'Source replacement requires separate reconciliation' USING errcode='55000';END IF;
 INSERT INTO pos_source_approvals(site_id,tenant_id,source_id,revision,currency,enabled,approved_by,reason)
 VALUES(p_site,t,p_source,v+1,p_currency,p_enabled,auth.uid(),btrim(p_reason))
 ON CONFLICT(site_id) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,approved_by=excluded.approved_by,approved_at=now(),reason=excluded.reason;
 INSERT INTO pos_source_approval_history SELECT * FROM pos_source_approvals WHERE site_id=p_site AND tenant_id=t;
 RETURN wl_my_pos_source(p_site,(now() AT TIME ZONE tz)::date);
END $$;
REVOKE ALL ON FUNCTION public.wl_approve_pos_source(uuid,uuid,text,boolean,integer,text) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_approve_pos_source(uuid,uuid,text,boolean,integer,text) TO authenticated;

CREATE FUNCTION public.wl_record_pos_window(p_tenant uuid,p_site uuid,p_source uuid,p_source_revision integer,p_date date,p_expected integer,p_request uuid,p_result jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a pos_source_approvals; r pos_window_receipts; d jsonb; state text; pages integer; sale integer; refund integer; gross bigint; refunded bigint; ws timestamptz; we timestamptz; v integer;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) OR p_expected IS NULL OR p_expected<0 OR p_request IS NULL OR jsonb_typeof(p_result) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Valid scoped result required' USING errcode='22023';END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=p_tenant FOR UPDATE;
 IF NOT FOUND OR NOT coalesce(wl_reporting_enabled(p_tenant),false) THEN RAISE EXCEPTION 'Site unavailable' USING errcode='42501';END IF;
 SELECT * INTO a FROM pos_source_approvals WHERE site_id=p_site AND tenant_id=p_tenant;
 IF NOT FOUND OR NOT a.enabled OR a.source_id IS DISTINCT FROM p_source OR a.revision IS DISTINCT FROM p_source_revision THEN RAISE EXCEPTION 'Current approved source required' USING errcode='55000';END IF;
 d:=wl_goal_day_internal(p_tenant,p_site,p_date);
 IF d->>'state' IS DISTINCT FROM 'scheduled' OR d->>'complete' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Completed business date required' USING errcode='55000';END IF;
 ws:=(d->>'from')::timestamptz;we:=(d->>'to')::timestamptz;
 IF ws IS NULL OR we IS NULL OR (p_result->>'start')::timestamptz IS DISTINCT FROM ws OR (p_result->>'end')::timestamptz IS DISTINCT FROM we OR p_result->>'currency' IS DISTINCT FROM a.currency
 OR p_result->'scope' IS DISTINCT FROM jsonb_build_array(p_tenant::text,p_site::text,p_source::text) THEN RAISE EXCEPTION 'Exact approved source and operating window required' USING errcode='22023';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_result) k WHERE k NOT IN ('scope','start','end','currency','state','pages','sale_records','refund_records','gross_sales_minor','refund_minor')) THEN RAISE EXCEPTION 'Unexpected POS result field' USING errcode='22023';END IF;
 state:=p_result->>'state';
 IF state IS NULL OR state NOT IN ('source_complete','incomplete','page_limit') OR jsonb_typeof(p_result->'pages') IS DISTINCT FROM 'number' OR p_result->>'pages' !~ '^[0-9]{1,2}$' THEN RAISE EXCEPTION 'Invalid POS result' USING errcode='22023';END IF;
 pages:=(p_result->>'pages')::int;
 IF state='source_complete' THEN
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['sale_records','refund_records','gross_sales_minor','refund_minor']) k WHERE jsonb_typeof(p_result->k) IS DISTINCT FROM 'number' OR p_result->>k !~ '^[0-9]{1,16}$') THEN RAISE EXCEPTION 'Integer source totals required' USING errcode='22023';END IF;
 sale:=(p_result->>'sale_records')::int;refund:=(p_result->>'refund_records')::int;gross:=(p_result->>'gross_sales_minor')::bigint;refunded:=(p_result->>'refund_minor')::bigint;
 ELSE
 IF EXISTS(SELECT 1 FROM unnest(ARRAY['sale_records','refund_records','gross_sales_minor','refund_minor']) k WHERE p_result->k IS DISTINCT FROM 'null'::jsonb) THEN RAISE EXCEPTION 'Incomplete totals must be unknown' USING errcode='22023';END IF;
 END IF;
 SELECT * INTO r FROM pos_window_receipts WHERE site_id=p_site AND request_id=p_request;
 IF FOUND THEN
 IF r.business_date<>p_date OR r.source_revision<>p_source_revision OR r.revision<>p_expected+1 OR r.state<>state OR r.pages<>pages
 OR r.sale_records IS DISTINCT FROM sale OR r.refund_records IS DISTINCT FROM refund OR r.gross_sales_minor IS DISTINCT FROM gross OR r.refund_minor IS DISTINCT FROM refunded OR r.window_start<>ws OR r.window_end<>we THEN RAISE EXCEPTION 'Request reference reused' USING errcode='23505';END IF;
 ELSE
 SELECT coalesce(max(revision),0) INTO v FROM pos_window_receipts WHERE site_id=p_site AND business_date=p_date;
 IF v<>p_expected THEN RAISE EXCEPTION 'Receipt changed; refresh' USING errcode='40001';END IF;
 INSERT INTO pos_window_receipts(site_id,tenant_id,source_id,source_revision,business_date,revision,request_id,window_start,window_end,currency,state,pages,sale_records,refund_records,gross_sales_minor,refund_minor)
 VALUES(p_site,p_tenant,p_source,p_source_revision,p_date,v+1,p_request,ws,we,a.currency,state,pages,sale,refund,gross,refunded) RETURNING * INTO r;
 END IF;
 RETURN jsonb_build_object('site_id',r.site_id,'date',r.business_date,'revision',r.revision,'state',r.state,'source_revision',r.source_revision);
END $$;
REVOKE ALL ON FUNCTION public.wl_record_pos_window(uuid,uuid,uuid,integer,date,integer,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_record_pos_window(uuid,uuid,uuid,integer,date,integer,uuid,jsonb) TO service_role;
