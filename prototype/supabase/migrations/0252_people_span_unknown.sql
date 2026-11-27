-- 0252: preserve unknown schedule/span values in legacy People API. No ACL change.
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
  v_window := case when v_open is not null and v_close is not null and v_close > v_open
                   then extract(epoch from (v_close - v_open)) / 3600.0 end;
  return (
    with pr as (select * from public.wl_people_presence(p_site_id, p_from, p_to)),
    wk as (
      select s.person_id, count(*) filter (where s.camera_id = any(p.work_camera_ids))::int as at_work
        from face_sightings s join people p on p.id = s.person_id
       where s.site_id = p_site_id and s.tenant_id = v_tenant and s.status = 'match'
         and s.seen_at >= (p_from::text || ' 00:00')::timestamp at time zone v_tz
         and s.seen_at <  ((p_to + 1)::text || ' 00:00')::timestamp at time zone v_tz
       group by 1
    )
    select jsonb_build_object(
      'from', p_from, 'to', p_to,
      'working_days', v_working_days,
      'working_hours', case when v_window is not null then round(v_window * v_working_days, 1) end,
      -- Keep the legacy key for existing clients, but do not fabricate zero
      -- when the schedule or qualifying staff sightings are missing. This sum
      -- is not unique site staffed time, attendance or employee productivity.
      'staffed_hours', (select round(sum(minutes_in_hours) / 60.0, 1) from pr
                         join people p on p.id = pr.person_id and p.role = 'staff'),
      'staffed_hours_basis', 'sum_of_individual_first_to_last_sighting_spans_within_schedule_not_site_staffed_time',
      'method', 'first recognised to last recognised each day, site time',
      'people', coalesce((
        select jsonb_agg(row order by row->>'name') from (
          select jsonb_build_object(
            'person_id', p.id, 'name', p.display_name,
            'days_present', (select count(*) from pr where pr.person_id = p.id),
            'sightings', (select coalesce(sum(times), 0) from pr where pr.person_id = p.id),
            'work_area_sightings', (select at_work from wk where wk.person_id = p.id),
            'work_area_set', cardinality(p.work_camera_ids) > 0,
            'first_seen', (select min(first_seen) from pr where pr.person_id = p.id),
            'last_seen', (select max(last_seen) from pr where pr.person_id = p.id),
            'minutes_on_site', (select coalesce(sum(minutes_on_site), 0) from pr where pr.person_id = p.id),
            'hours_on_site', (select round(coalesce(sum(minutes_on_site), 0) / 60.0, 1) from pr where pr.person_id = p.id),
            'minutes_in_hours', (select sum(minutes_in_hours) from pr where pr.person_id = p.id),
            'hours_in_working_hours', (select round(sum(minutes_in_hours) / 60.0, 1) from pr where pr.person_id = p.id),
            'after_hours_minutes', (select coalesce(sum(minutes_outside), 0) from pr where pr.person_id = p.id),
            'late_stays', (select count(*) from pr where pr.person_id = p.id
                             and ((pr.working and coalesce(pr.minutes_after_close, 0) >= 30) or not pr.working)),
            'latest_stay', (select max(last_seen) from pr where pr.person_id = p.id
                              and ((pr.working and coalesce(pr.minutes_after_close, 0) >= 30) or not pr.working)),
            'hours_in_work_area', null, 'longest_away_minutes', null) as row
            from people p
           where p.tenant_id = v_tenant and p.active and p.role = 'staff'
             and (p.site_ids is null or p_site_id = any(p.site_ids))) q), '[]'::jsonb))
  );
end $$;
