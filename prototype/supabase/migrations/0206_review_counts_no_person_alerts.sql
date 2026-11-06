-- 0206 — Sites whose recorder sends no person alerts get their people figures from the hourly review.
--
-- Audit 6 Nov 2026: HASCO's recorder sends movement alerts and scheduled camera views, never "person" alerts.
-- Its Home, Insights and Reports said people were seen 0 times and 0 times after hours ("verified"), while
-- the hourly review saw people working every day and people after closing on 4 and 5 Nov. WatchLog filters
-- noise; the review decides. For a site with no person alert in the last 30 days and hourly room counts, wl_site_working_day_facts
-- now takes the day's figures from the hourly review's room counts (people seen at most at once, per camera
-- and hour): times seen in and after working hours, first and last hour with people, peak hour, hourly chart.
-- Sites with person alerts are unchanged (0205).
-- wl_daily_intelligence: the working-hours "times people were seen" (office.coverage.person_events, used by
-- the report and the period comparison) is now the day facts' count, so it follows the review like the
-- after-hours count (Al-Khalid 5 Nov 1,040 raw alerts -> 1,033; HASCO 0 -> 119).
-- Data: the period cache is cleared and saved reports of the last 10 days at sites whose incidents the review
-- settles get their fact sections recomputed, now including the office section (text kept).

create or replace function public.wl_site_working_day_facts(p_site_id uuid, p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tz text; v_open time; v_close time; v_overnight boolean; v_days int[];
  v_dstart timestamptz; v_dend timestamptz; v_wstart timestamptz; v_wend timestamptz;
  v_working boolean; v_cov jsonb; v_ratio numeric; v_tenant uuid; v_review_only boolean;
begin
  select coalesce(nullif(s.timezone,''),'Asia/Karachi'), bc.open_time, bc.close_time,
         coalesce(bc.overnight,false), coalesce(bc.working_days,'{1,2,3,4,5}'), s.tenant_id
    into v_tz, v_open, v_close, v_overnight, v_days, v_tenant
    from sites s left join site_business_context bc on bc.site_id = s.id
   where s.id = p_site_id;
  if v_tz is null then
    return null;
  end if;
  if v_open is null or v_close is null then
    return jsonb_build_object('hours_set', false);
  end if;
  v_dstart := (p_date::text || ' 00:00:00')::timestamp at time zone v_tz;
  v_dend := v_dstart + interval '1 day';
  v_working := extract(isodow from p_date)::int = any(v_days);
  v_wstart := (p_date::text || ' ' || v_open::text)::timestamp at time zone v_tz;
  v_wend := case when v_overnight or v_close <= v_open
                 then ((p_date + 1)::text || ' ' || v_close::text)::timestamp at time zone v_tz
                 else (p_date::text || ' ' || v_close::text)::timestamp at time zone v_tz end;
  if v_working and v_wstart < now() then
    begin
      v_cov := wl_site_coverage_report_classes(p_site_id, v_wstart, least(v_wend, now()));
      v_ratio := (v_cov->>'coverage_ratio')::numeric;
    exception when others then
      v_ratio := null;
    end;
  end if;
  -- 0206: a recorder that sends no person alerts (only movement and scheduled camera views): the day's
  -- people figures come from the hourly review - people seen at most at once, per camera and hour.
  v_review_only := not exists (select 1 from events e
                                where e.tenant_id = v_tenant and e.event_type = 'person' and e.site_id = p_site_id
                                  and e.device_ts > now() - interval '30 days')
                   and exists (select 1 from chatgpt_hourly_reviews r
                                where r.site_id = p_site_id and r.hour_start > now() - interval '7 days'
                                  and jsonb_typeof(r.review->'occupancy') = 'array');
  if v_review_only then
    return (
      with o as (
        select r.hour_start hs, (r.hour_start at time zone v_tz) lt,
               v_working and r.hour_start >= v_wstart and r.hour_start < v_wend in_hours,
               greatest(0, (x->>'people_max')::numeric)::int n
          from chatgpt_hourly_reviews r
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) x
          join cameras c on c.site_id = p_site_id and c.is_configured and coalesce(c.is_canonical, true)
                        and c.channel = substring(x->>'camera' from '\(ch\s*(\d+)\)\s*$')
         where r.site_id = p_site_id
           and r.hour_start >= v_dstart and r.hour_start < greatest(v_dend, case when v_working then v_wend end)
           and jsonb_typeof(x->'people_max') = 'number'
      ), h as (
        select extract(hour from lt)::int hr, sum(n)::int n, bool_or(in_hours) wh from o group by 1
      )
      select jsonb_build_object(
        'hours_set', true,
        'working_day', v_working,
        'basis', 'hourly_review',
        'reviewed_hours', (select count(distinct hs) from o),
        'open', to_char(v_open, 'HH24:MI'), 'close', to_char(v_close, 'HH24:MI'),
        'first_in_hours', (select case when min(lt) is not null then to_char(greatest(min(lt), (p_date::text || ' ' || v_open::text)::timestamp), 'HH24:MI') end from o where in_hours and n > 0),
        'last_in_hours', (select to_char(max(lt) + interval '59 minutes', 'HH24:MI') from o where in_hours and n > 0),
        'in_hours_detections', (select coalesce(sum(n), 0) from o where in_hours),
        'after_hours_detections', (select coalesce(sum(n), 0) from o where not in_hours and lt < (p_date + 1)::timestamp),
        'peak_in_hours', (select jsonb_build_object('hour', hr, 'count', n) from h where wh and n > 0 order by n desc, hr limit 1),
        'hourly', coalesce((select jsonb_agg(jsonb_build_object('hour', hr, 'count', n, 'working', wh) order by hr) from h), '[]'::jsonb),
        'working_hours_coverage_ratio', v_ratio,
        'restricted_configured', exists (select 1 from cameras c where c.site_id = p_site_id and c.is_configured
                                                                and public.wl_camera_is_restricted(c.id)))
    );
  end if;
  return (
    with z as (
      -- 0205: camera-hours where the hourly review saw nobody at that camera.
      select r.hour_start hs, substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$') ch
        from chatgpt_hourly_reviews r
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
       where r.site_id = p_site_id
         and r.hour_start >= v_dstart - interval '1 hour'
         and r.hour_start < greatest(v_dend, case when v_working then v_wend end)
         and jsonb_typeof(o->'people_max') = 'number' and (o->>'people_max')::numeric = 0
    ), d as (
      select e.device_ts at time zone v_tz lt,
             v_working and e.device_ts >= v_wstart and e.device_ts < v_wend in_hours
        from events e join cameras c on c.id = e.camera_id and c.is_configured
       where e.site_id = p_site_id and e.event_type = 'person'
         and e.device_ts >= v_dstart and e.device_ts < greatest(v_dend, case when v_working then v_wend end)
         and not exists (select 1 from z where z.ch = c.channel
                                          and e.device_ts >= z.hs and e.device_ts < z.hs + interval '1 hour')
    ), h as (
      select extract(hour from lt)::int hr, count(*) n, bool_or(in_hours) wh from d group by 1
    )
    select jsonb_build_object(
      'hours_set', true,
      'working_day', v_working,
      'open', to_char(v_open, 'HH24:MI'), 'close', to_char(v_close, 'HH24:MI'),
      'first_in_hours', (select to_char(min(lt), 'HH24:MI') from d where in_hours),
      'last_in_hours', (select to_char(max(lt), 'HH24:MI') from d where in_hours),
      'in_hours_detections', (select count(*) from d where in_hours),
      'after_hours_detections', (select count(*) from d where not in_hours and lt < (p_date + 1)::timestamp),
      'peak_in_hours', (select jsonb_build_object('hour', hr, 'count', n) from h where wh order by n desc, hr limit 1),
      'hourly', coalesce((select jsonb_agg(jsonb_build_object('hour', hr, 'count', n, 'working', wh) order by hr) from h), '[]'::jsonb),
      'working_hours_coverage_ratio', v_ratio,
      'restricted_configured', exists (select 1 from cameras c where c.site_id = p_site_id and c.is_configured
                                                              and public.wl_camera_is_restricted(c.id)))
  );
end $$;
revoke all on function public.wl_site_working_day_facts(uuid, date) from public, anon, authenticated;

create or replace function public.wl_daily_intelligence(
  p_site_id uuid, p_date date default null, p_derive boolean default true
) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_site sites; v_date date; v_start timestamptz; v_end timestamptz; v_to timestamptz; v_tz text; v_partial boolean;
  v_office jsonb; v_coverage jsonb; v_episodes jsonb; v_incidents jsonb; v_attn jsonb;
  v_people jsonb; v_bounds jsonb; v_facts jsonb; v_restricted jsonb; v_restr text[]; v_ratio numeric; v_open time;
begin
  select * into v_site from sites where id = p_site_id;
  if v_site.id is null then raise exception 'no such site' using errcode = '22023'; end if;
  v_tz := v_site.timezone;
  v_date := coalesce(p_date, (now() at time zone v_tz)::date);
  v_start := (v_date::text||' 00:00:00')::timestamp at time zone v_tz;
  v_end := v_start + interval '1 day';
  v_partial := v_end > now();
  v_to := least(v_end, greatest(v_start, now()));
  select coalesce(restricted_purposes,'{armory,restricted,vault,strongroom,safe}'), open_time
    into v_restr, v_open from site_business_context where site_id = p_site_id;
  if v_restr is null then v_restr := '{armory,restricted,vault,strongroom,safe}'; end if;

  if p_derive then
    perform wl_derive_activities(p_site_id, v_start, v_end);
    perform wl_derive_episodes(p_site_id, v_start, v_end);
    perform wl_derive_journeys(p_site_id, v_start, v_end);
    perform wl_promote_incidents(p_site_id, v_start, v_end);
    perform wl_derive_entity_inferences(p_site_id, v_start - interval '13 days', v_end);
  end if;

  v_office := wl_office_brief(p_site_id, v_date);
  v_coverage := wl_site_coverage_report_classes(p_site_id, v_start, v_to);   -- 3-class / camera-time coverage
  v_ratio := (v_coverage->>'coverage_ratio')::numeric;                        -- null = UNKNOWN, never 1
  v_people := wl_site_entity_inferences(p_site_id, v_start, v_end);
  v_bounds := wl_site_day_state(p_site_id, v_date);

  -- 0191: with business hours, the day's facts come from person detections within working hours.
  v_facts := wl_site_working_day_facts(p_site_id, v_date);
  if coalesce((v_facts->>'hours_set')::boolean, false) then
    v_bounds := (coalesce(v_bounds, '{}'::jsonb) - 'notes' - 'low_confidence') || jsonb_build_object(
      'opening_at', v_facts->>'first_in_hours',
      'closing_at', v_facts->>'last_in_hours',
      'model', 'working_hours_detections',
      'opening_basis', 'first person detection within working hours',
      'low_confidence', false,
      'notes', '[]'::jsonb,
      'after_hours', jsonb_build_object(
        'count', (v_facts->>'after_hours_detections')::int,
        'verified', coalesce((v_facts->>'working_hours_coverage_ratio')::numeric, v_ratio, 0) >= 0.99,
        'basis', 'person detections outside working hours'));
    if v_facts->>'working_hours_coverage_ratio' is not null then
      v_coverage := v_coverage || jsonb_build_object(
        'day_coverage_ratio', v_coverage->'coverage_ratio',
        'coverage_ratio', (v_facts->>'working_hours_coverage_ratio')::numeric,
        'basis', 'working_hours');
      v_ratio := (v_facts->>'working_hours_coverage_ratio')::numeric;
    end if;
    -- 0206: "times people were seen" in working hours is the day facts' count (review-led), not raw alerts.
    v_office := coalesce(v_office, '{}'::jsonb) || jsonb_build_object('coverage',
                  coalesce(v_office->'coverage', '{}'::jsonb) || jsonb_build_object('person_events', (v_facts->>'in_hours_detections')::int));
    if v_facts->'peak_in_hours' is not null and jsonb_typeof(v_facts->'peak_in_hours') = 'object' then
      v_office := coalesce(v_office, '{}'::jsonb) || jsonb_build_object('peak_hour', v_facts->'peak_in_hours');
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'camera', coalesce(c.name,'unassigned'), 'purpose', c.purpose, 'type', ep.episode_type,
           'object_class', ep.object_class,
           'start', to_char(ep.started_at at time zone v_tz,'HH24:MI'),
           'end', to_char(ep.ended_at at time zone v_tz,'HH24:MI'),
           'dwell_seconds', ep.dwell_seconds, 'detections', ep.detection_count) order by ep.started_at), '[]'::jsonb)
    into v_episodes from episodes ep left join cameras c on c.id = ep.camera_id
   where ep.site_id = p_site_id and ep.started_at >= v_start and ep.started_at < v_end;

  select coalesce(jsonb_agg(jsonb_build_object(
           'camera', coalesce(c.name,'unassigned'), 'purpose', c.purpose, 'episodes', cnt,
           'last', to_char(last_at at time zone v_tz, 'HH24:MI')) order by c.name), '[]'::jsonb)
    into v_restricted from (
      select ep.camera_id, count(*) cnt, max(ep.ended_at) last_at from episodes ep
        left join cameras c on c.id = ep.camera_id
       where ep.site_id = p_site_id and ep.started_at >= v_start and ep.started_at < v_end
         and exists (select 1 from unnest(v_restr) term
                      where coalesce(c.purpose,'') ilike '%'||term||'%' or coalesce(c.name,'') ilike '%'||term||'%')
         -- 0205: not when the hourly review saw nobody at that camera then.
         and not public.wl_review_saw_nobody(p_site_id, c.channel, ep.started_at)
       group by ep.camera_id) z left join cameras c on c.id = z.camera_id;

  -- 0205: the report lists what is still an incident after the review: rule incidents except the duplicates
  -- the system closed when reviewed detection incidents took over, and the detection incidents the review
  -- rated medium (warning) or high (critical) and nobody dismissed.
  with inc as (
    select ii.incident_type typ, ii.severity sev, ii.camera_id cam_id, ii.occurred_at at_, ii.status st,
           ii.detail_json->>'policy' pol, ii.detail_json det
      from intel_incidents ii
     where ii.site_id = p_site_id and ii.occurred_at >= v_start and ii.occurred_at < v_end
       and not (ii.status = 'resolved'
                and (ii.detail_json ? 'resolved_by_migration'
                     or ii.detail_json->>'resolved_reason' = 'superseded_by_reviewed_detection_incidents'))
    union all
    select oi.incident_type, case when oi.detail->>'review_attention' = 'high' then 'critical' else 'warning' end,
           oi.camera_id, coalesce(oi.incident_started_at, oi.opened_at), oi.status, null::text,
           jsonb_build_object('source', 'review', 'review_attention', oi.detail->>'review_attention')
      from operations_incidents oi
     where oi.site_id = p_site_id
       and coalesce(oi.incident_started_at, oi.opened_at) >= v_start and coalesce(oi.incident_started_at, oi.opened_at) < v_end
       and oi.detail->>'source' = 'detection_rules' and oi.detail->>'review_attention' in ('medium','high')
       and oi.status <> 'dismissed'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'type', inc.typ, 'severity', inc.sev,
           'camera', coalesce(case when c.id is not null then public.wl_camera_label(c.id) end, 'unassigned'),
           'purpose', c.purpose, 'time', to_char(inc.at_ at time zone v_tz,'HH24:MI'),
           'status', inc.st, 'policy', inc.pol, 'detail', inc.det)
           order by case inc.sev when 'critical' then 0 when 'warning' then 1 else 2 end, inc.at_), '[]'::jsonb),
         jsonb_build_object('incidents_total', count(*),
           'critical', count(*) filter (where inc.sev='critical'),
           'warning', count(*) filter (where inc.sev='warning'),
           'info', count(*) filter (where inc.sev='info'))
    into v_incidents, v_attn
    from inc left join cameras c on c.id = inc.cam_id;

  return jsonb_build_object(
    'schema', 'daily_intelligence.v4',
    'meta', jsonb_build_object('site', v_site.name, 'site_id', v_site.id, 'site_type', v_site.site_type,
       'date', v_date, 'timezone', v_tz, 'generated_at', now(), 'partial_day', v_partial),
    'day_boundaries', v_bounds,
    'office', v_office,
    'coverage', v_coverage,
    'access_windows', v_episodes,
    'restricted', case when coalesce((v_facts->>'restricted_configured')::boolean, true) then v_restricted
                       else '[]'::jsonb end,
    'day_facts', v_facts,
    'after_hours', v_bounds->'after_hours',
    'incidents', v_incidents,
    'attention', v_attn,
    'people', v_people,
    'honesty', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
        select 'Counts are camera detections, not a headcount of distinct people.'::text as x
        union all select case when v_partial then 'Partial day: figures cover midnight to report time only.' end
        union all select case when v_ratio is null then 'Monitoring coverage could not be confirmed for this window, so it is not counted as fully monitored; some activity may be unobserved.' end
        union all select case when v_ratio < 1 then 'Monitoring had gaps in this window; some activity may be unobserved.' end
        union all select case when coalesce((v_coverage#>>'{classes,recovered_seconds}')::numeric,
                                            (v_coverage->>'recovered_camera_seconds')::numeric,0) > 0
                    then 'Coverage separates LIVE monitored, RECOVERED from the recorder, and UNVERIFIED time — never blended.' end
        union all select case when v_open is null then 'Business hours are not configured, so after-hours is not asserted.' end
        union all select 'Visitor/staff labels are estimated behavioral classifications from movement patterns, not identities.'
      ) z where x is not null));
end $$;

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
  v_counted boolean:=true;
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
      -- 0206: a day counted from the hourly review but with no reviewed hour has no figures: not observed.
      v_counted:=not (coalesce(v_d->'day_facts'->>'basis','')='hourly_review'
                      and coalesce((v_d->'day_facts'->>'reviewed_hours')::integer,0)=0);
      v_row:=jsonb_build_object(
        'date',v_cursor,
        'working_day',v_working,
        'coverage_ratio',case when v_counted then v_cov else 0 end,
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
      if v_cov>0 and v_counted then v_observed:=v_observed+1; end if;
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
      -- 0206: a day counted from the hourly review but with no reviewed hour has no figures: not observed.
      v_counted:=not (coalesce(v_d->'day_facts'->>'basis','')='hourly_review'
                      and coalesce((v_d->'day_facts'->>'reviewed_hours')::integer,0)=0);
      v_row:=jsonb_build_object(
        'date',v_cursor,
        'working_day',v_working,
        'coverage_ratio',case when v_counted then v_cov else 0 end,
        'incidents_total',coalesce((v_d->'attention'->>'incidents_total')::integer,0),
        'critical',coalesce((v_d->'attention'->>'critical')::integer,0),
        'after_hours_count',coalesce((v_d->'after_hours'->>'count')::integer,0),
        'activity_detections',coalesce((v_d->'office'->'coverage'->>'person_events')::integer,0)
      );
      v_previous:=jsonb_build_array(v_row)||v_previous;
      v_prev_count:=v_prev_count+1;
      if v_prev_count=1 then v_prev_start:=v_cursor; else v_prev_start:=least(v_prev_start,v_cursor); end if;
      v_prev_cov_sum:=v_prev_cov_sum+v_cov;
      if v_cov>0 and v_counted then v_prev_observed:=v_prev_observed+1; end if;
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


truncate public.daily_intelligence_cache;

-- Saved reports of the last 10 days at sites whose incidents the review settles: the fact sections are
-- recomputed (incidents, attention, restricted, after hours, day facts); the written summary is kept.
do $$
declare r record; v jsonb; v_claims text := current_setting('request.jwt.claims', true);
begin
  for r in select s.id snap, s.site_id, s.report_date,
                  (select m.user_id from public.memberships m where m.tenant_id = s.tenant_id
                    order by (m.role = 'owner') desc, m.created_at limit 1) owner_id
             from public.report_snapshots s
             join public.site_business_context b on b.site_id = s.site_id
            where s.report_date >= current_date - 10 and s.report_date < current_date
              and b.notification_prefs->>'detection_incidents' = 'on'
              and s.payload_schema = 'daily_intelligence.v4'
  loop
    begin
      -- the day's figures are read as the site's owner (some parts check the caller's account)
      perform set_config('request.jwt.claims', json_build_object('sub', r.owner_id, 'role', 'authenticated')::text, true);
      v := public.wl_daily_intelligence(r.site_id, r.report_date, false);
      update public.report_snapshots
         set payload = payload || jsonb_build_object(
               'incidents', v->'incidents', 'attention', v->'attention', 'restricted', v->'restricted',
               'after_hours', v->'after_hours', 'office', v->'office', 'day_facts', v->'day_facts', 'day_boundaries', v->'day_boundaries')
       where id = r.snap;
    exception when others then
      raise notice '0206: report % (%) kept: %', r.snap, r.report_date, sqlerrm;
    end;
  end loop;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
end $$;
