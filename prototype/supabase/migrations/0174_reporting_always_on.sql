-- 0174 - Daily reporting is on for every client, whatever the trial or subscription state.
--
-- Operator decision (2026-10-27): reports go out for all clients no matter what, so an expired trial,
-- a lapsed or cancelled subscription no longer stops them. The only stop is an explicit admin
-- suspension (Customer 360 -> Suspend customer), which deliberately pauses portal access and reporting.

create or replace function public.wl_reporting_enabled(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select t.account_status = 'active' from tenants t where t.id = p_tenant
$$;
