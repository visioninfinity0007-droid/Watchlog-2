-- 0219 — Home "What changed": real people figures per day instead of detection counts.
--
-- One read for the owner Home comparison: for each of the last 2 x p_days completed days (site time):
--   * staff_present  — distinct enrolled staff named that day (People module; owners/admins only, null for
--                      other members or when the module is off);
--   * peak           — the most people seen at once in one room during one hour of that day, with the room,
--                      the hour and, when the hourly review estimated it, how many looked like men / women;
--   * men / women / gender_people — sums over every room-hour that carries a men/women estimate (for the
--                      week's mix; an estimate from appearance, owner decision 10 Nov 2026);
--   * after_hours    — whether people were seen after closing (until opening for sites that close after
--                      midnight), and the latest such time; null when nothing covered that window;
--   * reviewed_hours — hours of the day that were reviewed (0 = not observed: a gap, never a zero).
-- Read-only; any member of the site's account may call it. Every filter is a time range so the
-- (site_id, time) indexes apply.

create or replace function public.wl_my_people_period(p_site_id uuid, p_days int default 7)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid := public.wl_assert_my_site(p_site_id);
  v_tz text; v_end date; v_open time; v_close time;
  v_people boolean; v_manager boolean; v_staff int;
begin
  if p_days not in (7, 14, 30) then
    raise exception 'period must be 7, 14 or 30 days' using errcode = '22023';
  end if;
  select coalesce(nullif(s.timezone, ''), 'Asia/Karachi') into v_tz from sites s where s.id = p_site_id;
  v_end := (now() at time zone v_tz)::date - 1;
  select b.open_time, b.close_time into v_open, v_close from site_business_context b where b.site_id = p_site_id;
  v_people := exists (select 1 from site_people_settings ps where ps.site_id = p_site_id and ps.enabled);
  v_manager := public.wl_platform_role() is not null or exists (
    select 1 from memberships m where m.user_id = auth.uid() and m.tenant_id = v_tenant and m.role in ('owner', 'admin'));
  select count(*) into v_staff from people p
   where p.tenant_id = v_tenant and p.active and p.role = 'staff'
     and (p.site_ids is null or p_site_id = any (p.site_ids));

  return jsonb_build_object(
    'schema', 'people-period-v1', 'days', p_days, 'end_date', v_end, 'timezone', v_tz,
    'open_time', v_open, 'close_time', v_close,
    'staff_enrolled', case when v_people and v_manager then v_staff end,
    'daily', coalesce((
      select jsonb_agg(day_row order by day_date)
        from (
          select d::date day_date, jsonb_build_object(
            'date', d::date,
            -- an hour counts as observed only when its check counted people in at least one room
            'reviewed_hours', (select count(*) from chatgpt_hourly_reviews r
                                where r.site_id = p_site_id and r.hour_start >= (d::date::timestamp at time zone v_tz) and r.hour_start < ((d::date + 1)::timestamp at time zone v_tz)
                                  and jsonb_typeof(r.review->'occupancy') = 'array' and jsonb_array_length(r.review->'occupancy') > 0),
            'staff_present', case when v_people and v_manager then (
                select count(distinct f.person_id) from face_sightings f join people p on p.id = f.person_id
                 where f.site_id = p_site_id and f.status = 'match' and p.role = 'staff'
                   and f.seen_at >= (d::date::timestamp at time zone v_tz) and f.seen_at < ((d::date + 1)::timestamp at time zone v_tz)) end,
            'peak', (
                select jsonb_build_object('people', (o->>'people_max')::numeric,
                                          'room', regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', ''),
                                          'hour', extract(hour from r.hour_start at time zone v_tz)::int,
                                          'men', case when jsonb_typeof(o->'men') = 'number' then (o->>'men')::int end,
                                          'women', case when jsonb_typeof(o->'women') = 'number' then (o->>'women')::int end)
                  from chatgpt_hourly_reviews r
                  cross join lateral jsonb_array_elements(
                    case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
                 where r.site_id = p_site_id and r.hour_start >= (d::date::timestamp at time zone v_tz) and r.hour_start < ((d::date + 1)::timestamp at time zone v_tz)
                   and jsonb_typeof(o->'people_max') = 'number'
                 order by (o->>'people_max')::numeric desc, r.hour_start
                 limit 1),
            'gender', (
                select jsonb_build_object('men', sum((o->>'men')::int), 'women', sum((o->>'women')::int),
                                          'people', sum((o->>'people_max')::numeric))
                  from chatgpt_hourly_reviews r
                  cross join lateral jsonb_array_elements(
                    case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
                 where r.site_id = p_site_id and r.hour_start >= (d::date::timestamp at time zone v_tz) and r.hour_start < ((d::date + 1)::timestamp at time zone v_tz)
                   and jsonb_typeof(o->'men') = 'number' and jsonb_typeof(o->'women') = 'number'
                 having count(*) > 0),
            'after_hours', case when v_close is null then null else (
                -- After closing = from closing until opening (a site that closes after midnight, like a
                -- restaurant open 16:00-04:00, is closed 04:00-16:00), else until midnight. Seen from the
                -- recorder's person alerts or from the hourly room counts; unknown (null) when neither
                -- covered that window, never "nobody".
                with w as (
                  select ((d::date + v_close) at time zone v_tz) w_from,
                         case when v_open is not null and v_close < v_open then ((d::date + v_open) at time zone v_tz)
                              else ((d::date + 1)::timestamp at time zone v_tz) end w_to
                ), ev as (
                  select max(e.device_ts) last_at, count(*) n
                    from events e, w
                   where e.tenant_id = v_tenant and e.event_type = 'person' and e.site_id = p_site_id
                     and e.device_ts >= w.w_from and e.device_ts < w.w_to
                ), rv as (
                  select count(distinct r.id) filter (where o is not null) reviewed,
                         max(r.hour_start) filter (where (o->>'people_max')::numeric > 0) last_hour
                    from chatgpt_hourly_reviews r
                    cross join w
                    left join lateral jsonb_array_elements(
                      case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
                      on jsonb_typeof(o->'people_max') = 'number'
                   where r.site_id = p_site_id and r.hour_start >= w.w_from and r.hour_start < w.w_to
                )
                select case when ev.n = 0 and rv.reviewed = 0 then null else jsonb_build_object(
                         'seen', ev.n > 0 or rv.last_hour is not null,
                         'latest', to_char(greatest(ev.last_at, rv.last_hour) at time zone v_tz, 'HH24:MI'),
                         'from_hour_review', ev.last_at is null or (rv.last_hour is not null and rv.last_hour > ev.last_at)) end
                  from ev, rv) end
          ) day_row
            from generate_series(v_end - (2 * p_days - 1), v_end, interval '1 day') d
        ) x), '[]'::jsonb));
end $$;

revoke all on function public.wl_my_people_period(uuid, int) from public, anon;
grant execute on function public.wl_my_people_period(uuid, int) to authenticated;
