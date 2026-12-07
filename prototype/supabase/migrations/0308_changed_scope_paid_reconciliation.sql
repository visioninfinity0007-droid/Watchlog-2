-- Explicit post-expiry change of paid scope. Keep removed grants expired.
-- Existing same-scope renewal remains compatible through the same guarded implementation.
ALTER TABLE public.site_quote_fulfillments ADD COLUMN scope_changed boolean NOT NULL DEFAULT false;
ALTER TABLE public.site_quote_fulfillments ADD CONSTRAINT wl_changed_scope_requires_previous CHECK(NOT scope_changed OR (renewal_of IS NOT NULL AND continuity_anchor IS NULL));

create or replace function public.wl_quote_fulfillment_projection(f public.site_quote_fulfillments)
returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('quote_id',f.quote_id,'site_id',f.site_id,'renewal_of',f.renewal_of,'scope_changed',f.scope_changed,'separate_period',f.continuity_anchor IS NOT NULL,'starts_at',f.starts_at,'ends_at',f.ends_at,
 'state',case when f.cancelled_at is not null then 'cancelled' when f.ends_at<=now() then 'expired'
 when f.starts_at>now() then 'scheduled' else 'authorized' end)
$$;
revoke all on function public.wl_quote_fulfillment_projection(public.site_quote_fulfillments) from public,anon,authenticated,service_role;

create function public.wl_reconcile_quote_successor_internal(p_tenant uuid,p_site uuid,p_quote uuid,p_previous uuid,p_contract bigint,p_invoice bigint,p_payment bigint,p_start date,p_ref text,p_reason text,p_changed boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare previous public.site_quote_fulfillments; prior_quote public.site_service_quotes; anchor public.site_quote_fulfillments; separate_term boolean; same_scope boolean;
 q public.site_service_quotes; f public.site_quote_fulfillments; i public.commercial_invoices;
 c public.commercial_contracts; p public.commercial_manual_payments; item jsonb;
 tz text; today_local date; end_day date; starts timestamptz; ends timestamptz; grant_ref text; checked jsonb;
begin
 perform public.wl_platform_require(array['platform_owner']);
 select coalesce(nullif(timezone,''),'UTC') into tz from public.sites where id=p_site and tenant_id=p_tenant for update;
 if not found then raise exception 'Site unavailable' using errcode='42501';end if;
 if p_start is null or not isfinite(p_start) or length(btrim(coalesce(p_ref,''))) not between 4 and 200
 or length(btrim(coalesce(p_reason,''))) not between 4 and 500 then
 raise exception 'Verified approval reference and reason required' using errcode='22023';end if;
 select * into q from public.site_service_quotes where id=p_quote and tenant_id=p_tenant and site_id=p_site;
 if not found then raise exception 'Proposal unavailable' using errcode='42501';end if;
 select * into f from public.site_quote_fulfillments where quote_id=q.id;
 if found then
  if f.scope_changed is distinct from p_changed or f.renewal_of is distinct from p_previous or f.contract_id is distinct from p_contract or f.invoice_id is distinct from p_invoice or f.payment_id is distinct from p_payment
  or (f.starts_at at time zone tz)::date is distinct from p_start or f.approval_ref<>btrim(p_ref) then
   raise exception 'Proposal already fulfilled under different evidence' using errcode='23505';end if;
  return public.wl_quote_fulfillment_projection(f);
 end if;
 select * into previous from public.site_quote_fulfillments where quote_id=p_previous and tenant_id=p_tenant and site_id=p_site for update;
 if not found or previous.cancelled_at is not null or p_previous=q.id then
  raise exception 'Non-cancelled paid predecessor required' using errcode='55000';end if;
 if exists(select 1 from public.site_quote_fulfillments where renewal_of=p_previous) then
  raise exception 'Previous authorization already renewed' using errcode='23505';end if;
 select * into prior_quote from public.site_service_quotes where id=p_previous and tenant_id=p_tenant and site_id=p_site;
 if not found then raise exception 'Previous quote unavailable' using errcode='55000';end if;
 same_scope:=q.camera_ids @> prior_quote.camera_ids AND prior_quote.camera_ids @> q.camera_ids
 AND jsonb_array_length(q.features)=jsonb_array_length(prior_quote.features)
 AND NOT exists(select 1 from jsonb_array_elements(q.features) x where not exists(
  select 1 from jsonb_array_elements(prior_quote.features) y where x->>'camera_id'=y->>'camera_id' and x->>'feature_key'=y->>'feature_key'));
 if p_changed is null or same_scope is distinct from (NOT p_changed) then
  raise exception 'Select the correct unchanged or changed scope workflow' using errcode='55000';end if;
 if p_changed AND (previous.ends_at>now() OR previous.continuity_anchor IS NOT NULL) THEN
  raise exception 'Changed scope requires an expired directly recorded predecessor' using errcode='55000';end if;
 if q.state<>'accepted' or q.monthly_minor<=0 or jsonb_array_length(q.features)=0 then
 raise exception 'Accepted positive-value feature proposal required' using errcode='55000';end if;
 if not exists(select 1 from public.tenants where id=p_tenant and account_status='active') or
 not exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) then
 raise exception 'Active account and reconciled site enrollment required' using errcode='55000';end if;
 today_local:=(now() at time zone tz)::date;
 separate_term:=previous.ends_at>now() OR previous.continuity_anchor IS NOT NULL;
 SELECT * INTO anchor FROM public.site_quote_fulfillments WHERE quote_id=coalesce(previous.continuity_anchor,previous.quote_id)
  AND tenant_id=p_tenant AND site_id=p_site;
 IF NOT FOUND THEN RAISE EXCEPTION 'Previous grant anchor unavailable' USING errcode='55000';END IF;

 end_day:=(p_start+interval '1 month')::date;
 if p_start<today_local or p_start>today_local+30 then raise exception 'Choose current or next 30 local dates' using errcode='22023';end if;
 starts:=greatest(now(),p_start::timestamp at time zone tz);
 IF previous.ends_at>now() AND (p_start::timestamp at time zone tz) IS DISTINCT FROM previous.ends_at THEN
  RAISE EXCEPTION 'Advance renewal must begin exactly at current paid term end' USING errcode='55000';END IF;
 IF starts<previous.ends_at THEN RAISE EXCEPTION 'Renewal cannot overlap previous term' USING errcode='55000';END IF;

 ends:=end_day::timestamp at time zone tz;
 -- Lock evidence in a consistent order; payment references must not be ambiguous.
 select * into c from public.commercial_contracts where id=p_contract and tenant_id=p_tenant for update;
 if not found or c.status<>'signed' or c.signed_at is null or c.currency<>q.currency or c.starts_on is null
 or c.starts_on>p_start or c.ends_on is null or c.ends_on<end_day-1
 or c.value_minor is null or c.value_minor<q.monthly_minor then
 raise exception 'Signed agreement covering the proposed period required' using errcode='55000';end if;
 select * into i from public.commercial_invoices where id=p_invoice and tenant_id=p_tenant for update;
 if not found or i.status<>'paid' or i.paid_at is null or i.currency<>q.currency
 or i.subtotal_minor<>q.monthly_minor or i.total_minor<>i.subtotal_minor+i.tax_minor then
 raise exception 'Matching paid invoice required' using errcode='55000';end if;
 -- Serialize against legacy payment inserts while checking uniqueness and exact settlement.
 lock table public.commercial_manual_payments in share row exclusive mode;
 select * into p from public.commercial_manual_payments where id=p_payment and tenant_id=p_tenant and invoice_id=i.id;
 if not found or p.currency<>i.currency or p.amount_minor<>i.total_minor or p.received_at>now()
 or length(btrim(coalesce(p.reference,'')))<4 or p.received_at<q.created_at
 or (select count(*) from public.commercial_manual_payments m where m.invoice_id=i.id)<>1
 or (select count(*) from public.commercial_manual_payments m where lower(btrim(m.reference))=lower(btrim(p.reference)))<>1 then
 raise exception 'One exact, uniquely referenced recorded settlement required' using errcode='55000';end if;
 if exists(select 1 from public.site_quote_fulfillments x where x.invoice_id=i.id or x.payment_id=p.id) then
 raise exception 'Settlement already allocated' using errcode='23505';end if;
 checked:=public.wl_quote_validate(p_tenant,p_site,q.camera_ids,q.features,q.base_rate_minor);
 if (checked->>'monthly_minor')::bigint<>q.monthly_minor then raise exception 'Proposal amount changed' using errcode='55000';end if;
 -- For changed scope, validate even the removed features; never silently override a changed predecessor.
 IF p_changed THEN
  FOR item IN SELECT value FROM jsonb_array_elements(prior_quote.features) LOOP
   PERFORM 1 FROM public.camera_feature_entitlements e WHERE e.camera_id=(item->>'camera_id')::uuid
    AND e.feature_key=item->>'feature_key' AND e.source='purchase' AND e.enabled
    AND e.authorization_ref='quote:'||previous.quote_id::text AND e.starts_at=previous.starts_at AND e.ends_at=previous.ends_at
    AND e.ends_at<=now() FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Previous grant changed; separate reconciliation required' USING errcode='55000';END IF;
  END LOOP;
 END IF;
 for item in select value from jsonb_array_elements(q.features) loop
  if not exists(select 1 from public.cameras cam where cam.id=(item->>'camera_id')::uuid and cam.site_id=p_site
   and cam.tenant_id=p_tenant and coalesce(cam.is_canonical,true) and cam.is_configured and cam.analytics_enabled) then
   raise exception 'Selected analytics camera is not configured' using errcode='55000';end if;
  IF p_changed AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(prior_quote.features) x
   WHERE x->>'camera_id'=item->>'camera_id' AND x->>'feature_key'=item->>'feature_key') THEN
   IF EXISTS(SELECT 1 FROM public.wl_camera_feature_periods e WHERE e.camera_id=(item->>'camera_id')::uuid AND e.feature_key=item->>'feature_key') THEN
    RAISE EXCEPTION 'New feature has a previous authorization; reconcile separately' USING errcode='55000';END IF;
  ELSE
  -- Each current row must still be the exact expired purchase grant; no override, revocation, or scope replacement.
  perform 1 from public.camera_feature_entitlements e where e.camera_id=(item->>'camera_id')::uuid
   and e.feature_key=item->>'feature_key' and e.source='purchase' and (e.enabled OR (previous.continuity_anchor IS NOT NULL AND anchor.cancelled_at IS NOT NULL))
   and e.authorization_ref='quote:'||anchor.quote_id::text and e.starts_at=anchor.starts_at and e.ends_at=anchor.ends_at for update;
  if not found then raise exception 'Previous grant changed; separate reconciliation required' using errcode='55000';end if;
  END IF;
 end loop;
 insert into public.site_quote_fulfillments(quote_id,tenant_id,site_id,contract_id,invoice_id,payment_id,starts_at,ends_at,approval_ref,approved_by,renewal_of,continuity_anchor,scope_changed)
 values(q.id,p_tenant,p_site,c.id,i.id,p.id,starts,ends,btrim(p_ref),auth.uid(),p_previous,case when separate_term then anchor.quote_id else null end,p_changed) returning * into f;
 IF separate_term THEN
  perform public.wl_analytics_bump_site(p_site);
 ELSE
 grant_ref:='quote:'||q.id::text;
 for item in select value from jsonb_array_elements(q.features) loop
  perform public.wl_platform_set_camera_feature(p_tenant,p_site,(item->>'camera_id')::uuid,item->>'feature_key',
   starts,ends,true,'purchase',grant_ref,p_reason);
 end loop;
 END IF;
 perform public.wl_platform_write_audit(p_tenant,case when p_changed then 'site_quote_scope_reconciled' else 'site_quote_renewed' end,p_reason,null,to_jsonb(f));
 return public.wl_quote_fulfillment_projection(f);
end $$;
REVOKE ALL ON FUNCTION public.wl_reconcile_quote_successor_internal(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE OR REPLACE FUNCTION public.wl_platform_renew_site_quote(p_tenant uuid,p_site uuid,p_quote uuid,p_previous uuid,p_contract bigint,p_invoice bigint,p_payment bigint,p_start date,p_ref text,p_reason text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT public.wl_reconcile_quote_successor_internal(p_tenant,p_site,p_quote,p_previous,p_contract,p_invoice,p_payment,p_start,p_ref,p_reason,false)
$$;
REVOKE ALL ON FUNCTION public.wl_platform_renew_site_quote(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_platform_renew_site_quote(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) TO authenticated;
CREATE FUNCTION public.wl_platform_reconcile_changed_quote(p_tenant uuid,p_site uuid,p_quote uuid,p_previous uuid,p_contract bigint,p_invoice bigint,p_payment bigint,p_start date,p_ref text,p_reason text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT public.wl_reconcile_quote_successor_internal(p_tenant,p_site,p_quote,p_previous,p_contract,p_invoice,p_payment,p_start,p_ref,p_reason,true)
$$;
REVOKE ALL ON FUNCTION public.wl_platform_reconcile_changed_quote(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_platform_reconcile_changed_quote(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) TO authenticated;
