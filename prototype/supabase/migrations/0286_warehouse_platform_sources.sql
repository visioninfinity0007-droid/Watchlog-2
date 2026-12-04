-- WL-30: scoped platform source inventory, disabled staging and explicit pause.
-- No activation or provider transport in this workspace.
create function public.wl_platform_warehouse_sources(p_tenant_id uuid,p_site_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare profile text; rows jsonb;
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin']);
 select site_type::text into profile from public.sites where id=p_site_id and tenant_id=p_tenant_id;
 if not found then raise exception 'Warehouse site scope denied' using errcode='42501';end if;
 if (select count(*) from public.warehouse_integrations where site_id=p_site_id and tenant_id=p_tenant_id)>100 then
  raise exception 'Source inventory exceeds supported limit' using errcode='22023';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'provider_ref',provider_ref,'enabled',enabled,'state',state,'last_success',last_success) order by created_at,id),'[]'::jsonb)
 into rows from public.warehouse_integrations where site_id=p_site_id and tenant_id=p_tenant_id;
 return jsonb_build_object('tenant_id',p_tenant_id,'site_id',p_site_id,'site_type',profile,'sources',rows);
end $$;

create function public.wl_platform_warehouse_stage(p_tenant_id uuid,p_site_id uuid,p_provider text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare profile text;
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin']);
 select site_type::text into profile from public.sites where id=p_site_id and tenant_id=p_tenant_id for update;
 if not found then raise exception 'Warehouse site scope denied' using errcode='42501';end if;
 if coalesce(profile,'') not in ('warehouse','dark_store') then raise exception 'Warehouse or dark-store profile required' using errcode='22023';end if;
 if exists(select 1 from public.warehouse_integrations where site_id=p_site_id and tenant_id=p_tenant_id and provider_ref=p_provider) then
  raise exception 'Source already exists; refresh inventory' using errcode='23505';end if;
 if (select count(*) from public.warehouse_integrations where site_id=p_site_id and tenant_id=p_tenant_id)>=100 then
  raise exception 'Source limit reached' using errcode='22023';end if;
 return public.wl_platform_warehouse_configure(p_site_id,p_provider,false,p_reason);
end $$;

create function public.wl_platform_warehouse_pause(p_tenant_id uuid,p_site_id uuid,p_integration uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.warehouse_integrations; previous jsonb;
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin']);
 perform 1 from public.sites where id=p_site_id and tenant_id=p_tenant_id for update;
 if not found then raise exception 'Warehouse site scope denied' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then raise exception 'Audit reason required' using errcode='22023';end if;
 select * into i from public.warehouse_integrations where id=p_integration and site_id=p_site_id and tenant_id=p_tenant_id for update;
 if not found then raise exception 'Warehouse source scope denied' using errcode='42501';end if;
 if not i.enabled then raise exception 'Source already disabled; refresh inventory' using errcode='40001';end if;
 previous:=jsonb_build_object('id',i.id,'site_id',i.site_id,'enabled',i.enabled,'state',i.state);
 update public.warehouse_integrations set enabled=false,lease_token=null,lease_until=null,retry_at=null where id=i.id returning * into i;
 perform public.wl_platform_write_audit(p_tenant_id,'warehouse_integration_pause',p_reason,previous,jsonb_build_object('id',i.id,'site_id',i.site_id,'enabled',i.enabled,'state',i.state));
 return jsonb_build_object('id',i.id,'tenant_id',i.tenant_id,'site_id',i.site_id,'enabled',i.enabled);
end $$;
revoke all on function public.wl_platform_warehouse_sources(uuid,uuid),public.wl_platform_warehouse_stage(uuid,uuid,text,text),public.wl_platform_warehouse_pause(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_warehouse_sources(uuid,uuid),public.wl_platform_warehouse_stage(uuid,uuid,text,text),public.wl_platform_warehouse_pause(uuid,uuid,uuid,text) to authenticated;
