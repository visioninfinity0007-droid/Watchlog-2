-- 0150 - Customer-safe multi-recorder owner read model.
--
-- STACKED AFTER 0149. REPO ONLY until separately approved.
--
-- Purpose:
--   * give the owner portal one governed recorder/root-cause view;
--   * expose only information an owner needs to understand monitoring impact;
--   * keep recorder credentials, local addresses, driver names, vendor/model and
--     capability internals out of the customer-facing read model.
--
-- This is a READ model only. It does not configure, disable or mutate recorders.

create or replace function public.wl_my_site_recorders(
  p_site_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_tenant uuid;
  v_current_agent uuid;
  v_recorders jsonb;
begin
  v_tenant := public.wl_assert_my_site(p_site_id);
  v_current_agent := public.wl_current_site_agent(p_site_id);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'name', q.display_name,
        'state', q.owner_state,
        'issue', q.owner_issue,
        'checked_at', q.checked_at,
        'camera_count', q.camera_count,
        'camera_ids', q.camera_ids
      )
      order by q.is_primary desc, q.created_at, q.id
    ),
    '[]'::jsonb
  )
  into v_recorders
  from (
    select
      r.id,
      r.display_name,
      r.is_primary,
      r.created_at,
      rh.updated_at as checked_at,
      case
        when rh.recorder_id is null then 'unknown'
        when rh.nvr_reachable is false then 'offline'
        when rh.nvr_auth_ok is false then 'attention'
        when lower(coalesce(rh.storage_state,'unknown')) in ('fault','degraded')
          then 'attention'
        when rh.nvr_reachable is true
         and coalesce(rh.nvr_auth_ok,true)
          then 'healthy'
        else 'unknown'
      end as owner_state,
      case
        when rh.recorder_id is null then null
        when rh.nvr_reachable is false then 'connection'
        when rh.nvr_auth_ok is false then 'sign_in'
        when lower(coalesce(rh.storage_state,'unknown')) in ('fault','degraded')
          then 'storage'
        else null
      end as owner_issue,
      coalesce(cam.camera_count,0) as camera_count,
      coalesce(cam.camera_ids,'[]'::jsonb) as camera_ids
    from public.recorders r
    left join lateral (
      select x.*
        from public.recorder_health x
       where x.recorder_id=r.id
         and x.tenant_id=v_tenant
         and x.site_id=p_site_id
       order by
         case
           when v_current_agent is not null and x.agent_id=v_current_agent then 0
           else 1
         end,
         x.updated_at desc
       limit 1
    ) rh on true
    left join lateral (
      select
        count(*)::int as camera_count,
        coalesce(
          jsonb_agg(c.id order by
            case when c.channel~'^[0-9]+$' then c.channel::int else 2147483647 end,
            c.channel,c.id
          ),
          '[]'::jsonb
        ) as camera_ids
      from public.cameras c
      where c.tenant_id=v_tenant
        and c.site_id=p_site_id
        and c.recorder_id=r.id
        and c.is_configured
        and coalesce(c.is_canonical,true)
    ) cam on true
    where r.tenant_id=v_tenant
      and r.site_id=p_site_id
      and r.is_configured
  ) q;

  return jsonb_build_object(
    'enabled', true,
    'site_id', p_site_id,
    'recorders', v_recorders
  );
end
$function$;

revoke all on function public.wl_my_site_recorders(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.wl_my_site_recorders(uuid)
  to authenticated;
