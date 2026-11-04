-- =====================================================================
-- 0189 — Insights loads in under a second: past days are not recalculated on every page view.
--
-- Field, 4 Nov 2026: Al-Khalid's Insights page stayed empty. wl_office_period reads 14 days and
-- called wl_my_daily_intelligence(..., derive=true) for each, re-deriving activities, episodes,
-- journeys, incidents and 14 days of entity inferences per day: 1.2-1.6 s a day, 16 s in all,
-- past the 8 s limit for signed-in customers (the recorder's night tamper alarms are ~90% of the
-- site's 30-55k events a day). A finished day does not change, and the nightly report derives it.
-- The owner read now derives only today and yesterday, or a past day that was never derived
-- (no activity rows yet); any other day is read as stored (about 20 ms).
-- =====================================================================

create or replace function public.wl_my_daily_intelligence(p_site_id uuid, p_date date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_my_tenant();
  v_owner  uuid;
  v_tz     text;
  v_today  date;
  v_start  timestamptz;
  v_derive boolean;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select tenant_id, coalesce(nullif(timezone,''),'UTC') into v_owner, v_tz from sites where id = p_site_id;
  if v_owner is null or v_owner <> v_tenant then
    raise exception 'not authorized for this site' using errcode = '42501';
  end if;
  v_today := (now() at time zone v_tz)::date;
  v_start := (coalesce(p_date, v_today)::text || ' 00:00:00')::timestamp at time zone v_tz;
  v_derive := p_date is null or p_date >= v_today - 1
              or not exists (select 1 from activities a
                              where a.site_id = p_site_id
                                and a.occurred_at >= v_start and a.occurred_at < v_start + interval '1 day');
  return wl_daily_intelligence(p_site_id, p_date, v_derive);
end $$;
