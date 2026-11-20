-- 0235 — School site type (20 Nov 2026).
--
-- Eden College (32-camera college campus) is the first school. The business context (site_business_context.
-- site_type) had no school type, so reports and the portal treated it as a general site. Adds:
--   * business-context type 'school' (check constraint + wl_upsert_site_context validation);
--   * school camera purposes for the analytics editor: classroom, library, sports_area, cafeteria,
--     common_area (and the office portal purposes workspace / meeting_area, already used by Setup).
-- The analytics vocabulary already had sites.site_type 'school_campus'.

alter table public.site_business_context drop constraint if exists site_business_context_site_type_check;
alter table public.site_business_context add constraint site_business_context_site_type_check
  check (site_type in ('office','retail','factory','restaurant','warehouse','clinic','school','other'));

create or replace function public.wl_analytics_valid_purpose(p text)
returns boolean language sql immutable set search_path to 'public', 'pg_temp' as $$
  select p in (
    'entrance_exit','main_gate','reception','checkout_till','loading_bay',
    'warehouse_floor','perimeter','restricted_area','parking','office_floor',
    'school_gate','corridor','custom',
    -- Existing production purpose vocabulary retained for safe editing.
    'entrance','general','management','queue','restricted',
    -- 0235: school campus areas and the office portal purposes Setup already saves.
    'classroom','library','sports_area','cafeteria','common_area','workspace','meeting_area'
  )
$$;

CREATE OR REPLACE FUNCTION public.wl_upsert_site_context(p_site_id uuid, p_site_type text DEFAULT NULL::text, p_open_time time without time zone DEFAULT NULL::time without time zone, p_close_time time without time zone DEFAULT NULL::time without time zone, p_overnight boolean DEFAULT NULL::boolean, p_working_days integer[] DEFAULT NULL::integer[], p_entrance_camera_ids uuid[] DEFAULT NULL::uuid[], p_reception_camera_ids uuid[] DEFAULT NULL::uuid[], p_management_camera_ids uuid[] DEFAULT NULL::uuid[], p_critical_camera_ids uuid[] DEFAULT NULL::uuid[], p_restricted_purposes text[] DEFAULT NULL::text[], p_reporting_prefs jsonb DEFAULT NULL::jsonb, p_notification_prefs jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare v_tenant uuid := wl_assert_my_site(p_site_id); v_bad int;
begin
  if p_site_type is not null and p_site_type not in ('office','retail','factory','restaurant','warehouse','clinic','school','other') then
    raise exception 'invalid site_type' using errcode = '22023';
  end if;
  -- Every supplied camera id must belong to this site (no cross-site references).
  select count(*) into v_bad from (
    select unnest(coalesce(p_entrance_camera_ids,'{}') || coalesce(p_reception_camera_ids,'{}')
        || coalesce(p_management_camera_ids,'{}') || coalesce(p_critical_camera_ids,'{}')) as cid
  ) z where cid is not null and not exists (select 1 from cameras c where c.id = z.cid and c.site_id = p_site_id);
  if v_bad > 0 then raise exception 'camera id does not belong to this site' using errcode = '22023'; end if;

  insert into site_business_context as b (site_id, tenant_id, site_type, open_time, close_time, overnight,
      working_days, entrance_camera_ids, reception_camera_ids, management_camera_ids, critical_camera_ids,
      restricted_purposes, reporting_prefs, notification_prefs, updated_at)
  values (p_site_id, v_tenant, p_site_type, p_open_time, p_close_time, coalesce(p_overnight,false),
      coalesce(p_working_days,'{1,2,3,4,5}'), coalesce(p_entrance_camera_ids,'{}'),
      coalesce(p_reception_camera_ids,'{}'), coalesce(p_management_camera_ids,'{}'),
      coalesce(p_critical_camera_ids,'{}'),
      coalesce(p_restricted_purposes,'{armory,restricted,vault,strongroom,safe}'),
      coalesce(p_reporting_prefs,'{"daily":true,"weekly":false,"monthly":true}'::jsonb),
      coalesce(p_notification_prefs,'{"critical":true,"warning":true,"quiet_hours":null}'::jsonb), now())
  on conflict (site_id) do update set
      site_type = coalesce(p_site_type, b.site_type),
      open_time = coalesce(p_open_time, b.open_time),
      close_time = coalesce(p_close_time, b.close_time),
      overnight = coalesce(p_overnight, b.overnight),
      working_days = coalesce(p_working_days, b.working_days),
      entrance_camera_ids = coalesce(p_entrance_camera_ids, b.entrance_camera_ids),
      reception_camera_ids = coalesce(p_reception_camera_ids, b.reception_camera_ids),
      management_camera_ids = coalesce(p_management_camera_ids, b.management_camera_ids),
      critical_camera_ids = coalesce(p_critical_camera_ids, b.critical_camera_ids),
      restricted_purposes = coalesce(p_restricted_purposes, b.restricted_purposes),
      reporting_prefs = coalesce(p_reporting_prefs, b.reporting_prefs),
      notification_prefs = coalesce(p_notification_prefs, b.notification_prefs),
      updated_at = now();

  -- Capturing context ticks its onboarding step.
  insert into site_onboarding (site_id, tenant_id, steps, updated_at)
  values (p_site_id, v_tenant, jsonb_build_object('context_captured', true), now())
  on conflict (site_id) do update set steps = site_onboarding.steps || jsonb_build_object('context_captured', true),
                                      updated_at = now();
  return jsonb_build_object('ok', true, 'site_id', p_site_id);
end $$;
