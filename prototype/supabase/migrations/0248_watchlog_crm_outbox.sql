-- 0248 candidate; reconcile migration numbering with pending 0246/0247 before release.
-- Customer-approved account contact only. No camera, people, report or raw discovery export.
CREATE TABLE public.watchlog_crm_outbox (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 revision bigint NOT NULL CHECK(revision>0),
 sharing boolean NOT NULL DEFAULT false,
 approved_by uuid,
 approved_at timestamptz NOT NULL DEFAULT now(),
 payload jsonb,
 status text NOT NULL CHECK(status IN ('pending','sending','retry','synced','blocked','disabled')),
 attempts int NOT NULL DEFAULT 0 CHECK(attempts>=0),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_id uuid,
 lease_until timestamptz,
 remote_reference uuid,
 synced_revision bigint,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((sharing AND payload IS NOT NULL AND jsonb_typeof(payload)='object') OR (NOT sharing AND payload IS NULL))
);
ALTER TABLE public.watchlog_crm_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.watchlog_crm_outbox FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX watchlog_crm_due_idx ON public.watchlog_crm_outbox(next_attempt_at) WHERE sharing;

-- Only the account owner can choose disclosure. Service-role transport is separate.
CREATE FUNCTION public.wl_my_crm_share_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t uuid:=public.wl_my_tenant(); q public.watchlog_crm_outbox; contact text;
BEGIN
 IF t IS NULL OR NOT EXISTS(SELECT FROM public.memberships m WHERE m.tenant_id=t AND m.user_id=auth.uid() AND m.role='owner') THEN
  RAISE EXCEPTION 'Owner access required' USING ERRCODE='42501';
 END IF;
 SELECT u.email INTO contact FROM auth.users u WHERE u.id=auth.uid() AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL;
 SELECT * INTO q FROM public.watchlog_crm_outbox WHERE tenant_id=t;
 RETURN jsonb_build_object('revision',coalesce(q.revision,0),'sharing',coalesce(q.sharing,false),
 'contact_email',contact,'approved_email',q.payload->>'email','industry',q.payload->>'industry',
 'approved_requirements',q.payload->>'approved_requirements',
 'status',CASE WHEN q.tenant_id IS NULL OR NOT q.sharing THEN 'disabled'
  WHEN q.status='synced' THEN 'synced'
  WHEN q.status='blocked' OR (q.status='sending' AND q.lease_until<now() AND q.attempts>=10)
   OR NOT EXISTS(SELECT FROM public.memberships m JOIN auth.users u ON u.id=m.user_id WHERE m.tenant_id=t AND m.user_id=q.approved_by AND m.role='owner' AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<now()) AND lower(btrim(u.email))=q.payload->>'email') THEN 'blocked'
  ELSE 'pending' END,
 'previously_shared',q.synced_revision IS NOT NULL);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_crm_share_status() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_my_crm_share_status() TO authenticated;

CREATE FUNCTION public.wl_set_my_crm_share(p_expected_revision bigint,p_share boolean,p_site_id uuid DEFAULT NULL,p_approved_requirements text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t uuid:=public.wl_my_tenant(); u uuid:=auth.uid(); q public.watchlog_crm_outbox;
 company text; email text; industry text; summary text; payload jsonb; next_revision bigint;
BEGIN
 IF t IS NULL OR u IS NULL OR NOT EXISTS(SELECT FROM public.memberships m WHERE m.tenant_id=t AND m.user_id=u AND m.role='owner') THEN
  RAISE EXCEPTION 'Owner access required' USING ERRCODE='42501';
 END IF;
 IF p_expected_revision IS NULL OR p_expected_revision<0 OR p_share IS NULL THEN RAISE EXCEPTION 'Invalid sharing preference' USING ERRCODE='22023';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('watchlog-crm:'||t::text,0));
 SELECT * INTO q FROM public.watchlog_crm_outbox WHERE tenant_id=t FOR UPDATE;
 IF coalesce(q.revision,0)<>p_expected_revision THEN RAISE EXCEPTION 'Sharing preference changed. Refresh first.' USING ERRCODE='40001';END IF;
 next_revision:=p_expected_revision+1;
 IF next_revision>9007199254740991 THEN RAISE EXCEPTION 'Invalid revision' USING ERRCODE='22023';END IF;
 IF p_share THEN
  SELECT nullif(btrim(x.name),'') INTO company FROM public.tenants x WHERE x.id=t AND x.account_status='active';
  SELECT nullif(lower(btrim(x.email)),'') INTO email FROM auth.users x WHERE x.id=u AND x.email_confirmed_at IS NOT NULL AND x.deleted_at IS NULL AND (x.banned_until IS NULL OR x.banned_until<now());
  IF company IS NULL OR char_length(company)>180 OR email IS NULL OR char_length(email)>180 OR email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
   RAISE EXCEPTION 'A company and confirmed account contact are required' USING ERRCODE='22023';
  END IF;
  summary:=nullif(btrim(p_approved_requirements),'');
  IF char_length(summary)>1200 THEN RAISE EXCEPTION 'Summary too long' USING ERRCODE='22023';END IF;
  IF p_site_id IS NOT NULL THEN
   SELECT b.site_type INTO industry FROM public.site_business_context b JOIN public.sites s ON s.id=b.site_id AND s.tenant_id=b.tenant_id
    WHERE b.site_id=p_site_id AND b.tenant_id=t AND b.discovery_profile->>'source'='customer_confirmed';
   IF industry IS NULL OR industry NOT IN ('office','school','restaurant','retail','factory','warehouse','clinic','other') THEN RAISE EXCEPTION 'Confirm this site business profile first' USING ERRCODE='22023';END IF;
  ELSIF summary IS NOT NULL THEN
   RAISE EXCEPTION 'An approved business profile is required for the summary' USING ERRCODE='22023';
  END IF;
  payload:=jsonb_build_object('tenant_id',t,'revision',next_revision,'company_name',company,'email',email,'contact_name',null,'phone',null,'industry',industry,'approved_requirements',summary);
 ELSE
  IF p_site_id IS NOT NULL OR p_approved_requirements IS NOT NULL THEN RAISE EXCEPTION 'Do not include details when stopping sharing' USING ERRCODE='22023';END IF;
  payload:=NULL;
 END IF;
 INSERT INTO public.watchlog_crm_outbox(tenant_id,revision,sharing,approved_by,payload,status)
 VALUES(t,next_revision,p_share,u,payload,CASE WHEN p_share THEN 'pending' ELSE 'disabled' END)
 ON CONFLICT(tenant_id) DO UPDATE SET revision=excluded.revision,sharing=excluded.sharing,approved_by=excluded.approved_by,approved_at=now(),payload=excluded.payload,status=excluded.status,attempts=0,next_attempt_at=now(),lease_id=NULL,lease_until=NULL,updated_at=now();
 RETURN public.wl_my_crm_share_status();
END $$;
REVOKE ALL ON FUNCTION public.wl_set_my_crm_share(bigint,boolean,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_set_my_crm_share(bigint,boolean,uuid,text) TO authenticated;

-- Preserve the existing bootstrap transaction; sharing is only an explicit opt-in.
CREATE FUNCTION public.wl_bootstrap_tenant_with_crm(p_company text,p_site_name text,p_timezone text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result:=public.wl_bootstrap_tenant(p_company,p_site_name,p_timezone);
 IF coalesce((result->>'existing')::boolean,true)=false THEN
  PERFORM public.wl_set_my_crm_share(0,true,NULL,NULL);
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_bootstrap_tenant_with_crm(text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_bootstrap_tenant_with_crm(text,text,text) TO authenticated;

CREATE FUNCTION public.wl_crm_claim_one()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q public.watchlog_crm_outbox; result jsonb;
BEGIN
 SELECT o.* INTO q FROM public.watchlog_crm_outbox o
 JOIN public.tenants t ON t.id=o.tenant_id AND t.account_status='active'
 JOIN public.memberships m ON m.tenant_id=o.tenant_id AND m.user_id=o.approved_by AND m.role='owner'
 JOIN auth.users u ON u.id=m.user_id AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<now()) AND lower(btrim(u.email))=o.payload->>'email'
 WHERE o.sharing AND o.attempts<10 AND o.next_attempt_at<=now()
  AND (o.status IN ('pending','retry') OR (o.status='sending' AND o.lease_until<now()))
 ORDER BY o.next_attempt_at,o.tenant_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL;END IF;
 UPDATE public.watchlog_crm_outbox o SET status='sending',attempts=o.attempts+1,lease_id=gen_random_uuid(),lease_until=now()+interval '2 minutes',updated_at=now()
 WHERE o.tenant_id=q.tenant_id RETURNING jsonb_build_object('tenant_id',o.tenant_id,'revision',o.revision,'lease_id',o.lease_id,'payload',o.payload) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wl_crm_claim_one() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_crm_claim_one() TO service_role;

CREATE FUNCTION public.wl_crm_finish(p_tenant_id uuid,p_revision bigint,p_lease_id uuid,p_outcome text,p_reference uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF p_outcome IS NULL OR p_outcome NOT IN ('synced','retry','blocked') OR (p_outcome='synced' AND p_reference IS NULL) OR (p_outcome<>'synced' AND p_reference IS NOT NULL) THEN RAISE EXCEPTION 'Invalid sync outcome' USING ERRCODE='22023';END IF;
 UPDATE public.watchlog_crm_outbox o SET
 status=CASE WHEN p_outcome='retry' AND o.attempts>=10 THEN 'blocked' ELSE p_outcome END,
 next_attempt_at=now()+make_interval(secs=>least(3600,30*(1<<least(o.attempts,7)))),
 lease_id=NULL,lease_until=NULL,
 remote_reference=CASE WHEN p_outcome='synced' THEN p_reference ELSE o.remote_reference END,
 synced_revision=CASE WHEN p_outcome='synced' THEN p_revision ELSE o.synced_revision END,
 updated_at=now()
 WHERE o.tenant_id=p_tenant_id AND o.revision=p_revision AND o.lease_id=p_lease_id AND o.sharing AND o.status='sending';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.wl_crm_finish(uuid,bigint,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_crm_finish(uuid,bigint,uuid,text,uuid) TO service_role;
