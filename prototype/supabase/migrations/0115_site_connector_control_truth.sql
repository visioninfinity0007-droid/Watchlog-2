-- =====================================================================
-- 0115 — Connectivity-first Site Connector control/evidence truth.
--
-- Separates Site Control execution from the legacy/local Analytics runtime.
-- The new Site Connector advertises site_control_runtime without pretending
-- to execute operations_runtime / local AI. It also adds two bounded,
-- read-only evidence diagnostics used for field acceptance.
-- =====================================================================

-- 1) Extend the canonical runtime capability vocabulary.
create or replace function public.wl_known_capabilities()
returns text[] language sql immutable as $$
  select array[
    'operations_runtime',
    'operations_extended_primitives',
    'operations_evidence_still',
    'operations_evidence_clip',
    'archive_processing',
    'multi_agent_fencing',
    'recorder_probe_v2',
    'site_control_runtime'
  ]
$$;

-- 2) Site Control enablement now has its own runtime truth.
-- Legacy operations_runtime is accepted during rollout so existing v0.4.x
-- agents do not lose already-supported Site Control behavior.
create or replace function public.wl_site_control_set_enabled(
  p_site_id uuid,
  p_enabled boolean
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid;
  v_role text;
begin
  select tenant_id into v_tenant from public.sites where id = p_site_id;
  if v_tenant is null then
    raise exception 'no such site' using errcode = '22023';
  end if;

  v_role := wl_platform_role();
  if v_role is null then
    if v_tenant is distinct from wl_my_tenant() then
      raise exception 'not authorised for this site' using errcode = '42501';
    end if;
    perform wl_require_role(array['owner','admin']);
  end if;

  if coalesce(p_enabled, false) and not exists (
    select 1
      from public.agents a
     where a.id = wl_current_site_agent(p_site_id)
       and (
         coalesce(a.capabilities, '[]'::jsonb) ? 'site_control_runtime'
         or coalesce(a.capabilities, '[]'::jsonb) ? 'operations_runtime'
       )
  ) then
    raise exception 'current connector does not advertise the Site Control runtime'
      using errcode = '42501';
  end if;

  update public.sites
     set site_control_enabled = coalesce(p_enabled, false)
   where id = p_site_id;

  return jsonb_build_object(
    'ok', true,
    'site_id', p_site_id,
    'site_control_enabled', coalesce(p_enabled, false)
  );
end $$;

revoke all on function public.wl_site_control_set_enabled(uuid,boolean) from public;
grant execute on function public.wl_site_control_set_enabled(uuid,boolean) to authenticated;

-- 3) Extend only the READ catalog. These actions never return media bytes:
--    probe_archive returns sanitized segment metadata; probe_clip_export
--    returns obtained/bytes/hash/time only.
create or replace function public.wl_site_command_enqueue(
  p_site_id   uuid,
  p_action    text,
  p_params    jsonb default '{}'::jsonb,
  p_tier      text default 'read',
  p_created_by text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid;
  v_id     uuid;
begin
  select tenant_id into v_tenant from sites where id = p_site_id;
  if v_tenant is null then
    raise exception 'no such site' using errcode = '22023';
  end if;
  if wl_platform_role() is null and v_tenant is distinct from wl_my_tenant() then
    raise exception 'not authorised for this site' using errcode = '42501';
  end if;

  -- Keep the original hard deny-list intact.
  if p_action ~* '(firmware|format|factory|reset|reboot|deleterec|delete_rec|adduser|user_|network_|password|wipe|erase)' then
    raise exception 'prohibited action' using errcode = '42501';
  end if;
  if p_tier <> 'read' then
    raise exception 'P1 Site Control allows the read tier only' using errcode = '42501';
  end if;
  if p_action not in (
      'get_recorder_identity','get_channels','get_clock_config','get_video_loss_state',
      'get_analytics_config','get_recording_status','get_storage_status','request_snapshot',
      'inspect_recorder','get_configuration_drift','get_recorder_capabilities',
      'probe_archive','probe_clip_export') then
    raise exception 'action % is not in the read catalog', p_action using errcode = '42501';
  end if;

  insert into site_commands (tenant_id, site_id, action, params, tier, created_by)
    values (v_tenant, p_site_id, p_action, coalesce(p_params, '{}'::jsonb), 'read',
            coalesce(p_created_by, 'portal'))
    returning id into v_id;
  return v_id;
end
$$;

revoke all on function public.wl_site_command_enqueue(uuid,text,jsonb,text,text) from public, anon;
grant execute on function public.wl_site_command_enqueue(uuid,text,jsonb,text,text) to authenticated;
