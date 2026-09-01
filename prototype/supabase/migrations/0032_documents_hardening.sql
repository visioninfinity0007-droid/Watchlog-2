-- =====================================================================
-- 0032 - Document/commercial hardening
-- =====================================================================

create extension if not exists pgcrypto;

-- One accepted record for a tenant/plan/terms version. Repeated clicks should
-- return the same commercial fact instead of generating duplicate agreements.
create unique index if not exists contracts_accept_once
  on public.contracts(tenant_id, contract_type, terms_version, coalesce(plan,''))
  where status='accepted';

create or replace function public.wl_accept_service_agreement(
  p_plan text,
  p_acknowledge boolean
) returns jsonb
language plpgsql security definer set search_path=public
as $$
declare v_tenant uuid:=wl_require_role(array['owner']); p commercial_profiles;
        v_number text; v_id uuid; v_terms text:='2026-09-01'; existing contracts;
begin
  if not coalesce(p_acknowledge,false) then raise exception 'agreement acknowledgement is required'; end if;
  if p_plan not in ('starter','growth','enterprise') then raise exception 'invalid plan'; end if;
  select * into p from commercial_profiles where tenant_id=v_tenant;
  if p.tenant_id is null then raise exception 'complete billing/company details before accepting the agreement'; end if;

  select * into existing from contracts where tenant_id=v_tenant
    and contract_type='saas_service_agreement' and terms_version=v_terms and plan=p_plan and status='accepted';
  if existing.id is not null then
    return jsonb_build_object('ok',true,'id',existing.id,'contract_number',existing.contract_number,
                              'status','accepted','terms_version',existing.terms_version,'idempotent',true);
  end if;

  v_number:=format('WL-SA-%s-%s',to_char(current_date,'YYYY'),lpad(nextval('contract_number_seq')::text,6,'0'));
  insert into contracts(tenant_id,contract_number,contract_type,terms_version,plan,status,
                        accepted_by,accepted_at,legal_name_snapshot,commercial_snapshot,created_by)
  values(v_tenant,v_number,'saas_service_agreement',v_terms,p_plan,'accepted',auth.uid(),now(),p.legal_name,
         jsonb_build_object('legal_name',p.legal_name,'billing_email',p.billing_email,
           'billing_address',p.billing_address,'tax_id',p.tax_id,'contact_name',p.contact_name,
           'plan',p_plan,'terms_version',v_terms),auth.uid())
  returning id into v_id;
  return jsonb_build_object('ok',true,'id',v_id,'contract_number',v_number,
                            'status','accepted','terms_version',v_terms,'idempotent',false);
end $$;
revoke all on function public.wl_accept_service_agreement(text,boolean) from public,anon;
grant execute on function public.wl_accept_service_agreement(text,boolean) to authenticated;

-- Ensure automatic invoice creation also works if a transaction record is
-- inserted before the provider later flips it from pending to succeeded.
create or replace function public.wl_invoice_from_payment_update_trigger()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
  if old.status is distinct from new.status and new.status='succeeded' then
    perform public.wl_create_invoice_for_transaction(new.id);
  end if;
  return new;
end $$;

drop trigger if exists trg_invoice_from_payment_update on public.payment_transactions;
create trigger trg_invoice_from_payment_update
after update of status on public.payment_transactions
for each row execute function public.wl_invoice_from_payment_update_trigger();

-- Existing successful transactions are backfilled idempotently.
do $$ declare r record; begin
  for r in select id from payment_transactions p where p.status='succeeded'
           and not exists(select 1 from invoices i where i.payment_transaction_id=p.id)
           order by p.created_at loop
    perform public.wl_create_invoice_for_transaction(r.id);
  end loop;
end $$;
