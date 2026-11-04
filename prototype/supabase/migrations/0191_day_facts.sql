-- =====================================================================
-- 0191 — The day's facts come from person detections within the site's working hours.
--
-- Portal audit (3 Nov) and Insights / report on 4 Nov 2026, Al-Khalid (08:00-19:00, Mon-Fri):
--   * "First observed activity 00:04", "last 23:58": the opening/closing model fell back to
--     "sustained activity" because no entrance rule exists, so a security office staffed at night
--     opened at midnight. Truth: first person in working hours 08:00, last 18:59.
--   * "81 after-hours observations": counted episodes over monitored time; truth 302 person
--     detections outside 08:00-19:00. Insights showed "0 after-hours" (activity-rule entries)
--     beside "after-hours rose by 221" (the 81-style count).
--   * Coverage was a share of 24 hours, never said so.
--   * The room table named past hours by the label saved then ("Channel6", "Armory").
-- Now (wl_site_working_day_facts, used by wl_daily_intelligence and so by Insights, the office period and
-- the daily report), for a site with business hours:
--   * opening_at / closing_at: first and last person detection on a monitored camera within
--     working hours (model 'working_hours_detections');
--   * after_hours.count: person detections on monitored cameras outside working hours (the whole
--     day on a non-working day);
--   * coverage.coverage_ratio: share of the working window monitored (the 24-hour ratio stays as
--     coverage.day_coverage_ratio); peak hour within working hours; hourly counts for the chart;
--   * restricted-area figures only when a monitored camera is restricted (0186 rule).
-- A site without hours keeps the previous model. Rooms are named by the camera's current name
-- for the saved channel.
-- =====================================================================

create or replace function public.wl_site_working_day_facts(p_site_id uuid, p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tz text; v_open time; v_close time; v_overnight boolean; v_days int[];
  v_dstart timestamptz; v_dend timestamptz; v_wstart timestamptz; v_wend timestamptz;
  v_working boolean; v_cov jsonb; v_ratio numeric;
begin
  select coalesce(nullif(s.timezone,''),'Asia/Karachi'), bc.open_time, bc.close_time,
         coalesce(bc.overnight,false), coalesce(bc.working_days,'{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_overnight, v_days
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
  return (
    with d as (
      select e.device_ts at time zone v_tz lt,
             v_working and e.device_ts >= v_wstart and e.device_ts < v_wend in_hours
        from events e join cameras c on c.id = e.camera_id and c.is_configured
       where e.site_id = p_site_id and e.event_type = 'person'
         and e.device_ts >= v_dstart and e.device_ts < greatest(v_dend, case when v_working then v_wend end)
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
       group by ep.camera_id) z left join cameras c on c.id = z.camera_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'type', ii.incident_type, 'severity', ii.severity, 'camera', coalesce(c.name,'unassigned'),
           'purpose', c.purpose, 'time', to_char(ii.occurred_at at time zone v_tz,'HH24:MI'),
           'status', ii.status, 'policy', ii.detail_json->>'policy', 'detail', ii.detail_json)
           order by case ii.severity when 'critical' then 0 when 'warning' then 1 else 2 end, ii.occurred_at), '[]'::jsonb)
    into v_incidents from intel_incidents ii left join cameras c on c.id = ii.camera_id
   where ii.site_id = p_site_id and ii.occurred_at >= v_start and ii.occurred_at < v_end;

  select jsonb_build_object('incidents_total', count(*),
           'critical', count(*) filter (where severity='critical'),
           'warning', count(*) filter (where severity='warning'),
           'info', count(*) filter (where severity='info'))
    into v_attn from intel_incidents where site_id = p_site_id and occurred_at >= v_start and occurred_at < v_end;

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

create or replace function public.wl_my_room_occupancy(p_site_id uuid, p_date date default null)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_tenant uuid := public.wl_my_tenant();
  v_site public.sites;
  v_tz text;
  v_date date;
  v_open time;
  v_close time;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then
    raise exception 'not authorized for this site' using errcode='42501';
  end if;
  v_tz := coalesce(nullif(v_site.timezone,''),'Asia/Karachi');
  v_date := coalesce(p_date,(now() at time zone v_tz)::date);
  select b.open_time, b.close_time into v_open, v_close
    from public.site_business_context b where b.site_id=p_site_id;

  return jsonb_build_object(
    'date', v_date,
    'timezone', v_tz,
    'open_hour', extract(hour from v_open)::int,
    'close_hour', extract(hour from v_close)::int,
    'hours_reviewed', coalesce((
      select jsonb_agg(extract(hour from r.hour_start at time zone v_tz)::int order by r.hour_start)
        from public.chatgpt_hourly_reviews r
       where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date), '[]'::jsonb),
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object('room', x.room, 'hours', x.hours) order by x.room)
        from (
          -- 0191: a room is named by the camera's current name for the saved channel.
          select coalesce((select c.name from public.cameras c
                            where c.site_id=p_site_id and coalesce(c.is_canonical,true)
                              and c.channel = substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$')
                            limit 1),
                          regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', '')) room,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text,
                                  jsonb_build_object('max', (o->>'people_max')::numeric,
                                                     'avg', (o->>'people_avg')::numeric)) hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'occupancy')='array' then r.review->'occupancy' else '[]'::jsonb end) o
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and coalesce(o->>'camera','')<>''
             and jsonb_typeof(o->'people_max')='number'
             -- 0182: not a room: an empty recorder input, or a camera the owner does not monitor.
             and not exists (
               select 1 from public.cameras c
                where c.site_id=p_site_id and coalesce(c.is_canonical,true)
                  and c.channel = substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$')
                  and (not c.is_configured
                       or not (exists (select 1 from public.camera_health h
                                        where h.camera_id=c.id and h.last_ok_at is not null)
                               or exists (select 1 from public.camera_health_transitions x
                                           where x.camera_id=c.id and x.to_state::text='operational'))))
           group by 1) x), '[]'::jsonb),
    'metrics', coalesce((
      select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'total', k.total, 'hours', k.hours)
                       order by k.key)
        from (
          select m->>'key' key,
                 coalesce(max(srm.label), m->>'key') label,
                 sum((m->>'value')::numeric) total,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text, (m->>'value')::numeric) hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'metrics')='array' then r.review->'metrics' else '[]'::jsonb end) m
            left join public.site_review_metrics srm on srm.site_id=r.site_id and srm.key=m->>'key'
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and jsonb_typeof(m->'value')='number'
           group by m->>'key') k), '[]'::jsonb));
end
$function$;
