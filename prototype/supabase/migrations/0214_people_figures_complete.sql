-- 0214 — People module figures, as the plan lists them (Part B).
--
-- docs/design/2026-11-06-sharper-views-and-known-people.md, "Goal" table. Adds what 0211 left out:
--   * Attendance: days present this month (and the month's working days so far) per person.
--   * Headcount: the hour-by-hour staff count counts staff only; regular visitors count as visitors.
--   * Productivity per person: hours on site within working hours, longest time away from the work
--     area during working hours; per site: staffed hours (anyone on staff on site) vs working hours.

create or replace function public.wl_my_attendance(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz;
        v_open time; v_close time; v_working boolean; v_days int[]; v_month date; v_month_working int;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(s.timezone, ''), 'Asia/Karachi'), b.open_time, b.close_time, coalesce(b.working_days, '{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_days
    from sites s left join site_business_context b on b.site_id = s.id where s.id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_working := extract(isodow from v_day)::int = any(v_days);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  v_month := date_trunc('month', v_day)::date;
  select count(*) into v_month_working from generate_series(v_month, v_day, interval '1 day') d where extract(isodow from d)::int = any(v_days);
  return jsonb_build_object(
    'date', v_day, 'working_day', v_working,
    'open', to_char(v_open, 'HH24:MI'), 'close', to_char(v_close, 'HH24:MI'),
    'month_working_days', v_month_working,
    'people', coalesce((
      select jsonb_agg(row order by row->>'name') from (
        select jsonb_build_object(
                 'person_id', p.id, 'name', p.display_name, 'role', p.role,
                 'present', x.first_seen is not null,
                 'arrived', to_char(x.first_seen at time zone v_tz, 'HH24:MI'),
                 'left', to_char(x.last_seen at time zone v_tz, 'HH24:MI'),
                 'minutes_on_site', x.minutes,
                 'late', v_working and v_open is not null and x.first_seen is not null
                         and (x.first_seen at time zone v_tz)::time > v_open + interval '15 minutes',
                 'left_early', v_working and v_close is not null and x.last_seen is not null
                         and (v_day < (now() at time zone v_tz)::date)
                         and (x.last_seen at time zone v_tz)::time < v_close - interval '15 minutes',
                 'days_present_month', (select count(distinct (s.seen_at at time zone v_tz)::date) from face_sightings s
                                         where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
                                           and s.seen_at >= (v_month::text || ' 00:00')::timestamp at time zone v_tz
                                           and s.seen_at < v_from + interval '1 day')) row
          from people p
          left join lateral (
            select min(s.seen_at) first_seen, max(s.seen_at) last_seen,
                   (select coalesce(sum(round(extract(epoch from (g.seg_end - g.seg_start)) / 60))::int, 0)
                      from public.wl_people_segments(array_agg(s.seen_at)) g) minutes
              from face_sightings s
             where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
               and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day') x on true
         where p.tenant_id = v_tenant and p.active and p.role = 'staff'
           and (p.site_ids is null or p_site_id = any(p.site_ids))) q), '[]'::jsonb));
end $$;

create or replace function public.wl_my_headcount(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  return jsonb_build_object(
    'date', v_day,
    'staff_today', (select count(distinct s.person_id) from face_sightings s join people p on p.id = s.person_id
                     where s.site_id = p_site_id and s.status = 'match' and p.role = 'staff'
                       and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'visitors_today', (select count(distinct s.visitor_key) from face_sightings s
                        where s.site_id = p_site_id and s.status = 'visitor' and s.visitor_key is not null
                          and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day')
                      + (select count(distinct s.person_id) from face_sightings s join people p on p.id = s.person_id
                          where s.site_id = p_site_id and s.status = 'match' and p.role = 'regular_visitor'
                            and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'staff_on_site_now', (select count(*) from (
                            select s.person_id from face_sightings s join people p on p.id = s.person_id
                             where s.site_id = p_site_id and s.status = 'match' and p.role = 'staff'
                               and s.seen_at > now() - interval '60 minutes' group by 1) z),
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

-- Productivity per person over a period: days present, hours on site (all and within working hours),
-- hours seen in their work area (quarter-hours with a sighting at one of their work-area cameras),
-- longest time away from the work area within working hours, after-hours minutes. Per site: staffed
-- hours (any staff member on site, within working hours) vs working hours.
create or replace function public.wl_my_people_productivity(p_site_id uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_open time; v_close time; v_days int[];
        v_working_days int; v_window numeric;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'choose a period of up to 62 days' using errcode = '22023'; end if;
  select coalesce(nullif(s.timezone, ''), 'Asia/Karachi'), b.open_time, b.close_time, coalesce(b.working_days, '{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_days from sites s left join site_business_context b on b.site_id = s.id where s.id = p_site_id;
  select count(*) into v_working_days from generate_series(p_from, p_to, interval '1 day') d where extract(isodow from d)::int = any(v_days);
  -- A working day's window in hours; only for same-day hours (open before close).
  v_window := case when v_open is not null and v_close is not null and v_close > v_open
                   then extract(epoch from (v_close - v_open)) / 3600.0 end;
  return (
    with seen as (
      select s.person_id, s.seen_at, s.camera_id, (s.seen_at at time zone v_tz)::date as day
        from face_sightings s join people p on p.id = s.person_id
       where s.site_id = p_site_id and s.tenant_id = v_tenant and s.status = 'match' and p.role = 'staff'
         and (s.seen_at at time zone v_tz)::date between p_from and p_to
    ), days as (
      select person_id, day,
             case when v_window is not null then (day::text || ' ' || v_open::text)::timestamp at time zone v_tz end as ws,
             case when v_window is not null then (day::text || ' ' || v_close::text)::timestamp at time zone v_tz end as we,
             extract(isodow from day)::int = any(v_days) as working,
             min(seen_at) as fs, max(seen_at) as ls, array_agg(seen_at order by seen_at) as ts
        from seen group by person_id, day
    ), site_days as (
      select day, min(ws) as ws, min(we) as we, array_agg(seen_at order by seen_at) as ts
        from seen join (select distinct day, ws, we, working from days) d using (day)
       where d.working and d.ws is not null
       group by day
    )
    select jsonb_build_object(
      'from', p_from, 'to', p_to,
      'working_days', v_working_days,
      'working_hours', case when v_window is not null then round(v_window * v_working_days, 1) end,
      -- Staffed hours: the site's staff sightings together, joined into time on site, inside the window.
      'staffed_hours', case when v_window is not null then (
         select round((coalesce(sum(greatest(0, extract(epoch from (least(g.seg_end, w.we) - greatest(g.seg_start, w.ws))))), 0) / 3600.0)::numeric, 1)
           from site_days w cross join lateral public.wl_people_segments(w.ts) g) end,
      'people', coalesce((
        select jsonb_agg(row order by row->>'name') from (
          select jsonb_build_object(
            'person_id', p.id, 'name', p.display_name,
            'days_present', (select count(*) from days d where d.person_id = p.id),
            'hours_on_site', round((select coalesce(sum(extract(epoch from (g.seg_end - g.seg_start))), 0) / 3600.0
                                      from days d cross join lateral public.wl_people_segments(d.ts) g
                                     where d.person_id = p.id)::numeric, 1),
            'hours_in_working_hours', case when v_window is not null then round((
                select coalesce(sum(greatest(0, extract(epoch from (least(g.seg_end, d.we) - greatest(g.seg_start, d.ws))))), 0) / 3600.0
                  from days d cross join lateral public.wl_people_segments(d.ts) g
                 where d.person_id = p.id and d.working)::numeric, 1) end,
            'hours_in_work_area', round((select count(distinct date_trunc('hour', x.seen_at) + floor(extract(minute from x.seen_at) / 15) * interval '15 minutes') * 0.25
                                           from seen x where x.person_id = p.id and x.camera_id = any(p.work_camera_ids))::numeric, 2),
            'work_area_set', cardinality(p.work_camera_ids) > 0,
            -- On each working day: from arrival (or opening) to leaving (or closing), the longest stretch
            -- without being seen at a work-area camera.
            'longest_away_minutes', case when cardinality(p.work_camera_ids) > 0 and v_window is not null then (
              select max(gap)::int from (
                select (select max(round(extract(epoch from (pt.t - pt.prev)) / 60))
                          from (select t, lag(t) over (order by t) as prev from (
                                  select greatest(d.ws, d.fs) as t
                                  union all select least(d.we, d.ls)
                                  union all select x.seen_at from seen x
                                             where x.person_id = p.id and x.camera_id = any(p.work_camera_ids)
                                               and x.seen_at > greatest(d.ws, d.fs) and x.seen_at < least(d.we, d.ls)) pts) pt) as gap
                  from days d
                 where d.person_id = p.id and d.working and greatest(d.ws, d.fs) < least(d.we, d.ls)) z) end,
            'after_hours_minutes', (select coalesce(sum(round(extract(epoch from (g.seg_end - g.seg_start)) / 60))::int, 0)
                                      from (select x.day, array_agg(x.seen_at order by x.seen_at) as ts from seen x
                                             where x.person_id = p.id
                                               and (v_open is null or not (extract(isodow from x.day)::int = any(v_days)
                                                    and (x.seen_at at time zone v_tz)::time between v_open and v_close))
                                             group by x.day) a
                                      cross join lateral public.wl_people_segments(a.ts) g)) as row
            from people p
           where p.tenant_id = v_tenant and p.active and p.role = 'staff'
             and (p.site_ids is null or p_site_id = any(p.site_ids))) q), '[]'::jsonb))
  );
end $$;
