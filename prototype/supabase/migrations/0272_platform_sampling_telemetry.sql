-- WL-25: selected-site, read-only platform sampling telemetry.
-- Do not broaden the tenant membership gate in 0165 or expose raw runtime details.
create function public.wl_platform_sampling_telemetry(p_tenant_id uuid,p_site_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_rows jsonb;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
  if not exists(select 1 from public.sites where id=p_site_id and tenant_id=p_tenant_id) then
    raise exception 'Site access denied' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.agent_id,x.recorder_id),'[]'::jsonb)
  into v_rows from (
    select r.agent_id,r.recorder_id,r.reported_at,
      case when r.reported_at < now()-interval '180 seconds' then 'stale'
        when r.detail->'sampling'->>'schema' is distinct from 'sampling_window_v1' then 'unavailable'
        when r.detail->'sampling'->>'state' = 'stale' then 'stale'
        when r.detail->'sampling'->>'state' = 'local_only' then 'local_only'
        else 'unavailable' end as state,
      case when r.reported_at >= now()-interval '180 seconds'
        and r.detail->'sampling'->>'schema' = 'sampling_window_v1'
        and r.detail->'sampling'->>'state' = 'local_only'
        then r.detail->'sampling' else null end as sampling
    from public.agent_runtime_recorders r
    where r.site_id=p_site_id and r.tenant_id=p_tenant_id
    order by r.agent_id,r.recorder_id limit 101
  ) x;
  return jsonb_build_object('tenant_id',p_tenant_id,'site_id',p_site_id,
    'server_time',now(),'truncated',jsonb_array_length(v_rows)>100,
    'recorders',case when jsonb_array_length(v_rows)>100 then v_rows-100 else v_rows end);
end $$;
revoke all on function public.wl_platform_sampling_telemetry(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_sampling_telemetry(uuid,uuid) to authenticated;
