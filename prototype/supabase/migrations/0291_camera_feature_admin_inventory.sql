-- Explicit commercial inventory; separate configured rules from purchased grants.
create function public.wl_platform_camera_features(p_tenant uuid,p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare managed boolean;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
  if not exists(select 1 from public.sites where id=p_site and tenant_id=p_tenant) then
    raise exception 'site unavailable' using errcode='42501'; end if;
  select exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) into managed;
  return jsonb_build_object('tenant_id',p_tenant,'site_id',p_site,'managed',managed,
    'cameras',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'channel',c.channel,
      'analytics_enabled',c.analytics_enabled,'configured',c.is_configured) order by c.channel,c.id)
      from public.cameras c where c.tenant_id=p_tenant and c.site_id=p_site and coalesce(c.is_canonical,true)),'[]'::jsonb),
    'features',coalesce((select jsonb_agg(to_jsonb(e)||jsonb_build_object('effective',
      e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at)) order by e.camera_id,e.feature_key)
      from public.camera_feature_entitlements e join public.cameras c on c.id=e.camera_id
      where c.tenant_id=p_tenant and c.site_id=p_site),'[]'::jsonb),
    'unreconciled',coalesce((select jsonb_agg(jsonb_build_object('rule_id',r.id,'camera_id',r.camera_id,
      'feature_key',r.analytic_key,'name',r.name) order by r.camera_id,r.id)
      from public.monitoring_rules r where r.tenant_id=p_tenant and r.site_id=p_site and r.enabled and r.rule_type<>'health'
      and not exists(select 1 from public.camera_feature_entitlements e where e.camera_id=r.camera_id
        and e.feature_key=r.analytic_key and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at))),'[]'::jsonb));
end $$;
revoke all on function public.wl_platform_camera_features(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_camera_features(uuid,uuid) to authenticated;
