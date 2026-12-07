-- First-period fulfillment against an explicitly reconciled, recorded manual payment.
-- No provider charge, invoice creation, subscription write, or implicit site enrollment.
create table public.site_quote_fulfillments (
 quote_id uuid primary key references public.site_service_quotes(id) on delete cascade,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 contract_id bigint not null references public.commercial_contracts(id) on delete restrict,
 invoice_id bigint not null unique references public.commercial_invoices(id) on delete restrict,
 payment_id bigint not null unique references public.commercial_manual_payments(id) on delete restrict,
 starts_at timestamptz not null,
 ends_at timestamptz not null,
 approval_ref text not null,
 approved_by uuid references auth.users(id) on delete set null,
 approved_at timestamptz not null default now(),
 cancelled_at timestamptz,
 cancel_reason text,
 check(ends_at>starts_at)
);
alter table public.site_quote_fulfillments enable row level security;
revoke all on public.site_quote_fulfillments from public,anon,authenticated,service_role;

-- Read receipt is not proof that a camera is online or an analytics rule is running.
create function public.wl_quote_fulfillment_projection(f public.site_quote_fulfillments)
returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('quote_id',f.quote_id,'site_id',f.site_id,'starts_at',f.starts_at,'ends_at',f.ends_at,
 'state',case when f.cancelled_at is not null then 'cancelled' when f.ends_at<=now() then 'expired'
 when f.starts_at>now() then 'scheduled' else 'authorized' end)
$$;
revoke all on function public.wl_quote_fulfillment_projection(public.site_quote_fulfillments) from public,anon,authenticated,service_role;

create function public.wl_platform_fulfill_site_quote(p_tenant uuid,p_site uuid,p_quote uuid,p_contract bigint,p_invoice bigint,p_payment bigint,p_start date,p_ref text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare q public.site_service_quotes; f public.site_quote_fulfillments; i public.commercial_invoices;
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
  if f.contract_id is distinct from p_contract or f.invoice_id is distinct from p_invoice or f.payment_id is distinct from p_payment
  or (f.starts_at at time zone tz)::date is distinct from p_start or f.approval_ref<>btrim(p_ref) then
   raise exception 'Proposal already fulfilled under different evidence' using errcode='23505';end if;
  return public.wl_quote_fulfillment_projection(f);
 end if;
 if q.state<>'accepted' or q.monthly_minor<=0 or jsonb_array_length(q.features)=0 then
 raise exception 'Accepted positive-value feature proposal required' using errcode='55000';end if;
 if not exists(select 1 from public.tenants where id=p_tenant and account_status='active') or
 not exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) then
 raise exception 'Active account and reconciled site enrollment required' using errcode='55000';end if;
 today_local:=(now() at time zone tz)::date;
 end_day:=(p_start+interval '1 month')::date;
 if p_start<today_local or p_start>today_local+30 then raise exception 'Choose current or next 30 local dates' using errcode='22023';end if;
 starts:=greatest(now(),p_start::timestamp at time zone tz);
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
 for item in select value from jsonb_array_elements(q.features) loop
  if not exists(select 1 from public.cameras cam where cam.id=(item->>'camera_id')::uuid and cam.site_id=p_site
   and cam.tenant_id=p_tenant and coalesce(cam.is_canonical,true) and cam.is_configured and cam.analytics_enabled) then
   raise exception 'Selected analytics camera is not configured' using errcode='55000';end if;
  -- Never replace a prior authorization, even an expired one. Renewal is a separate workflow.
  if exists(select 1 from public.camera_feature_entitlements e where e.camera_id=(item->>'camera_id')::uuid and e.feature_key=item->>'feature_key') then
   raise exception 'Existing feature authorization requires separate reconciliation' using errcode='55000';end if;
 end loop;
 insert into public.site_quote_fulfillments(quote_id,tenant_id,site_id,contract_id,invoice_id,payment_id,starts_at,ends_at,approval_ref,approved_by)
 values(q.id,p_tenant,p_site,c.id,i.id,p.id,starts,ends,btrim(p_ref),auth.uid()) returning * into f;
 grant_ref:='quote:'||q.id::text;
 for item in select value from jsonb_array_elements(q.features) loop
  perform public.wl_platform_set_camera_feature(p_tenant,p_site,(item->>'camera_id')::uuid,item->>'feature_key',
   starts,ends,true,'purchase',grant_ref,p_reason);
 end loop;
 perform public.wl_platform_write_audit(p_tenant,'site_quote_fulfilled',p_reason,null,to_jsonb(f));
 return public.wl_quote_fulfillment_projection(f);
end $$;
revoke all on function public.wl_platform_fulfill_site_quote(uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_fulfill_site_quote(uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) to authenticated;

-- Revoke only the grants still owned by the fulfilled proposal. Never modify unrelated authorizations.
create function public.wl_cancel_quote_fulfillment_internal(p_quote uuid,p_reason text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare f public.site_quote_fulfillments;
begin
 update public.site_quote_fulfillments set cancelled_at=now(),cancel_reason=p_reason
 where quote_id=p_quote and cancelled_at is null returning * into f;
 if not found then return;end if;
 update public.camera_feature_entitlements e set enabled=false,updated_at=now()
 from public.cameras c where c.id=e.camera_id and c.site_id=f.site_id and c.tenant_id=f.tenant_id
 and e.source='purchase' and e.authorization_ref='quote:'||f.quote_id::text;
 perform public.wl_analytics_bump_site(f.site_id);
end $$;
revoke all on function public.wl_cancel_quote_fulfillment_internal(uuid,text) from public,anon,authenticated,service_role;

create function public.wl_platform_cancel_site_fulfillment(p_tenant uuid,p_site uuid,p_quote uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare f public.site_quote_fulfillments; before_row jsonb;
begin
 perform public.wl_platform_require(array['platform_owner']);
 perform 1 from public.sites where id=p_site and tenant_id=p_tenant for update;
 if not found then raise exception 'Site unavailable' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 4 and 500 then raise exception 'Reason required' using errcode='22023';end if;
 select * into f from public.site_quote_fulfillments where quote_id=p_quote and site_id=p_site and tenant_id=p_tenant;
 if not found then raise exception 'Fulfillment unavailable' using errcode='42501';end if;
 if f.cancelled_at is null then
  before_row:=to_jsonb(f);
  perform public.wl_cancel_quote_fulfillment_internal(p_quote,btrim(p_reason));
  select * into f from public.site_quote_fulfillments where quote_id=p_quote;
  perform public.wl_platform_write_audit(p_tenant,'site_quote_fulfillment_cancelled',p_reason,before_row,to_jsonb(f));
 end if;
 return public.wl_quote_fulfillment_projection(f);
end $$;
revoke all on function public.wl_platform_cancel_site_fulfillment(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_cancel_site_fulfillment(uuid,uuid,uuid,text) to authenticated;

-- Fail closed on invoice/contract status reversal, without acquiring the site lock in reverse order.
-- A concurrent fulfillment holds the evidence row lock; serialization/deadlock retries cannot partially activate.
create function public.wl_quote_evidence_reversed()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare f record;
begin
 if tg_table_name='commercial_invoices' then
  if new.status='paid' then return new;end if;
  for f in select quote_id from public.site_quote_fulfillments where invoice_id=new.id and cancelled_at is null loop
   perform public.wl_cancel_quote_fulfillment_internal(f.quote_id,'Linked invoice no longer paid');
  end loop;
 else
  if new.status='signed' then return new;end if;
  for f in select quote_id from public.site_quote_fulfillments where contract_id=new.id and cancelled_at is null loop
   perform public.wl_cancel_quote_fulfillment_internal(f.quote_id,'Linked agreement no longer signed');
  end loop;
 end if;
 return new;
end $$;
revoke all on function public.wl_quote_evidence_reversed() from public,anon,authenticated,service_role;
create trigger wl_quote_invoice_reversed after update of status on public.commercial_invoices for each row execute function public.wl_quote_evidence_reversed();
create trigger wl_quote_contract_reversed after update of status on public.commercial_contracts for each row execute function public.wl_quote_evidence_reversed();

-- Extend both existing quote reads with a minimal fulfillment receipt.
create or replace function public.wl_quote_projection(q public.site_service_quotes)
returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('id',q.id,'site_id',q.site_id,'base_rate_minor',q.base_rate_minor,'camera_ids',q.camera_ids,
 'camera_labels',q.camera_labels,'features',q.features,'monthly_minor',q.monthly_minor,'currency',q.currency,'created_at',q.created_at,'expires_at',q.expires_at,
 'state',case when q.state='offered' and q.expires_at<=now() then 'expired' else q.state end,'resolved_at',q.resolved_at,
 'fulfillment',(select public.wl_quote_fulfillment_projection(f) from public.site_quote_fulfillments f where f.quote_id=q.id))
$$;


-- Legacy manual payment entry must not duplicate an already allocated settlement.
-- Historical unrelated records are untouched; exact retries of legacy writes are not silently accepted.
create function public.wl_guard_allocated_quote_payment()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if tg_op in ('UPDATE','DELETE') then
  if exists(select 1 from public.site_quote_fulfillments f where f.payment_id=old.id) then
   raise exception 'Allocated settlement is immutable; cancel fulfillment and reconcile separately' using errcode='55000';end if;
 end if;
 if tg_op<>'DELETE' then
  if exists(select 1 from public.site_quote_fulfillments f join public.commercial_manual_payments p on p.id=f.payment_id
   where f.invoice_id=new.invoice_id or (new.reference is not null and lower(btrim(p.reference))=lower(btrim(new.reference)))) then
   raise exception 'Settlement already allocated to a service proposal' using errcode='23505';end if;
  return new;
 end if;
 return old;
end $$;
revoke all on function public.wl_guard_allocated_quote_payment() from public,anon,authenticated,service_role;
create trigger wl_quote_payment_guard before insert or update or delete on public.commercial_manual_payments for each row execute function public.wl_guard_allocated_quote_payment();

-- An ordinary grant edit cannot silently break an active fulfillment's exact authorization.
create function public.wl_guard_fulfilled_quote_grant()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare f public.site_quote_fulfillments; q public.site_service_quotes;
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.site_quote_fulfillments x where old.authorization_ref='quote:'||x.quote_id::text
    and old.source='purchase' and x.cancelled_at is null and x.ends_at>now()) then
   raise exception 'Cancel or reconcile the fulfilled proposal before changing its grant' using errcode='55000';end if;
 end if;
 if new.authorization_ref like 'quote:%' and new.source='purchase' then
  select * into f from public.site_quote_fulfillments x where new.authorization_ref='quote:'||x.quote_id::text;
  if not found then raise exception 'Unknown quote authorization' using errcode='55000';end if;
  select * into q from public.site_service_quotes where id=f.quote_id;
  if not exists(select 1 from jsonb_array_elements(q.features) i where (i->>'camera_id')::uuid=new.camera_id and i->>'feature_key'=new.feature_key)
   or new.starts_at<>f.starts_at or new.ends_at is distinct from f.ends_at or (new.enabled and (f.cancelled_at is not null or f.ends_at<=now())) then
   raise exception 'Grant does not match fulfilled scope' using errcode='55000';end if;
 end if;
 return new;
end $$;
revoke all on function public.wl_guard_fulfilled_quote_grant() from public,anon,authenticated,service_role;
create trigger wl_fulfilled_quote_grant_guard before insert or update on public.camera_feature_entitlements for each row execute function public.wl_guard_fulfilled_quote_grant();
