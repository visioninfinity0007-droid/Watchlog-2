-- 0208 — The site list is fast and counts the cameras the owner monitors.
--
-- Audit 6 Nov 2026: Account said "Main site · 8 cameras" while System Health said 5 monitored cameras (the
-- other three are recorder inputs that are switched off). wl_sites now also returns monitored_cameras; the
-- portal shows that. wl_sites also counted every event the site ever sent (~0.3 s per site, twice on every
-- page) only to tell whether the site has sent anything: it now checks for one event ('events' is 1 or 0).

CREATE OR REPLACE FUNCTION public.wl_sites()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_can_manage boolean := coalesce(wl_my_role() in ('owner','admin'), false);
begin
  if v_tenant is null then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', s.id,
             'name', s.name,
             'timezone', s.timezone,
             'agents',  agg.agents,
             'online',  coalesce(agg.online, false),
             'cameras', agg.cameras,
             'monitored_cameras', agg.monitored_cameras,
             'events',  agg.events,
             'has_open_code', agg.open_code is not null,
             'open_code', case when v_can_manage then agg.open_code else null end,
             'last_event', agg.last_event,
             'setup_state',
               case
                 when agg.agents = 0 then 'awaiting_agent'
                 when coalesce(agg.online,false) and agg.cameras > 0 and agg.events > 0 then 'ready'
                 when agg.cameras > 0 then 'cameras_discovered'
                 when agg.has_recorder then 'recorder_connected'
                 else 'enrolled'
               end)
             order by s.name)
      from sites s
      cross join lateral (
        select
          (select count(*) from agents a where a.site_id = s.id) as agents,
          (select bool_or(a.last_seen_at > now() - interval '3 min')
             from agents a where a.site_id = s.id) as online,
          (select bool_or(a.device_model is not null or a.device_vendor is not null)
             from agents a where a.site_id = s.id) as has_recorder,
          (select count(*) from cameras c
            where c.site_id = s.id and coalesce(c.is_canonical,true)) as cameras,
          -- 0208: whether the site has sent anything (1/0); counting every event took ~0.3 s per site per page.
          (select count(*) from (select 1 from events e where e.site_id = s.id limit 1) z) as events,
          (select count(*) from cameras c
            where c.site_id = s.id and coalesce(c.is_canonical,true) and c.is_configured) as monitored_cameras,
          (select max(e.device_ts) from events e where e.site_id = s.id) as last_event,
          (select ec.code from enrollment_codes ec
            where ec.site_id = s.id
              and ec.tenant_id = v_tenant
              and ec.used_at is null
              and ec.expires_at > now()
            order by ec.created_at desc limit 1) as open_code
      ) agg
     where s.tenant_id = v_tenant), '[]'::jsonb);
end $function$;
