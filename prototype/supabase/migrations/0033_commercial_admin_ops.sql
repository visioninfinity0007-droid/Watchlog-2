-- =====================================================================
-- 0033 - Complete platform commercial operations
-- =====================================================================

create or replace function public.wl_platform_invoices(
  p_tenant_id uuid default null,
  p_status text default null,
  p_limit int default 250
) returns jsonb
language plpgsql stable security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner','platform_admin','platform_support']);
        v_limit int:=least(greatest(coalesce(p_limit,250),1),500);
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',i.id,'tenant_id',i.tenant_id,'tenant',t.name,'invoice_number',i.invoice_number,
    'status',i.status,'issue_date',i.issue_date,'due_date',i.due_date,'paid_at',i.paid_at,
    'currency',i.currency,'subtotal_minor',i.subtotal_minor,'tax_minor',i.tax_minor,
    'total_minor',i.total_minor,'plan',i.plan,'line_items',i.line_items,'document_id',i.document_id,
    'notes',i.notes,'created_at',i.created_at) order by i.created_at desc)
    from (select * from invoices where (p_tenant_id is null or tenant_id=p_tenant_id)
      and (p_status is null or p_status='' or status=p_status) order by created_at desc limit v_limit) i
    join tenants t on t.id=i.tenant_id),'[]'::jsonb);
end $$;

create or replace function public.wl_platform_contracts(
  p_tenant_id uuid default null,
  p_status text default null,
  p_limit int default 250
) returns jsonb
language plpgsql stable security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner','platform_admin','platform_support']);
        v_limit int:=least(greatest(coalesce(p_limit,250),1),500);
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',c.id,'tenant_id',c.tenant_id,'tenant',t.name,'contract_number',c.contract_number,
    'contract_type',c.contract_type,'terms_version',c.terms_version,'plan',c.plan,'status',c.status,
    'effective_date',c.effective_date,'accepted_at',c.accepted_at,'legal_name_snapshot',c.legal_name_snapshot,
    'document_id',c.document_id,'created_at',c.created_at) order by c.created_at desc)
    from (select * from contracts where (p_tenant_id is null or tenant_id=p_tenant_id)
      and (p_status is null or p_status='' or status=p_status) order by created_at desc limit v_limit) c
    join tenants t on t.id=c.tenant_id),'[]'::jsonb);
end $$;

create or replace function public.wl_platform_supersede_contract(p_contract_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner']); c contracts;
begin
  select * into c from contracts where id=p_contract_id;
  if c.id is null then raise exception 'contract not found'; end if;
  if c.status not in ('accepted','draft') then
    return jsonb_build_object('ok',true,'contract_number',c.contract_number,'status',c.status,'changed',false);
  end if;
  update contracts set status='superseded' where id=c.id;
  perform wl_platform_write_audit(c.tenant_id,'supersede_contract',p_reason,to_jsonb(c),
    (select to_jsonb(x) from contracts x where x.id=c.id));
  return jsonb_build_object('ok',true,'contract_number',c.contract_number,'status','superseded','changed',true);
end $$;

revoke all on function public.wl_platform_invoices(uuid,text,int) from public,anon;
revoke all on function public.wl_platform_contracts(uuid,text,int) from public,anon;
revoke all on function public.wl_platform_supersede_contract(uuid,text) from public,anon;
grant execute on function public.wl_platform_invoices(uuid,text,int) to authenticated;
grant execute on function public.wl_platform_contracts(uuid,text,int) to authenticated;
grant execute on function public.wl_platform_supersede_contract(uuid,text) to authenticated;
