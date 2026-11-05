-- 0192 — Custom counts that could not be confirmed are shown as not confirmed, not as zero.
--
-- Al-Khalid's "people entered / left the office" counts come from the hourly review of the Reception
-- Main Entrance camera. A door crossing can only be confirmed when the direction is visible; when it
-- is not, the reviewer saved 0 with a note saying so, and the owner saw "0 people entered". From now on
-- an unconfirmed hour is saved as null:
--   * wl_my_room_occupancy keeps null hours (shown as not confirmed) and adds up only confirmed hours;
--     total is null while no hour was confirmed; confirmed_hours says how many were.
--   * wl_review_publish_day (6 arguments) accepts value null for a day with no confirmed hour.
--   * Saved zeros whose note says the count could not be confirmed become null (hourly reviews and
--     published day reports). On 5 Nov 2026 that was all 82 saved values, all with such a note.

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
      -- 0192: a value saved as null means the reviewer could not confirm the count that hour.
      -- It is kept (the hour shows as not confirmed) but never added in; total is null while
      -- no hour was confirmed, so the owner sees "not confirmed" instead of a false zero.
      select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'total', k.total,
                                          'confirmed_hours', k.confirmed_hours, 'hours', k.hours)
                       order by k.key)
        from (
          select m->>'key' key,
                 coalesce(max(srm.label), m->>'key') label,
                 sum((m->>'value')::numeric) filter (where jsonb_typeof(m->'value')='number') total,
                 count(*) filter (where jsonb_typeof(m->'value')='number') confirmed_hours,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text, m->'value') hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'metrics')='array' then r.review->'metrics' else '[]'::jsonb end) m
            left join public.site_review_metrics srm on srm.site_id=r.site_id and srm.key=m->>'key'
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and jsonb_typeof(m->'value') in ('number','null')
           group by m->>'key') k), '[]'::jsonb));
end
$function$;
revoke all on function public.wl_my_room_occupancy(uuid,date) from public, anon;
grant execute on function public.wl_my_room_occupancy(uuid,date) to authenticated;

create or replace function public.wl_review_publish_day(p_site_id uuid, p_date date, p_summary text,
  p_highlights jsonb, p_action_items jsonb, p_custom_metrics jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare v_res jsonb;
begin
  if jsonb_typeof(coalesce(p_custom_metrics,'[]')) <> 'array' or jsonb_array_length(coalesce(p_custom_metrics,'[]')) > 10 then
    raise exception 'custom_metrics must be an array of at most 10 items' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_custom_metrics,'[]')) m
              where coalesce(m->>'key','') !~ '^[a-z][a-z0-9_]{2,40}$'
                 or coalesce(m->>'label','') = ''
                 or jsonb_typeof(m->'value') not in ('number','null')) then
    raise exception 'each custom metric needs a key, a label and a numeric value (null when not confirmed)' using errcode='22023';
  end if;
  v_res := public.wl_review_publish_day(p_site_id,p_date,p_summary,p_highlights,p_action_items);
  update public.report_snapshots
     set payload = payload || jsonb_build_object('custom_metrics',coalesce(p_custom_metrics,'[]'::jsonb))
   where id=(v_res->>'report_id')::uuid and site_id=p_site_id;
  return v_res;
end
$function$;
revoke all on function public.wl_review_publish_day(uuid,date,text,jsonb,jsonb,jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_publish_day(uuid,date,text,jsonb,jsonb,jsonb) to watchlog_reviewer;
  end if;
end $$;

-- Data: unconfirmed zeros become null.
update public.chatgpt_hourly_reviews r
   set review = jsonb_set(r.review, '{metrics}', (
         select jsonb_agg(case when jsonb_typeof(m->'value')='number' and (m->>'value')::numeric = 0
                                    and coalesce(m->>'note','') ~* '(confirm|uncertain|unclear|obscur|could not|cannot|can.t|not establish|not reliabl|unequivocal|definite)'
                               then jsonb_set(m, '{value}', 'null'::jsonb) else m end order by o)
           from jsonb_array_elements(r.review->'metrics') with ordinality e(m, o)))
 where jsonb_typeof(r.review->'metrics')='array'
   and exists (select 1 from jsonb_array_elements(r.review->'metrics') m
                where jsonb_typeof(m->'value')='number' and (m->>'value')::numeric = 0
                  and coalesce(m->>'note','') ~* '(confirm|uncertain|unclear|obscur|could not|cannot|can.t|not establish|not reliabl|unequivocal|definite)');

update public.report_snapshots s
   set payload = jsonb_set(s.payload, '{custom_metrics}', (
         select jsonb_agg(case when jsonb_typeof(m->'value')='number' and (m->>'value')::numeric = 0
                                    and coalesce(m->>'note','') ~* '(confirm|uncertain|unclear|obscur|could not|cannot|can.t|not establish|not reliabl|unequivocal|definite)'
                               then jsonb_set(m, '{value}', 'null'::jsonb) else m end order by o)
           from jsonb_array_elements(s.payload->'custom_metrics') with ordinality e(m, o)))
 where jsonb_typeof(s.payload->'custom_metrics')='array'
   and exists (select 1 from jsonb_array_elements(s.payload->'custom_metrics') m
                where jsonb_typeof(m->'value')='number' and (m->>'value')::numeric = 0
                  and coalesce(m->>'note','') ~* '(confirm|uncertain|unclear|obscur|could not|cannot|can.t|not establish|not reliabl|unequivocal|definite)');
