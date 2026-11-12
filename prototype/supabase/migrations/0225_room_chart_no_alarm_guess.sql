-- 0225 — Room chart: no guess from recorder alarms (12 Nov 2026).
-- 0223 marked an hour "1+" when the recorder raised a person alarm that the hour's count could not
-- confirm. At Al-Khalid the Armory Gate camera raises 16-35 such alarms every night hour from infrared
-- glare on the gate bars (checked on 12 Nov: no one in the views), so the chart showed an unknown person
-- every hour. An hour now shows the review's count, or the people recognised there if that is more.

CREATE OR REPLACE FUNCTION public.wl_my_room_occupancy(p_site_id uuid, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_tenant uuid := public.wl_my_tenant(); v_site public.sites; v_tz text; v_date date; v_open time; v_close time;
  v_from timestamptz;
begin
  if v_tenant is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  select * into v_site from public.sites where id = p_site_id and tenant_id = v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode = '42501'; end if;
  v_tz := coalesce(nullif(v_site.timezone, ''), 'Asia/Karachi');
  v_date := coalesce(p_date, (now() at time zone v_tz)::date);
  v_from := (v_date::text || ' 00:00')::timestamp at time zone v_tz;
  select b.open_time, b.close_time into v_open, v_close from public.site_business_context b where b.site_id = p_site_id;
  return jsonb_build_object(
    'date', v_date, 'timezone', v_tz,
    'open_hour', extract(hour from v_open)::int, 'close_hour', extract(hour from v_close)::int,
    'hours_reviewed', coalesce((select jsonb_agg(extract(hour from r.hour_start at time zone v_tz)::int order by r.hour_start)
                                  from public.chatgpt_hourly_reviews r
                                 where r.site_id = p_site_id and (r.hour_start at time zone v_tz)::date = v_date), '[]'::jsonb),
    'rooms', coalesce((
      with cams as (    -- 0182: rooms are monitored cameras that have worked at least once
        select c.id, c.channel, public.wl_camera_label(c.id) as label, lower(btrim(c.name)) as lname
          from public.cameras c
         where c.site_id = p_site_id and coalesce(c.is_canonical, true) and c.is_configured and c.channel !~ '^legacy-'
           and (exists (select 1 from public.camera_health h where h.camera_id = c.id and h.last_ok_at is not null)
                or exists (select 1 from public.camera_health_transitions x where x.camera_id = c.id and x.to_state::text = 'operational'))
      ), rev as (
        select cams.id cam, extract(hour from r.hour_start at time zone v_tz)::int h,
               max((o->>'people_max')::numeric) mx, max((o->>'people_avg')::numeric) av
          from public.chatgpt_hourly_reviews r
          cross join lateral jsonb_array_elements(case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
          join cams on cams.channel = substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$')
                    or (o->>'camera' !~ '\(ch\s*\d+\)\s*$' and cams.lname = lower(btrim(o->>'camera')))
         where r.site_id = p_site_id and (r.hour_start at time zone v_tz)::date = v_date
           and jsonb_typeof(o->'people_max') = 'number'
         group by 1, 2
      ), named as (     -- people recognised there that hour (by face or by look)
        select fs.camera_id cam, extract(hour from fs.seen_at at time zone v_tz)::int h, count(distinct fs.person_id) n
          from public.face_sightings fs join cams on cams.id = fs.camera_id
         where fs.site_id = p_site_id and fs.status = 'match' and fs.seen_at >= v_from and fs.seen_at < v_from + interval '1 day'
         group by 1, 2
      ), cells as (
        select coalesce(rev.cam, named.cam) cam, coalesce(rev.h, named.h) h, rev.mx, rev.av, named.n named
          from rev full join named on named.cam = rev.cam and named.h = rev.h
      )
      select jsonb_agg(jsonb_build_object('room', x.room, 'hours', x.hours) order by x.room)
        from (select cams.label room,
                     jsonb_object_agg(cells.h::text, jsonb_build_object(
                       'max', greatest(coalesce(cells.mx, 0), coalesce(cells.named, 0)),
                       'avg', coalesce(cells.av, cells.named),
                       'named', coalesce(cells.named, 0))) hours
                from cells join cams on cams.id = cells.cam
               group by cams.label) x), '[]'::jsonb),
    'metrics', coalesce((
      select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'total', k.total,
                                          'confirmed_hours', k.confirmed_hours, 'hours', k.hours) order by k.key)
        from (select m->>'key' key, coalesce(max(srm.label), m->>'key') label,
                     sum((m->>'value')::numeric) filter (where jsonb_typeof(m->'value') = 'number') total,
                     count(*) filter (where jsonb_typeof(m->'value') = 'number') confirmed_hours,
                     jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text, m->'value') hours
                from public.chatgpt_hourly_reviews r
                cross join lateral jsonb_array_elements(case when jsonb_typeof(r.review->'metrics') = 'array' then r.review->'metrics' else '[]'::jsonb end) m
                left join public.site_review_metrics srm on srm.site_id = r.site_id and srm.key = m->>'key'
               where r.site_id = p_site_id and (r.hour_start at time zone v_tz)::date = v_date
                 and jsonb_typeof(m->'value') in ('number', 'null')
               group by m->>'key') k), '[]'::jsonb));
end $$;
