-- 0201 — Insights and Reports periods load in time: past days are kept, 24 hours is a real period.
--
-- Portal audit 6 Nov 2026: Insights 30 days showed nothing, Reports 30 days "took too long", Insights
-- sometimes said "not configured" on a set-up site, and 24 hours showed the 7-day numbers.
-- wl_office_period built every day of the period and of the period before from scratch
-- (wl_my_daily_intelligence, 0.1-0.5 s a day): 14 days for "7 days" took ~12 s, 62 for "30 days" far
-- longer, against the portal's 8 s limit; and it refused a 1-day period, so the portal asked for 7.
--   * daily_intelligence_cache: a completed day is computed once and kept (days two or more days back);
--     the latest day is reused for 30 minutes. wl_daily_intelligence_cached(site, date) is the reader.
--   * wl_office_period uses it and accepts 1 to 31 days.

create table if not exists public.daily_intelligence_cache (
  site_id       uuid not null references public.sites(id) on delete cascade,
  business_date date not null,
  payload       jsonb not null,
  computed_at   timestamptz not null default now(),
  primary key (site_id, business_date)
);
alter table public.daily_intelligence_cache enable row level security;
revoke all on public.daily_intelligence_cache from public, anon, authenticated;

-- One day's intelligence for a site the caller may see (the caller's own tenant check runs in
-- wl_my_daily_intelligence when the day is computed; cached days are read only through wl_office_period,
-- which checks the site first).
create or replace function public.wl_daily_intelligence_cached(p_site_id uuid, p_date date)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare v_tz text; v_today date; c daily_intelligence_cache; v jsonb;
begin
  select coalesce(nullif(timezone,''),'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_today := (now() at time zone v_tz)::date;
  select * into c from daily_intelligence_cache where site_id = p_site_id and business_date = p_date;
  if c.site_id is not null and (p_date <= v_today - 2 or c.computed_at > now() - interval '30 minutes') then
    return c.payload;
  end if;
  v := public.wl_my_daily_intelligence(p_site_id, p_date);
  if p_date < v_today and v is not null then
    insert into daily_intelligence_cache (site_id, business_date, payload, computed_at)
    values (p_site_id, p_date, v, now())
    on conflict (site_id, business_date) do update set payload = excluded.payload, computed_at = now();
  end if;
  return v;
end $$;
revoke all on function public.wl_daily_intelligence_cached(uuid, date) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.wl_office_period(p_site_id uuid, p_days integer DEFAULT 7, p_working_only boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid:=public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_days integer[];
  v_local_date date;
  v_cursor date;
  v_end_date date;
  v_start_date date;
  v_prev_start date;
  v_prev_end date;
  v_current jsonb:='[]'::jsonb;
  v_previous jsonb:='[]'::jsonb;
  v_d jsonb;
  v_row jsonb;
  v_count integer:=0;
  v_prev_count integer:=0;
  v_cov_sum numeric:=0;
  v_prev_cov_sum numeric:=0;
  v_observed integer:=0;
  v_prev_observed integer:=0;
  v_incidents integer:=0;
  v_prev_incidents integer:=0;
  v_critical integer:=0;
  v_prev_critical integer:=0;
  v_after integer:=0;
  v_prev_after integer:=0;
  v_activity integer:=0;
  v_prev_activity integer:=0;
  v_cov numeric;
  v_working boolean;
  v_local_now timestamp;
begin
  if p_days<1 or p_days>31 then
    raise exception 'p_days must be between 1 and 31' using errcode='22023';
  end if;

  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;
  if coalesce(v_ctx.site_type,v_site.site_type,'other')<>'office' then
    return jsonb_build_object('enabled',false,'site_type',coalesce(v_ctx.site_type,v_site.site_type,'other'));
  end if;

  v_days:=coalesce(v_ctx.working_days,array[1,2,3,4,5]);
  v_local_now:=now() at time zone coalesce(v_site.timezone,'UTC');
  if p_working_only then
    v_cursor:=public.wl_my_last_completed_business_date(p_site_id,now());
  else
    v_cursor:=v_local_now::date-1;
  end if;
  v_end_date:=v_cursor;

  while v_count<p_days and v_cursor>v_end_date-90 loop
    v_working:=extract(isodow from v_cursor)::integer=any(v_days);
    if (not p_working_only) or v_working then
      v_d:=public.wl_daily_intelligence_cached(p_site_id,v_cursor);
      v_cov:=coalesce((v_d->'coverage'->>'coverage_ratio')::numeric,0);
      v_row:=jsonb_build_object(
        'date',v_cursor,
        'working_day',v_working,
        'coverage_ratio',v_cov,
        'incidents_total',coalesce((v_d->'attention'->>'incidents_total')::integer,0),
        'critical',coalesce((v_d->'attention'->>'critical')::integer,0),
        'warning',coalesce((v_d->'attention'->>'warning')::integer,0),
        'info',coalesce((v_d->'attention'->>'info')::integer,0),
        'after_hours_count',coalesce((v_d->'after_hours'->>'count')::integer,0),
        'activity_detections',coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0),
        'peak_activity_hour',v_d->'office'->'peak_hour'->>'hour',
        'peak_activity_events',coalesce((v_d->'office'->'peak_hour'->>'count')::integer,0),
        'opening_at',v_d->'day_boundaries'->>'opening_at',
        'closing_at',v_d->'day_boundaries'->>'closing_at',
        'boundary_confidence',nullif(v_d->'day_boundaries'->>'confidence','')::numeric,
        'partial_day',coalesce((v_d->'meta'->>'partial_day')::boolean,false)
      );
      v_current:=jsonb_build_array(v_row)||v_current;
      v_count:=v_count+1;
      if v_count=1 then v_start_date:=v_cursor; else v_start_date:=least(v_start_date,v_cursor); end if;
      v_cov_sum:=v_cov_sum+v_cov;
      if v_cov>0 then v_observed:=v_observed+1; end if;
      v_incidents:=v_incidents+coalesce((v_d->'attention'->>'incidents_total')::integer,0);
      v_critical:=v_critical+coalesce((v_d->'attention'->>'critical')::integer,0);
      v_after:=v_after+coalesce((v_d->'after_hours'->>'count')::integer,0);
      v_activity:=v_activity+coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0);
    end if;
    v_cursor:=v_cursor-1;
  end loop;

  v_prev_end:=v_cursor;
  while v_prev_count<p_days and v_cursor>v_prev_end-90 loop
    v_working:=extract(isodow from v_cursor)::integer=any(v_days);
    if (not p_working_only) or v_working then
      v_d:=public.wl_daily_intelligence_cached(p_site_id,v_cursor);
      v_cov:=coalesce((v_d->'coverage'->>'coverage_ratio')::numeric,0);
      v_row:=jsonb_build_object(
        'date',v_cursor,
        'working_day',v_working,
        'coverage_ratio',v_cov,
        'incidents_total',coalesce((v_d->'attention'->>'incidents_total')::integer,0),
        'critical',coalesce((v_d->'attention'->>'critical')::integer,0),
        'after_hours_count',coalesce((v_d->'after_hours'->>'count')::integer,0),
        'activity_detections',coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0)
      );
      v_previous:=jsonb_build_array(v_row)||v_previous;
      v_prev_count:=v_prev_count+1;
      if v_prev_count=1 then v_prev_start:=v_cursor; else v_prev_start:=least(v_prev_start,v_cursor); end if;
      v_prev_cov_sum:=v_prev_cov_sum+v_cov;
      if v_cov>0 then v_prev_observed:=v_prev_observed+1; end if;
      v_prev_incidents:=v_prev_incidents+coalesce((v_d->'attention'->>'incidents_total')::integer,0);
      v_prev_critical:=v_prev_critical+coalesce((v_d->'attention'->>'critical')::integer,0);
      v_prev_after:=v_prev_after+coalesce((v_d->'after_hours'->>'count')::integer,0);
      v_prev_activity:=v_prev_activity+coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0);
    end if;
    v_cursor:=v_cursor-1;
  end loop;

  return jsonb_build_object(
    'enabled',true,
    'schema','office-period-v1',
    'window_type',case when p_working_only then 'completed_working_days' else 'completed_calendar_days' end,
    'period',jsonb_build_object(
      'start_date',v_start_date,'end_date',v_end_date,
      'previous_start_date',v_prev_start,'previous_end_date',v_prev_end
    ),
    'summary',jsonb_build_object(
      'days',v_count,'observed_days',v_observed,
      'avg_coverage_ratio',case when v_count=0 then null else round(v_cov_sum/v_count,3) end,
      'incidents_total',v_incidents,'critical_total',v_critical,
      'after_hours_total',v_after,'activity_detections',v_activity
    ),
    'previous_period',jsonb_build_object(
      'days',v_prev_count,'observed_days',v_prev_observed,
      'avg_coverage_ratio',case when v_prev_count=0 then null else round(v_prev_cov_sum/v_prev_count,3) end,
      'incidents_total',v_prev_incidents,'critical_total',v_prev_critical,
      'after_hours_total',v_prev_after,'activity_detections',v_prev_activity
    ),
    'comparison',jsonb_build_object(
      'coverage_delta_points',case when v_count=0 or v_prev_count=0 then null else round(100*((v_cov_sum/v_count)-(v_prev_cov_sum/v_prev_count)),1) end,
      'incidents_delta',v_incidents-v_prev_incidents,
      'critical_delta',v_critical-v_prev_critical,
      'after_hours_delta',v_after-v_prev_after,
      'activity_detections_delta',v_activity-v_prev_activity
    ),
    'daily',v_current,
    'measurement_notes',jsonb_build_array(
      'Activity detections are camera detections, not unique people.',
      'Missing monitoring coverage is missing evidence, not zero office activity.',
      'Role-specific office conclusions require confirmed physical camera mapping.',
      'Opening/closing times may be low-confidence when entrance mapping or coverage is incomplete.'
    )
  );
end $function$;
