-- 0220 — Reporting truth: recorder outages count as unverified; routines see the hours they missed.
--
-- 1. wl_site_coverage_report (single-recorder coverage, used by every daily report): it counted only
--    site-PC outages. Chai Wala's recorder was unreachable from 7 Nov 23:00 with the PC online, and the
--    9 Nov report said 99.7% live. Recorder-unreachable / sign-in-failed fault time is now unverified.
--    The rest of the function is the live definition unchanged.
-- 2. wl_review_sites (the review connector's list_sites): adds missing_hours — completed hours of the
--    last 48 that have camera views but no saved review — so the hourly routines fill hours a run missed
--    (Al-Khalid and HASCO lost 02, 03, 04, 06, 07 and 12 on 9 Nov). The rest is the live definition.
-- create or replace keeps both functions' existing grants.

create or replace function public.wl_site_coverage_report(p_site_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with lo as (
    select least(p_from,p_to) a, greatest(p_from,p_to) b
  ),
  cfg as (
    select coalesce(multi_agent_enabled,false) as multi_agent_enabled
      from public.sites
     where id = p_site_id
  ),
  real_agents as (
    select a.*
      from public.agents a
     where a.site_id = p_site_id
       and coalesce(a.device_driver,'') <> 'recorder-push'
  ),
  authority as (
    select a.id as agent_id,
           a.enrolled_at as auth_start,
           lead(a.enrolled_at) over (
             partition by a.site_id
             order by a.enrolled_at, a.id
           ) as auth_end
      from real_agents a
  ),
  first_authority as (
    select min(auth_start) as first_start from authority
  ),
  raw as (
    select u.agent_id, u.started_at, u.ended_at, u.cause
      from public.unverified_intervals u
     where u.site_id = p_site_id
       and (
         u.agent_id is null
         or exists (select 1 from real_agents a where a.id=u.agent_id)
       )
    union all
    select u.agent_id, u.started_at, u.ended_at, 'agent_unreachable'::text
      from public.agent_unreachable_intervals u
     where u.site_id = p_site_id
       and (
         u.agent_id is null
         or exists (select 1 from real_agents a where a.id=u.agent_id)
       )
    union all
    select u.agent_id, u.started_at, u.ended_at, u.cause
      from public.agent_coverage_gaps u
     where u.site_id = p_site_id
       and (
         u.agent_id is null
         or exists (select 1 from real_agents a where a.id=u.agent_id)
       )

    union all
    -- 0220: the site PC can be online while the recorder is not; then no camera was watched.
    -- Recorder-unreachable / sign-in-failed time is unverified too (agent_id null: it is the
    -- site's recorder, not one PC's authority window).
    select null::uuid, f.opened_at, f.resolved_at, 'recorder_unreachable'::text
      from public.operational_faults f
     where f.site_id = p_site_id
       and f.fault_type in ('nvr_unreachable','nvr_auth_failed')
  ),
  bounded as (
    select r.agent_id,
           r.cause,
           case
             when c.multi_agent_enabled then r.started_at
             when r.agent_id is null then r.started_at
             else greatest(r.started_at, aw.auth_start)
           end as started_at,
           case
             when c.multi_agent_enabled then r.ended_at
             when r.agent_id is null then r.ended_at
             else least(
               coalesce(r.ended_at, (select b from lo)),
               coalesce(aw.auth_end, (select b from lo))
             )
           end as ended_at
      from raw r
      cross join cfg c
      left join authority aw on aw.agent_id = r.agent_id
     where c.multi_agent_enabled
        or r.agent_id is null
        or aw.agent_id is not null
  ),
  authority_absence as (
    select null::uuid as agent_id,
           'no_authoritative_agent'::text as cause,
           lo.a as started_at,
           least(coalesce(f.first_start,lo.b),lo.b) as ended_at
      from lo
      cross join first_authority f
     where lo.a < least(coalesce(f.first_start,lo.b),lo.b)
  ),
  src as (
    select * from bounded
     where started_at < coalesce(ended_at,(select b from lo))
    union all
    select * from authority_absence
  ),
  clipped as (
    select tstzrange(
             greatest(s.started_at,lo.a),
             least(coalesce(s.ended_at,lo.b),lo.b),
             '[)'
           ) as r
      from src s, lo
     where greatest(s.started_at,lo.a)
           < least(coalesce(s.ended_at,lo.b),lo.b)
  ),
  merged as (
    select range_agg(r) rr from clipped
  ),
  unv as (
    select coalesce(
             sum(extract(epoch from (upper(x)-lower(x)))),
             0
           )::numeric as secs
      from (select unnest(rr) x from merged) z
  )
  select jsonb_build_object(
    'wall_seconds',
      extract(epoch from ((select b from lo)-(select a from lo)))::numeric,
    'unverified_seconds',(select secs from unv),
    'monitored_seconds',
      greatest(
        0,
        extract(epoch from ((select b from lo)-(select a from lo)))::numeric
        -(select secs from unv)
      ),
    'coverage_ratio',
      case
        when (select b from lo) <= (select a from lo) then 1.0
        else greatest(
          0::numeric,
          least(
            1::numeric,
            round(
              1-(select secs from unv)
                / nullif(
                    extract(epoch from ((select b from lo)-(select a from lo)))::numeric,
                    0
                  ),
              4
            )
          )
        )
      end,
    'gaps',
      (
        select coalesce(
          jsonb_agg(
            jsonb_build_object(
              'start',to_jsonb(greatest(s.started_at,lo.a)),
              'end',to_jsonb(least(coalesce(s.ended_at,lo.b),lo.b)),
              'cause',s.cause,
              'agent_id',s.agent_id
            )
            order by s.started_at
          ),
          '[]'::jsonb
        )
          from src s, lo
         where greatest(s.started_at,lo.a)
               < least(coalesce(s.ended_at,lo.b),lo.b)
      )
  );
$function$;

create or replace function public.wl_review_sites()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(x order by x->>'tenant', x->>'site'), '[]'::jsonb) from (
    select jsonb_build_object(
      'site_id', s.id, 'tenant', t.name, 'site', s.name, 'timezone', s.timezone,
      'site_type', bc.site_type, 'open_time', bc.open_time, 'close_time', bc.close_time,
      'overnight', bc.overnight, 'working_days', bc.working_days,
      'reporting_enabled', wl_reporting_enabled(t.id),
      'last_agent_seen', (select max(a.last_seen_at) from agents a where a.site_id = s.id),
      'stills_last_hour', (select count(*) from snapshots n where n.site_id = s.id and n.captured_at > now() - interval '1 hour'),
      'stills_last_24h',  (select count(*) from snapshots n where n.site_id = s.id and n.captured_at > now() - interval '24 hours'),
      'last_hour_reviewed', (select max(r.hour_start) from chatgpt_hourly_reviews r where r.site_id = s.id),
      -- 0220: completed hours of the last 48 that have camera views but no saved review (a routine run
      -- that never fired). Oldest first, at most 24, so routines can fill them after the current hour.
      'missing_hours', coalesce((
        select jsonb_agg(q.hour_utc order by q.hour_utc) from (
          select to_char(h.h at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') hour_utc
            from generate_series(date_trunc('hour', now()) - interval '48 hours',
                                 date_trunc('hour', now()) - interval '1 hour', interval '1 hour') h(h)
           where not exists (select 1 from chatgpt_hourly_reviews r where r.site_id = s.id and r.hour_start = h.h)
             and exists (select 1 from snapshots n where n.site_id = s.id and n.captured_at >= h.h and n.captured_at < h.h + interval '1 hour')
           order by h.h
           limit 24) q), '[]'::jsonb)
    ) x
    from sites s join tenants t on t.id = s.tenant_id
    join ai_site_egress_policy p on p.site_id = s.id and p.external_egress_allowed
    left join site_business_context bc on bc.site_id = s.id
    -- active sites only: a site PC checked in within 14 days (test/empty sites drop out)
    where exists (select 1 from agents a where a.site_id = s.id and a.last_seen_at > now() - interval '14 days')
  ) q;
$function$;
