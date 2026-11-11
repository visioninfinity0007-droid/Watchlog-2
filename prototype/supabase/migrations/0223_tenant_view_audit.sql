-- 0223 — Tenant view audit fixes (11 Nov 2026). Every owner page reads the same figures:
--
--   * wl_portal_overview: faster (no all-time event counts), cameras = monitored cameras only (old
--     recorder profile duplicates are never cameras), camera problems come from camera health (the same
--     source as System Health), not from raw recorder alerts that flap thousands of times a day.
--   * wl_site_health_details: recorder alerts are summed per camera and type (count, first, last), not
--     sent one row each (125,696 rows / 32 MB for Al-Khalid's week).
--   * wl_my_headcount: "staff on site now" only for today; most_at_once = the most people seen at once in
--     one room that day (the same figure as the room chart), next to visitors whose face was seen.
--   * wl_my_room_occupancy: an hour also counts the people recognised there (by face or look), and says
--     when the recorder detected someone the hour's count could not confirm (a dark view), instead of 0.
--   * wl_site_alert_counts / wl_my_alert_counts: one count of the day's alerts (raised, still open,
--     checked and closed) for the report, Home and the Incidents page; saved into each daily report.
--   * wl_notifications: an alert names the staff recognised at that camera at that time.
--   * wl_raise_detection_incidents: the first 30 minutes after closing are staff leaving, not after-hours
--     presence (the same 30 minutes as a late stay).
--   * wl_onboarding_status: owner wording ("Review the recommended setup").

-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_portal_overview(p_days integer default 7)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant uuid := wl_my_tenant();
  v_days int := least(greatest(coalesce(p_days, 7), 1), 90);
  v_from timestamptz := now() - make_interval(days => v_days);
begin
  if v_tenant is null then return jsonb_build_object('tenant', null); end if;
  return (
    with cams as (
      select c.id, c.site_id, public.wl_camera_label(c.id) as name
        from cameras c
       where c.tenant_id = v_tenant and c.is_configured and coalesce(c.is_canonical, true) and c.channel !~ '^legacy-'
    ), ev as (
      select e.id, e.agent_id, e.camera_id, e.site_id, e.event_type, e.device_ts, e.received_at
        from events e join sites s on s.id = e.site_id and s.tenant_id = v_tenant
       where e.device_ts >= v_from
         and e.event_type not in ('tamper','tamper_end')        -- recorder alarm flaps are not activity
    ), ranked as (
      select a.*, s.name as site_name, coalesce(s.multi_agent_enabled, false) as multi,
             row_number() over (partition by a.site_id order by a.enrolled_at desc nulls last, a.id desc) as rn
        from agents a join sites s on s.id = a.site_id
       where a.tenant_id = v_tenant and coalesce(a.device_driver, '') <> 'recorder-push'
    ), auth as (select * from ranked where multi or rn = 1)
    select jsonb_build_object(
      'tenant', (select jsonb_build_object('id', t.id, 'name', t.name) from tenants t where t.id = v_tenant),
      'window_days', v_days,
      'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'timezone', s.timezone) order by s.name), '[]'::jsonb)
                  from sites s where s.tenant_id = v_tenant),
      'agents', (select coalesce(jsonb_agg(jsonb_build_object(
                   'agent_id', a.id, 'site', a.site_name, 'hostname', a.hostname, 'last_seen_at', a.last_seen_at,
                   'agent_version', a.agent_version, 'device_vendor', a.device_vendor, 'device_model', a.device_model,
                   'device_driver', a.device_driver,
                   'event_count', (select count(*) from ev where ev.agent_id = a.id),
                   'last_event_at', (select max(e.device_ts) from events e where e.site_id = a.site_id and e.agent_id = a.id
                                       and e.device_ts > now() - interval '2 days'))
                   order by a.last_seen_at desc nulls last), '[]'::jsonb) from auth a),
      'totals', jsonb_build_object('events', (select count(*) from ev), 'cameras', (select count(*) from cams),
                                   'sites', (select count(*) from sites s where s.tenant_id = v_tenant)),
      'by_type', (select coalesce(jsonb_agg(jsonb_build_object('event_type', et, 'count', n) order by n desc), '[]'::jsonb)
                    from (select event_type et, count(*) n from ev group by 1) x),
      'by_camera', (select coalesce(jsonb_agg(jsonb_build_object('camera', cam, 'site', st, 'count', n) order by n desc), '[]'::jsonb)
                      from (select cams.name cam, s.name st, count(*) n
                              from ev join cams on cams.id = ev.camera_id join sites s on s.id = ev.site_id group by 1, 2) x),
      'by_hour', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'count', n) order by h), '[]'::jsonb)
                    from (select extract(hour from ev.device_ts at time zone s.timezone)::int h, count(*) n
                            from ev join sites s on s.id = ev.site_id group by 1) y),
      'recent', (select coalesce(jsonb_agg(to_jsonb(r) order by r.received_at desc), '[]'::jsonb)
                   from (select e.id as event_id, e.device_ts, e.received_at, e.event_type, cams.name as camera, s.name as site,
                                exists (select 1 from snapshots sn where sn.event_id = e.id) as has_snapshot
                           from events e join sites s on s.id = e.site_id left join cams on cams.id = e.camera_id
                          where e.tenant_id = v_tenant and e.event_type not in ('tamper','tamper_end')
                          order by e.received_at desc limit 20) r),
      'health', jsonb_build_object(
        'offline_agents', (select coalesce(jsonb_agg(jsonb_build_object('hostname', a.hostname, 'site', a.site_name, 'last_seen_at', a.last_seen_at)), '[]'::jsonb)
                             from auth a where a.last_seen_at is null or a.last_seen_at < now() - interval '30 minutes'),
        'silent_cameras', (select coalesce(jsonb_agg(jsonb_build_object('camera', q.name, 'site', q.site,
                                     'hours_silent', round(extract(epoch from now() - q.last_at) / 3600.0, 1))), '[]'::jsonb)
                             from (select cams.name, s.name site,
                                          coalesce((select max(e.device_ts) from events e where e.camera_id = cams.id), c.created_at) last_at
                                     from cams join cameras c on c.id = cams.id join sites s on s.id = cams.site_id) q
                            where q.last_at < now() - interval '24 hours'),
        -- the same source as System Health: a camera whose health is not operational now
        'faults_24h', (select coalesce(jsonb_agg(jsonb_build_object('event_type', coalesce(h.reason_code, h.health_state),
                                  'camera', cams.name, 'count', 1, 'since', h.last_change_at)), '[]'::jsonb)
                         from cams join camera_health h on h.camera_id = cams.id
                        where h.health_state is distinct from 'operational')),
      'open_codes', (select coalesce(jsonb_agg(jsonb_build_object('code', ec.code, 'site', s.name, 'expires_at', ec.expires_at)), '[]'::jsonb)
                       from enrollment_codes ec join sites s on s.id = ec.site_id
                      where ec.tenant_id = v_tenant and ec.used_at is null and ec.expires_at > now()))
  );
end $$;

-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_site_health_details(p_days integer default 7)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant uuid := wl_my_tenant();
  v_days int := least(greatest(coalesce(p_days, 7), 1), 90);
begin
  if v_tenant is null then return jsonb_build_object('cameras', '[]'::jsonb, 'faults', '[]'::jsonb); end if;
  return jsonb_build_object(
    'cameras', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'site_id', s.id, 'site', s.name, 'channel', c.channel, 'camera', public.wl_camera_label(c.id),
        'last_activity_at', q.last_activity_at,
        'hours_since_activity', case when q.last_activity_at is null then null
                                     else round(extract(epoch from (now() - q.last_activity_at)) / 3600.0, 1) end,
        'activity_state', case when q.last_activity_at is null then 'never'
                               when q.last_activity_at < now() - interval '24 hours' then 'silent' else 'active' end,
        'health_state', h.health_state)
        order by s.name, c.channel)
        from cameras c join sites s on s.id = c.site_id
        left join camera_health h on h.camera_id = c.id
        left join lateral (select max(e.device_ts) as last_activity_at from events e where e.camera_id = c.id) q on true
       where c.tenant_id = v_tenant and c.is_configured and coalesce(c.is_canonical, true) and c.channel !~ '^legacy-'), '[]'::jsonb),
    -- one row per camera and alert type: how many times, first and last (device_ts = last, as before)
    'faults', coalesce((
      select jsonb_agg(jsonb_build_object('site_id', f.site_id, 'site', f.site, 'camera_id', f.camera_id, 'camera', f.camera,
                                          'event_type', f.event_type, 'count', f.n, 'first_at', f.first_at, 'device_ts', f.last_at)
                       order by f.last_at desc)
        from (select g.site_id, s.name site, g.camera_id,
                     coalesce(case when g.camera_id is not null then public.wl_camera_label(g.camera_id) end, 'Unassigned camera') camera,
                     g.event_type, g.n, g.first_at, g.last_at
                from (select e.site_id, e.camera_id, e.event_type, count(*) n, min(e.device_ts) first_at, max(e.device_ts) last_at
                        from events e
                       where e.tenant_id = v_tenant                          -- events_tenant_type_ts_idx
                         and e.device_ts >= now() - make_interval(days => v_days)
                         and e.event_type in ('video_loss','tamper','disk_error','disk_full','offline')
                       group by 1, 2, 3) g
                join sites s on s.id = g.site_id
                left join cameras c on c.id = g.camera_id
               where g.camera_id is null or (c.is_configured and coalesce(c.is_canonical, true))) f), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_headcount(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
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
                                    regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', '') room,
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

-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_room_occupancy(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
      ), det as (       -- the recorder detected a person
        select e.camera_id cam, extract(hour from e.device_ts at time zone v_tz)::int h, count(*) n
          from public.events e join cams on cams.id = e.camera_id
         where e.site_id = p_site_id and e.event_type = 'person' and e.device_ts >= v_from and e.device_ts < v_from + interval '1 day'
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
                       'named', coalesce(cells.named, 0),
                       'detected', coalesce(det.n, 0) > 0)) hours
                from cells join cams on cams.id = cells.cam
                left join det on det.cam = cells.cam and det.h = cells.h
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

-- ---------------------------------------------------------------------------------------------
-- The day's alerts, counted once for every page: raised (everything the site's alert rules and the
-- review opened that day), open (still needs the owner), checked and closed (resolved or a false alarm).
create or replace function public.wl_site_alert_counts(p_site_id uuid, p_date date)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with b as (
    select ((p_date::text || ' 00:00')::timestamp at time zone coalesce(nullif(timezone, ''), 'Asia/Karachi')) a
      from sites where id = p_site_id
  ), i as (
    select i.status, i.severity from operations_incidents i, b
     where i.site_id = p_site_id and i.status <> 'candidate'
       and coalesce(i.incident_started_at, i.occurred_at, i.opened_at) >= b.a
       and coalesce(i.incident_started_at, i.occurred_at, i.opened_at) < b.a + interval '1 day'
  )
  select jsonb_build_object('date', p_date, 'raised', count(*),
                            'open', count(*) filter (where status in ('open', 'acknowledged')),
                            'closed', count(*) filter (where status in ('resolved', 'dismissed')),
                            'false_alarms', count(*) filter (where status = 'dismissed'),
                            'critical_open', count(*) filter (where status in ('open', 'acknowledged') and severity = 'critical'))
    from i
$$;

create or replace function public.wl_my_alert_counts(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from sites where id = p_site_id and tenant_id = wl_my_tenant()) then
    raise exception 'not authorized for this site' using errcode = '42501';
  end if;
  return public.wl_site_alert_counts(p_site_id, p_date);
end $$;

-- 0221 wl_notifications, plus the recognised staff on each alert.
CREATE OR REPLACE FUNCTION public.wl_notifications(p_site_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit,50),1),200);
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;

  if p_site_id is not null and not exists(
    select 1 from sites s where s.id=p_site_id and s.tenant_id=v_tenant
  ) then
    raise exception 'site not in your account' using errcode='42501';
  end if;

  return coalesce((
    with feed as (
      select
        'incident'::text as source_kind,
        i.id::text as source_id,
        i.site_id,
        s.name as site_name,
        coalesce(i.incident_started_at,i.occurred_at,i.opened_at) as created_at,
        coalesce(nullif(i.severity,''),'attention') as severity,
        -- 0205: the review's own words when it looked at this incident.
        coalesce(rm.title, public.wl_incident_title(i.incident_type)) as title,
        coalesce(rm.note, case
          when c.name is not null then public.wl_incident_body(i.incident_type, public.wl_camera_label(c.id))
          else 'Activity at this site needs review.'
        end) || coalesce(' Recognised: '||rn.names||'.', '') as body,
        '/incidents/?site='||i.site_id::text||'&incident='||i.id::text as href,
        -- 0207: incidents that carry the same review note are one item (the latest).
        coalesce('m'||rm.id::text, 'i'||i.id::text) as dedupe_key
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      left join lateral (
        select m.id, m.title, m.note from event_review_moments m
         where m.id in (select x::bigint from jsonb_array_elements_text(
                          case when jsonb_typeof(i.detail->'review_moments')='array' then i.detail->'review_moments' else '[]'::jsonb end) x)
           and m.attention in ('medium','high') and m.title is not null
         order by (m.attention='high') desc, m.id desc limit 1) rm on true
      -- 0223: staff recognised (by face or look) at this camera from 10 minutes before to 10 minutes after.
      left join lateral (
        select string_agg(distinct p.display_name, ', ') as names
          from face_sightings fs join people p on p.id=fs.person_id
         where fs.site_id=i.site_id and fs.camera_id=i.camera_id and fs.status='match'
           and fs.seen_at between coalesce(i.incident_started_at,i.occurred_at,i.opened_at) - interval '10 minutes'
                              and coalesce(i.incident_ended_at,i.last_activity_at,i.incident_started_at,i.opened_at) + interval '10 minutes') rn on true
      where i.tenant_id=v_tenant
        and (p_site_id is null or i.site_id=p_site_id)
        -- 0198/0202: only incidents the review opened (or nobody reviewed within 30 minutes); resolved, dismissed,
        -- acknowledged and still-being-checked ones
        -- leave Attention. The review's own medium/high items are listed below with their title and note.
        and i.status = 'open'
        and coalesce(i.incident_started_at,i.occurred_at,i.opened_at) >= now()-interval '90 days'

      union all

      select
        'report',
        r.id::text,
        r.site_id,
        s.name,
        r.generated_at,
        'info',
        'Daily report ready',
        'The WatchLog report for '||to_char(r.report_date,'FMDD FMMonth YYYY')||' is ready.',
        '/reports/?view=yesterday&date='||r.report_date::text||'&site='||r.site_id::text,
        null::text
      from report_snapshots r
      join sites s on s.id=r.site_id
      where r.tenant_id=v_tenant
        and (p_site_id is null or r.site_id=p_site_id)
        and r.generated_at >= now()-interval '90 days'

      union all

      select
        'health',
        f.id::text,
        f.site_id,
        s.name,
        f.opened_at,
        coalesce(nullif(f.severity,''),'warning'),
        case
          when f.fault_type='camera_input_unused'
            then 'No camera connected to input '||coalesce(c.physical_channel,c.channel,'')
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_offline'
            then public.wl_camera_label(c.id)||': camera disconnected'
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_not_verified'
            then public.wl_camera_label(c.id)||': status not confirmed'
          when f.camera_id is not null and c.name is not null
            then public.wl_camera_label(c.id)||' needs attention'
          else 'Site health needs attention'
        end,
        case
          when f.fault_type='camera_input_unused'
            then 'The recorder shows no camera on this input. Switch the input off, or tell WatchLog a camera should be here.'
          when f.fault_type='camera_offline'
            then 'The recorder has lost this camera. Check the camera''s power and cable.'
          when f.fault_type='camera_not_verified'
            then 'WatchLog could not confirm this camera''s status recently.'
          else initcap(replace(coalesce(nullif(f.fault_type,''),nullif(f.reason_code,''),'Monitoring issue'),'_',' '))
        end,
        '/site-health/?site='||f.site_id::text,
        null::text
      from operational_faults f
      join sites s on s.id=f.site_id
      left join cameras c on c.id=f.camera_id
      where f.tenant_id=v_tenant
        and f.state<>'resolved'
        and (p_site_id is null or f.site_id=p_site_id)
        and f.opened_at >= now()-interval '90 days'

      union all

      -- 0181: an answered Ask WatchLog review request, for the person who asked.
      select
        'answer',
        q.id::text,
        q.site_id,
        s.name,
        q.answered_at,
        'info',
        'Your question has been answered',
        left(q.question,140),
        '/ai/?site='||q.site_id::text||'&conversation='||q.conversation_id::text,
        null::text
      from review_requests q
      join sites s on s.id=q.site_id
      where q.tenant_id=v_tenant
        and q.user_id=v_user
        and q.status='answered'
        and (p_site_id is null or q.site_id=p_site_id)
        and q.answered_at >= now()-interval '90 days'

      union all

      -- 0184: a reviewed moment that needs attention, for everyone at the site.
      select
        'review',
        m.id::text,
        m.site_id,
        s.name,
        m.reviewed_at,
        case when m.attention='high' then 'critical' else 'warning' end,
        m.title,
        m.note,
        '/incidents/?site='||m.site_id::text||'&moment='||m.id::text,
        null::text
      from event_review_moments m
      join sites s on s.id=m.site_id
      where m.tenant_id=v_tenant
        and m.attention in ('medium','high')
        and (p_site_id is null or m.site_id=p_site_id)
        and m.reviewed_at >= now()-interval '90 days'
        -- 0205: a moment that belongs to an incident is shown once, as that incident.
        and not exists (select 1 from operations_incidents i2
                         where i2.site_id=m.site_id
                           and i2.detail ? 'review_moments'
                           and i2.detail->'review_moments' @> to_jsonb(m.id))

      union all

      -- 0221: a member of staff stayed 30+ minutes after closing, or came in on a non-working day.
      select
        'people',
        st.id::text||'|'||l.person_id::text||'|'||l.day::text,
        st.id,
        st.name,
        l.last_seen,
        'warning',
        l.name||case when l.working then ' stayed until '||lower(to_char(l.last_seen at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'),'FMHH12:MI am'))
                     else ' was on site on '||trim(to_char(l.day,'Day')) end,
        case when l.working
             then (case when l.minutes_after>=60 then (l.minutes_after/60)::text||'h '||lpad((l.minutes_after%60)::text,2,'0')||'m' else l.minutes_after::text||' min' end)
                  ||' after closing. If this was agreed, you can let them start later tomorrow; if not, ask why they stayed.'
             else 'This is not a working day. Check whether this visit was agreed.' end,
        '/people/?site='||st.id::text||'&tab=today&date='||l.day::text,
        null::text
      from sites st
      cross join lateral public.wl_people_late_stays(st.id, (now() at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'))::date - 13,
                                                      (now() at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'))::date) l
      where st.tenant_id=v_tenant
        and (p_site_id is null or st.id=p_site_id)
        and exists (select 1 from site_people_settings sp where sp.site_id=st.id and sp.enabled)
    ),
    once as (
      select distinct on (coalesce(feed.dedupe_key, feed.source_kind||':'||feed.source_id)) feed.*
        from feed
       order by coalesce(feed.dedupe_key, feed.source_kind||':'||feed.source_id), feed.created_at desc
    ),
    ranked as (
      select feed.*, (nr.id is not null) as is_read
      from once as feed
      left join notification_reads nr
        on nr.tenant_id=v_tenant
       and nr.user_id=v_user
       and nr.source_kind=feed.source_kind
       and nr.source_id=feed.source_id
      order by feed.created_at desc
      limit v_limit
    )
    select jsonb_agg(jsonb_build_object(
      'kind',source_kind,
      'id',source_id,
      'site_id',site_id,
      'site_name',site_name,
      'created_at',created_at,
      'severity',severity,
      'title',title,
      'body',body,
      'href',href,
      'read',is_read
    ) order by created_at desc)
    from ranked
  ),'[]'::jsonb);
end
$$;

-- owner wording
CREATE OR REPLACE FUNCTION public.wl_onboarding_status(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_tenant uuid := wl_assert_my_site(p_site_id);
  v_agents int; v_online boolean; v_has_recorder boolean; v_cams int; v_events int;
  v_ctx boolean; v_steps jsonb;
begin
  select count(*), bool_or(a.last_seen_at > now() - interval '3 min'),
         bool_or(a.device_model is not null or a.device_vendor is not null)
    into v_agents, v_online, v_has_recorder from agents a where a.site_id = p_site_id;
  select count(*) into v_cams from cameras where site_id = p_site_id;
  select count(*) into v_events from events where site_id = p_site_id;
  v_ctx := exists (select 1 from site_business_context where site_id = p_site_id);
  select coalesce(steps,'{}'::jsonb) into v_steps from site_onboarding where site_id = p_site_id;

  return jsonb_build_object(
    'site_id', p_site_id,
    'steps', jsonb_build_array(
      jsonb_build_object('key','connect_agent','label','Connect the site agent','done', v_agents > 0, 'source','derived'),
      jsonb_build_object('key','discover_recorder','label','Recorder identified','done', coalesce(v_has_recorder,false), 'source','derived'),
      jsonb_build_object('key','discover_cameras','label','Cameras discovered','done', v_cams > 0, 'source','derived'),
      jsonb_build_object('key','map_cameras','label','Name & map cameras','done', coalesce((v_steps->>'cameras_mapped')::boolean,false), 'source','business'),
      jsonb_build_object('key','business_context','label','Give business context','done', v_ctx, 'source','business'),
      jsonb_build_object('key','recommendation','label','Review the recommended setup','done', coalesce((v_steps->>'recommendation_reviewed')::boolean,false), 'source','business'),
      jsonb_build_object('key','approval','label','Approve configuration','done', coalesce((v_steps->>'approved')::boolean,false), 'source','business'),
      jsonb_build_object('key','monitoring','label','Monitoring live','done', coalesce(v_online,false) and v_cams > 0 and v_events > 0, 'source','derived')),
    'context_captured', v_ctx,
    'events_flowing', v_events > 0);
end $$;

-- daily report: saves the day's alert counts
CREATE OR REPLACE FUNCTION public.wl_generate_daily_report(p_site_id uuid, p_date date DEFAULT NULL::date, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_site public.sites;
  v_ctx public.site_business_context;
  v_is_restaurant boolean;
  v_local_now timestamp;
  v_date date;
  v_existing uuid;
  v_payload jsonb;
  v_inf text;
  v_id uuid;
  v_rev int;
begin
  select * into v_site from public.sites where id=p_site_id;
  if v_site.id is null then raise exception 'no such site' using errcode='22023'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id;
  v_is_restaurant:=coalesce(v_ctx.site_type,v_site.site_type,'other')='restaurant';
  v_local_now:=now() at time zone v_site.timezone;

  if p_date is not null then
    v_date:=p_date;
  elsif v_is_restaurant
    and coalesce(v_ctx.overnight,false)
    and v_ctx.open_time is not null
    and v_ctx.close_time is not null
    and v_ctx.close_time<=v_ctx.open_time
    and v_local_now::time<v_ctx.open_time then
      v_date:=v_local_now::date-1;
  else
    v_date:=v_local_now::date;
  end if;

  -- 0177: a snapshot saved while its day was still in progress (meta.partial_day) is not final.
  -- It is rebuilt on the next request instead of being frozen as the day's report.
  select id into v_existing
    from public.report_snapshots
   where site_id=p_site_id and report_date=v_date
     and not coalesce((payload->'meta'->>'partial_day')::boolean,false);
  if v_existing is not null and not p_force then
    return (select jsonb_build_object(
      'report_id',id,'frozen',true,'revision',revision,
      'generated_at',generated_at,'payload',payload)
      from public.report_snapshots where id=v_existing);
  end if;

  v_payload:=public.wl_daily_intelligence(p_site_id,v_date,true);
  -- 0223: the day's alerts counted once (raised / open / checked and closed), the same as every page.
  v_payload:=v_payload||jsonb_build_object('alerts',public.wl_site_alert_counts(p_site_id,v_date));
  if v_is_restaurant then
    v_payload:=v_payload||jsonb_build_object(
      'restaurant',public.wl_restaurant_day(p_site_id,v_date)
    );
  end if;

  select version into v_inf
    from public.inference_config
   where site_id=p_site_id or site_id is null
   order by (site_id is not null) desc
   limit 1;

  insert into public.report_snapshots(
    tenant_id,site_id,report_date,payload,payload_schema,versions,coverage_ratio
  )
  values(
    v_site.tenant_id,p_site_id,v_date,v_payload,v_payload->>'schema',
    jsonb_build_object(
      'inference',coalesce(v_inf,'inference-v1'),
      'journeys','topology-v2',
      'day_state','state-machine-v1',
      'intelligence',v_payload->>'schema',
      'restaurant',case when v_is_restaurant then 'restaurant-day-v3' else null end
    ),
    (v_payload->'coverage'->>'coverage_ratio')::numeric
  )
  on conflict(site_id,report_date) do update
     set payload=excluded.payload,
         payload_schema=excluded.payload_schema,
         versions=excluded.versions,
         coverage_ratio=excluded.coverage_ratio,
         generated_at=now(),
         revision=public.report_snapshots.revision+1,
         delivery_status='pending',
         pdf_sha256=null,
         pdf_bytes=null
  returning id,revision into v_id,v_rev;

  return jsonb_build_object(
    'report_id',v_id,'frozen',false,'revision',v_rev,
    'generated_at',now(),'payload',v_payload
  );
end $$;

-- detection alerts: 30 minutes' grace after closing
CREATE OR REPLACE FUNCTION public.wl_raise_detection_incidents(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_cursor bigint; v_max bigint; v_alerts jsonb; v_opened int := 0; v_ended int := 0; r record;
begin
  insert into detection_incident_cursor (site_id, last_event_id)
  values (p_site_id, coalesce((select max(id) from events where site_id = p_site_id), 0))
  on conflict (site_id) do nothing;            -- a new site starts now, never with its backlog
  select last_event_id into v_cursor from detection_incident_cursor where site_id = p_site_id for update;
  select coalesce(max(id), v_cursor) into v_max from events
   where site_id = p_site_id and id > v_cursor and received_at > now() - interval '1 day';
  select coalesce(bc.notification_prefs->'priority_alerts', '[]'::jsonb) into v_alerts
    from site_business_context bc where bc.site_id = p_site_id;
  v_alerts := coalesce(v_alerts, '[]'::jsonb);

  for r in
    with d as (
      select e.id, e.camera_id, e.event_type, coalesce(e.device_ts, e.received_at) at,
             public.wl_camera_is_restricted(e.camera_id) restricted
        from events e join cameras c on c.id = e.camera_id and c.is_configured
       where e.site_id = p_site_id and e.id > v_cursor and e.id <= v_max
         and e.received_at > now() - interval '1 day'
         and e.event_type in ('person','object_removed','object_left')
         and not public.wl_event_not_activity(e.event_type, e.camera_id, e.payload)
    ), k as (
      select d.*, case
          when d.event_type in ('object_removed','object_left') then d.event_type
          when public.wl_site_in_hours(p_site_id, d.at) then null
          -- 0223: the first 30 minutes after closing are staff leaving (a late stay starts at 30 minutes)
          when public.wl_site_in_hours(p_site_id, d.at - interval '30 minutes') then null
          when d.restricted and v_alerts ? 'restricted_area_activity' then 'restricted_area_activity'
          when not d.restricted and v_alerts ? 'after_hours_presence' then 'after_hours_presence'
        end kind
        from d
    )
    select camera_id, kind, min(at) at, array_agg(id order by at, id) ids,
           max(case when event_type = 'person' then 'person' end) obj
      from k where kind is not null
     group by camera_id, kind
  loop
    perform public.wl_detection_incident(p_site_id, r.camera_id, r.kind,
              case when r.kind = 'restricted_area_activity' then 'critical' else 'attention' end,
              r.obj, r.at, r.ids);
    v_opened := v_opened + 1;
  end loop;

  update detection_incident_cursor set last_event_id = v_max, updated_at = now() where site_id = p_site_id;

  for r in
    select id, last_activity_at from operations_incidents
     where site_id = p_site_id and detail->>'source' = 'detection_rules'
       and lifecycle_state in ('active','escalated')
       and coalesce(last_activity_at, opened_at) < now() - interval '15 minutes'
  loop
    perform public.wl_end_operations_incident(r.id, r.last_activity_at, 30, 'quiet_15_minutes');
    v_ended := v_ended + 1;
  end loop;
  -- 0202: the review decides what reaches the owner; if no review arrives within 30 minutes (for example
  -- the review routine is down), the incident is opened anyway so nothing serious is missed.
  update operations_incidents i
     set status = 'open', detail = i.detail || jsonb_build_object('unreviewed_after_minutes', 30)
   where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules' and i.status = 'candidate'
     and i.opened_at < now() - interval '30 minutes'
     and not exists (select 1 from event_review_moments m
                      where m.site_id = i.site_id
                        and m.event_ids && (select array_agg(x::bigint) from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x));
  return jsonb_build_object('site_id', p_site_id, 'groups', v_opened, 'ended', v_ended);
end $$;

do $$
begin
  revoke all on function public.wl_site_alert_counts(uuid, date) from public, anon, authenticated;
  grant execute on function public.wl_site_alert_counts(uuid, date) to service_role;
  revoke all on function public.wl_my_alert_counts(uuid, date) from public, anon;
  grant execute on function public.wl_my_alert_counts(uuid, date) to authenticated;
end $$;
