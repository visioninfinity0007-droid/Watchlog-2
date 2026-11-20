-- 0237 — School dashboard (20 Nov 2026).
--
--   * wl_site_period serves the school profile too (7/30-day comparison and campus areas); it returned
--     site_type_not_profiled for Eden College after 0235.
--   * wl_my_headcount "most people at once" names the room by the camera's current name (by channel):
--     Eden's cameras were renamed on 20 Nov and the figure still said "CAM 30".
-- (0234 is reserved for the HASCO/IP fix; 0236 is the agent update channel, PR #218.)

CREATE OR REPLACE FUNCTION public.wl_site_period(p_site_id uuid, p_days integer DEFAULT 7, p_working_only boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_tenant uuid := public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_type text;
  v_days integer[];
  v_cursor date;
  v_end_date date;
  v_start_date date;
  v_prev_start date;
  v_prev_end date;
  v_current jsonb := '[]'::jsonb;
  v_previous jsonb := '[]'::jsonb;
  v_f jsonb;
  v_count integer := 0;
  v_prev_count integer := 0;
  v_working boolean;
  v_sum jsonb;
  v_prev_sum jsonb;
begin
  if p_days < 2 or p_days > 31 then
    raise exception 'p_days must be between 2 and 31' using errcode = '22023';
  end if;

  select * into v_site from public.sites where id = p_site_id and tenant_id = v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode = '42501'; end if;
  select * into v_ctx from public.site_business_context where site_id = p_site_id and tenant_id = v_tenant;
  v_type := coalesce(v_ctx.site_type, v_site.site_type, 'other');
  if v_type not in ('office','warehouse','factory','retail','school') then
    return jsonb_build_object('enabled', false, 'site_type', v_type,
      'reason', case when v_type = 'restaurant' then 'restaurant_period' else 'site_type_not_profiled' end);
  end if;

  v_days := coalesce(v_ctx.working_days, array[1,2,3,4,5]);
  if p_working_only then
    v_cursor := public.wl_my_last_completed_business_date(p_site_id, now());
  else
    v_cursor := (now() at time zone coalesce(v_site.timezone,'UTC'))::date - 1;
  end if;
  v_end_date := v_cursor;

  while v_count < p_days and v_cursor > v_end_date - 90 loop
    v_working := extract(isodow from v_cursor)::integer = any(v_days);
    if (not p_working_only) or v_working then
      v_f := public.wl_site_day_facts(public.wl_my_daily_intelligence(p_site_id, v_cursor))
             || jsonb_build_object('date', v_cursor, 'working_day', v_working);
      v_current := jsonb_build_array(v_f) || v_current;
      v_count := v_count + 1;
      v_start_date := v_cursor;
    end if;
    v_cursor := v_cursor - 1;
  end loop;

  v_prev_end := v_cursor;
  while v_prev_count < p_days and v_cursor > v_prev_end - 90 loop
    v_working := extract(isodow from v_cursor)::integer = any(v_days);
    if (not p_working_only) or v_working then
      v_f := public.wl_site_day_facts(public.wl_my_daily_intelligence(p_site_id, v_cursor))
             || jsonb_build_object('date', v_cursor, 'working_day', v_working);
      v_previous := jsonb_build_array(v_f) || v_previous;
      v_prev_count := v_prev_count + 1;
      v_prev_start := v_cursor;
    end if;
    v_cursor := v_cursor - 1;
  end loop;

  v_sum := public.wl_site_period_summary(v_current);
  v_prev_sum := public.wl_site_period_summary(v_previous);

  return jsonb_build_object(
    'enabled', true,
    'schema', 'site-period-v1',
    'site_type', v_type,
    'window_type', case when p_working_only then 'completed_working_days' else 'completed_calendar_days' end,
    'period', jsonb_build_object('start_date', v_start_date, 'end_date', v_end_date,
                                 'previous_start_date', v_prev_start, 'previous_end_date', v_prev_end),
    'summary', v_sum,
    'previous_period', v_prev_sum,
    -- Deterministic differences only; whether a comparison is reliable (enough observed days on both
    -- sides) is decided by the reader from observed_days, never implied here.
    'comparison', jsonb_build_object(
      'coverage_delta_points', case when (v_sum->>'avg_coverage_ratio') is null or (v_prev_sum->>'avg_coverage_ratio') is null then null
        else round(100*((v_sum->>'avg_coverage_ratio')::numeric-(v_prev_sum->>'avg_coverage_ratio')::numeric),1) end,
      'incidents_delta', (v_sum->>'incidents_total')::integer-(v_prev_sum->>'incidents_total')::integer,
      'critical_delta', (v_sum->>'critical_total')::integer-(v_prev_sum->>'critical_total')::integer,
      'after_hours_delta', (v_sum->>'after_hours_total')::integer-(v_prev_sum->>'after_hours_total')::integer,
      'activity_episodes_delta', (v_sum->>'activity_episodes')::integer-(v_prev_sum->>'activity_episodes')::integer,
      'activity_detections_delta', (v_sum->>'activity_detections')::integer-(v_prev_sum->>'activity_detections')::integer,
      'vehicle_episodes_delta', (v_sum->>'vehicle_episodes')::integer-(v_prev_sum->>'vehicle_episodes')::integer
    ),
    'daily', v_current,
    'measurement_notes', jsonb_build_array(
      'Activity episodes and detections are camera observations, not unique people or vehicles.',
      'Days without monitoring coverage are missing evidence, not zero activity.',
      'Area facts are grouped by each camera''s configured purpose; unassigned cameras are reported as unassigned.',
      'Facts are observations only; they carry no business cause, production, throughput, sales or attendance meaning.'
    )
  );
end $$;

CREATE OR REPLACE FUNCTION public.wl_my_headcount(p_site_id uuid, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz; v_today date;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_today := (now() at time zone v_tz)::date;
  v_day := coalesce(p_date, v_today);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  return jsonb_build_object(
    'date', v_day,
    'is_today', v_day = v_today,
    'staff_today', (select count(distinct s.person_id) from face_sightings s join people p on p.id = s.person_id
                     where s.site_id = p_site_id and s.status = 'match' and p.role = 'staff'
                       and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    -- visitors whose face was seen clearly enough to tell them apart (each once a day)
    'visitors_today', (select count(distinct s.visitor_key) from face_sightings s
                        where s.site_id = p_site_id and s.status = 'visitor' and s.visitor_key is not null
                          and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day')
                      + (select count(distinct s.person_id) from face_sightings s join people p on p.id = s.person_id
                          where s.site_id = p_site_id and s.status = 'match' and p.role = 'regular_visitor'
                            and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'staff_on_site_now', case when v_day = v_today then (select count(*) from (
                            select s.person_id from face_sightings s join people p on p.id = s.person_id
                             where s.site_id = p_site_id and s.status = 'match' and p.role = 'staff'
                               and s.seen_at > now() - interval '60 minutes' group by 1) z) end,
    -- the most people seen at once in one room that day: the room chart's busiest figure
    'most_at_once', (select jsonb_build_object('people', mx, 'room', room, 'hour', h)
                       from (select (o->>'people_max')::numeric mx,
                                    -- 0237: the camera's current name by channel (reviews keep the name of their day)
                                    coalesce((select c.name from cameras c where c.site_id = p_site_id
                                                and c.channel = substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$') limit 1),
                                             regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', '')) room,
                                    extract(hour from r.hour_start at time zone v_tz)::int h
                               from chatgpt_hourly_reviews r
                               cross join lateral jsonb_array_elements(case when jsonb_typeof(r.review->'occupancy') = 'array'
                                                                            then r.review->'occupancy' else '[]'::jsonb end) o
                              where r.site_id = p_site_id and (r.hour_start at time zone v_tz)::date = v_day
                                and jsonb_typeof(o->'people_max') = 'number'
                              order by 1 desc, 3 limit 1) z where mx > 0),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object('hour', h, 'staff', staff, 'visitors', visitors) order by h)
        from (select extract(hour from s.seen_at at time zone v_tz)::int h,
                     count(distinct s.person_id) filter (where s.status = 'match' and p.role = 'staff') staff,
                     count(distinct s.visitor_key) filter (where s.status = 'visitor')
                       + count(distinct s.person_id) filter (where s.status = 'match' and p.role = 'regular_visitor') visitors
                from face_sightings s left join people p on p.id = s.person_id
               where s.site_id = p_site_id and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
               group by 1) z), '[]'::jsonb));
end $$;
