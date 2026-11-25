-- Admin setup and installer inventory. Additive; no existing tables or data rewritten.
-- Rollback: revert UI; revoke/drop additive functions after dependency review. Preserve recorded charges and audit history.
CREATE OR REPLACE FUNCTION public.wl_platform_setup_customer(p_owner_email text,p_company text,p_site_name text,p_timezone text,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']);
 v_user uuid; v_tenant uuid; v_site uuid; v_code text;
BEGIN
 IF length(btrim(coalesce(p_company,''))) NOT BETWEEN 2 AND 160 OR length(btrim(coalesce(p_site_name,''))) NOT BETWEEN 2 AND 160 OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 400 THEN RAISE EXCEPTION 'Company, site and audit reason required' USING errcode='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=p_timezone) THEN RAISE EXCEPTION 'Select a valid timezone' USING errcode='22023'; END IF;
 SELECT u.id INTO v_user FROM auth.users u WHERE lower(u.email)=lower(btrim(p_owner_email)) AND u.email_confirmed_at IS NOT NULL FOR UPDATE;
 IF v_user IS NULL THEN RAISE EXCEPTION 'Owner must first register and verify their WatchLog account' USING errcode='22023'; END IF;
 IF EXISTS(SELECT 1 FROM memberships WHERE user_id=v_user) THEN RAISE EXCEPTION 'Owner already belongs to an account; open the existing customer' USING errcode='23505'; END IF;
 IF EXISTS(SELECT 1 FROM platform_admins WHERE user_id=v_user) THEN RAISE EXCEPTION 'Choose a customer owner rather than a platform administrator' USING errcode='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(lower(btrim(p_company)),0));
 IF EXISTS(SELECT 1 FROM tenants WHERE lower(btrim(name))=lower(btrim(p_company))) THEN RAISE EXCEPTION 'Company already exists; review the existing account' USING errcode='23505'; END IF;
 INSERT INTO tenants(name) VALUES(btrim(p_company)) RETURNING id INTO v_tenant;
 INSERT INTO memberships(user_id,tenant_id,role) VALUES(v_user,v_tenant,'owner');
 INSERT INTO sites(tenant_id,name,timezone) VALUES(v_tenant,btrim(p_site_name),p_timezone) RETURNING id INTO v_site;
 v_code:='WL-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,4))||'-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,4));
 INSERT INTO enrollment_codes(code,tenant_id,site_id,expires_at) VALUES(v_code,v_tenant,v_site,now()+interval '14 days');
 PERFORM wl_platform_write_audit(v_tenant,'admin_customer_created',btrim(p_reason),NULL,jsonb_build_object('site_id',v_site,'owner_user_id',v_user));
 RETURN jsonb_build_object('tenant_id',v_tenant,'site_id',v_site,'code',v_code,'expires_at',now()+interval '14 days');
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_setup_customer(text,text,text,text,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_setup_customer(text,text,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.wl_platform_site_code(p_tenant_id uuid,p_site_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']); v_code text;
BEGIN
 IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 400 THEN RAISE EXCEPTION 'Audit reason required' USING errcode='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM sites s JOIN tenants t ON t.id=s.tenant_id WHERE s.id=p_site_id AND s.tenant_id=p_tenant_id AND t.account_status='active') THEN RAISE EXCEPTION 'Site not in active customer' USING errcode='42501'; END IF;
 v_code:='WL-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,4))||'-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,4));
 INSERT INTO enrollment_codes(code,tenant_id,site_id,expires_at) VALUES(v_code,p_tenant_id,p_site_id,now()+interval '14 days');
 PERFORM wl_platform_write_audit(p_tenant_id,'admin_site_code_issued',btrim(p_reason),NULL,jsonb_build_object('site_id',p_site_id,'expires_at',now()+interval '14 days'));
 RETURN jsonb_build_object('code',v_code,'expires_at',now()+interval '14 days');
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_site_code(uuid,uuid,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_site_code(uuid,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.wl_platform_installer_inventory()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin','platform_support']);
BEGIN
 RETURN jsonb_build_object('as_of',now(),'total',(SELECT count(*) FROM agents),'items',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.last_seen_at DESC NULLS LAST) FROM (
 SELECT a.id,a.tenant_id,a.site_id,t.name tenant,s.name site,a.hostname,a.agent_version,a.enrolled_at,a.last_seen_at,
 a.last_seen_at>=now()-interval '5 minutes' AS connected,
 (SELECT count(*) FROM recorders r WHERE r.bound_agent_id=a.id AND r.tenant_id=a.tenant_id AND r.site_id=a.site_id) bound_recorders
 FROM agents a JOIN tenants t ON t.id=a.tenant_id LEFT JOIN sites s ON s.id=a.site_id AND s.tenant_id=a.tenant_id
 ORDER BY a.last_seen_at DESC NULLS LAST LIMIT 500
 ) a),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_installer_inventory() FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_installer_inventory() TO authenticated;

-- Agreed monthly charges are distinct from invoices, collections and paid-state overrides.
CREATE TABLE IF NOT EXISTS public.platform_recurring_charges(
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 amount_minor bigint NOT NULL CHECK(amount_minor>=0 AND amount_minor<=100000000000),
 currency text NOT NULL CHECK(currency IN ('PKR','USD','EUR','GBP','AED','SAR')),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_recurring_charges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_recurring_charges FROM public,anon,authenticated;
CREATE OR REPLACE FUNCTION public.wl_platform_recurring_rates()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']);
BEGIN
 RETURN jsonb_build_object(
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('tenant_id',t.id,'name',t.name,'status',t.subscription_status,'account_status',t.account_status,'amount_minor',r.amount_minor,'currency',r.currency,'updated_at',r.updated_at) ORDER BY t.name) FROM tenants t LEFT JOIN platform_recurring_charges r ON r.tenant_id=t.id),'[]'::jsonb),
 'active_accounts',(SELECT count(*) FROM tenants WHERE subscription_status='active' AND account_status='active'),
 'missing_active_rates',(SELECT count(*) FROM tenants t LEFT JOIN platform_recurring_charges r ON r.tenant_id=t.id WHERE t.subscription_status='active' AND t.account_status='active' AND r.tenant_id IS NULL),
 'totals',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.currency) FROM (SELECT r.currency,sum(r.amount_minor) amount_minor,count(*) accounts FROM platform_recurring_charges r JOIN tenants t ON t.id=r.tenant_id WHERE t.subscription_status='active' AND t.account_status='active' GROUP BY r.currency) x),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_recurring_rates() FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_recurring_rates() TO authenticated;

CREATE OR REPLACE FUNCTION public.wl_platform_set_recurring_rate(p_tenant_id uuid,p_amount_minor bigint,p_currency text,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']); v_before jsonb; v_after jsonb;
BEGIN
 IF p_amount_minor IS NULL OR p_amount_minor<0 OR p_amount_minor>100000000000 OR coalesce(p_currency,'') NOT IN ('PKR','USD','EUR','GBP','AED','SAR') OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 400 THEN RAISE EXCEPTION 'Valid amount, currency and reason required' USING errcode='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM tenants WHERE id=p_tenant_id) THEN RAISE EXCEPTION 'Customer not found' USING errcode='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text,1));
 SELECT to_jsonb(r) INTO v_before FROM platform_recurring_charges r WHERE tenant_id=p_tenant_id;
 INSERT INTO platform_recurring_charges(tenant_id,amount_minor,currency) VALUES(p_tenant_id,p_amount_minor,p_currency)
 ON CONFLICT(tenant_id) DO UPDATE SET amount_minor=excluded.amount_minor,currency=excluded.currency,updated_at=now();
 SELECT to_jsonb(r) INTO v_after FROM platform_recurring_charges r WHERE tenant_id=p_tenant_id;
 PERFORM wl_platform_write_audit(p_tenant_id,'recurring_rate_updated',btrim(p_reason),v_before,v_after);
 RETURN v_after;
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_set_recurring_rate(uuid,bigint,text,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_set_recurring_rate(uuid,bigint,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.wl_platform_site_profile(p_tenant_id uuid,p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']); v_result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sites WHERE id=p_site_id AND tenant_id=p_tenant_id) THEN RAISE EXCEPTION 'Site not in selected customer' USING errcode='42501'; END IF;
 SELECT jsonb_build_object('site_type',b.site_type,'open_time',b.open_time,'close_time',b.close_time,'overnight',b.overnight,'working_days',b.working_days,'updated_at',b.updated_at) INTO v_result FROM site_business_context b WHERE b.site_id=p_site_id AND b.tenant_id=p_tenant_id;
 RETURN coalesce(v_result,'{}'::jsonb)||jsonb_build_object('site_id',p_site_id);
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_site_profile(uuid,uuid) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_site_profile(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.wl_platform_set_site_profile(p_tenant_id uuid,p_site_id uuid,p_site_type text,p_open_time time,p_close_time time,p_overnight boolean,p_working_days integer[],p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']); v_before jsonb; v_after jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sites WHERE id=p_site_id AND tenant_id=p_tenant_id) THEN RAISE EXCEPTION 'Site not in selected customer' USING errcode='42501'; END IF;
 IF coalesce(p_site_type,'') NOT IN ('office','retail','factory','restaurant','warehouse','clinic','school','other') OR p_open_time IS NULL OR p_close_time IS NULL OR p_overnight IS NULL OR p_open_time=p_close_time OR (p_overnight AND p_close_time>p_open_time) OR (NOT p_overnight AND p_close_time<p_open_time) OR coalesce(cardinality(p_working_days),0) NOT BETWEEN 1 AND 7 OR EXISTS(SELECT 1 FROM unnest(p_working_days) d WHERE d IS NULL OR d NOT BETWEEN 1 AND 7) OR cardinality(p_working_days)<>(SELECT count(DISTINCT d) FROM unnest(p_working_days) d) OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 400 THEN RAISE EXCEPTION 'Valid profile, schedule, working days and reason required' USING errcode='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text,2));
 v_before:=wl_platform_site_profile(p_tenant_id,p_site_id);
 INSERT INTO site_business_context(site_id,tenant_id,site_type,open_time,close_time,overnight,working_days) VALUES(p_site_id,p_tenant_id,p_site_type,p_open_time,p_close_time,p_overnight,p_working_days)
 ON CONFLICT(site_id) DO UPDATE SET site_type=excluded.site_type,open_time=excluded.open_time,close_time=excluded.close_time,overnight=excluded.overnight,working_days=excluded.working_days,updated_at=now()
 WHERE site_business_context.tenant_id=p_tenant_id;
 INSERT INTO site_onboarding(site_id,tenant_id,steps,updated_at) VALUES(p_site_id,p_tenant_id,jsonb_build_object('context_captured',true),now())
 ON CONFLICT(site_id) DO UPDATE SET steps=site_onboarding.steps||jsonb_build_object('context_captured',true),updated_at=now() WHERE site_onboarding.tenant_id=p_tenant_id;
 v_after:=wl_platform_site_profile(p_tenant_id,p_site_id);
 PERFORM wl_platform_write_audit(p_tenant_id,'site_business_profile_updated',btrim(p_reason),v_before,v_after);
 RETURN v_after;
END $$;
REVOKE ALL ON FUNCTION public.wl_platform_set_site_profile(uuid,uuid,text,time,time,boolean,integer[],text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wl_platform_set_site_profile(uuid,uuid,text,time,time,boolean,integer[],text) TO authenticated;
