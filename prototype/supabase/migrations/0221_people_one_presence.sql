-- 0221 One presence for every page (2026-11-11, owner feedback on the Al-Khalid People pages).
--
-- Before: Attendance, Productivity, Home, the daily report and Attention each worked out "time on site"
-- their own way (stretches joined within 60 minutes, 15 minutes per sighting, first/last only), so one
-- page said 6h 41m and another 5 minutes for the same person and day.
-- Now: wl_people_presence is the only definition, and every people figure reads it:
--   on site     = first recognised -> last recognised that day (site time)
--   in hours    = the part of that inside opening hours (working days)
--   after close = from closing to the last recognition (working days); a whole visit on a non-working day
--                 counts as outside working hours
-- A stay of 30 minutes or more after closing, or any visit on a non-working day, is a "late stay": it is
-- listed on Home, in the daily report and as a Staff item in Attention, so the owner can let that person
-- start later the next day or ask why they stayed.
-- Read model only; the one table change widens notification_reads.source_kind with 'people'.

create or replace function public.wl_people_presence(p_site_id uuid, p_from date, p_to date)
returns table(person_id uuid, day date, working boolean, first_seen timestamptz, last_seen timestamptz, times int,
              minutes_on_site int, minutes_in_hours int, minutes_before_open int, minutes_after_close int, minutes_outside int)
language sql stable security definer set search_path = public, pg_temp as $$
  with ctx as (
    select s.tenant_id, coalesce(nullif(s.timezone, ''), 'Asia/Karachi') as tz, b.open_time as o, b.close_time as c,
           coalesce(b.working_days, '{1,2,3,4,5}') as wd
      from sites s left join site_business_context b on b.site_id = s.id where s.id = p_site_id
  ), agg as (
    select f.person_id, (f.seen_at at time zone ctx.tz)::date as d, min(f.seen_at) as a, max(f.seen_at) as b, count(*)::int as n
      from face_sightings f cross join ctx
     where f.site_id = p_site_id and f.tenant_id = ctx.tenant_id and f.status = 'match' and f.person_id is not null
       and f.seen_at >= (p_from::text || ' 00:00')::timestamp at time zone ctx.tz
       and f.seen_at <  ((p_to + 1)::text || ' 00:00')::timestamp at time zone ctx.tz
     group by 1, 2
  )
  select g.person_id, g.d, w.working, g.a, g.b, g.n,
         round(extract(epoch from (g.b - g.a)) / 60)::int,
         case when w.working and w.o_at is not null and w.c_at > w.o_at
              then greatest(0, round(extract(epoch from (least(g.b, w.c_at) - greatest(g.a, w.o_at))) / 60))::int end,
         case when w.working and w.o_at is not null
              then greatest(0, round(extract(epoch from (least(g.b, w.o_at) - g.a)) / 60))::int end,
         case when w.working and w.c_at is not null
              then greatest(0, round(extract(epoch from (g.b - greatest(g.a, w.c_at))) / 60))::int end,
         case when not w.working then round(extract(epoch from (g.b - g.a)) / 60)::int
              when w.o_at is null or w.c_at is null then null
              else (greatest(0, round(extract(epoch from (least(g.b, w.o_at) - g.a)) / 60))
                  + greatest(0, round(extract(epoch from (g.b - greatest(g.a, w.c_at))) / 60)))::int end
    from agg g cross join ctx
    cross join lateral (
      select extract(isodow from g.d)::int = any(ctx.wd) as working,
             case when ctx.o is not null then (g.d::text || ' ' || ctx.o::text)::timestamp at time zone ctx.tz end as o_at,
             case when ctx.c is not null then (g.d::text || ' ' || ctx.c::text)::timestamp at time zone ctx.tz end as c_at) w
$$;
revoke all on function public.wl_people_presence(uuid, date, date) from public, anon, authenticated;

-- Late stays for one site in a period: staff only, 30+ minutes after closing or any non-working-day visit.
create or replace function public.wl_people_late_stays(p_site_id uuid, p_from date, p_to date)
returns table(person_id uuid, name text, day date, working boolean, last_seen timestamptz, minutes_after int)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.person_id, p.display_name, x.day, x.working, x.last_seen,
         case when x.working then x.minutes_after_close else x.minutes_on_site end
    from public.wl_people_presence(p_site_id, p_from, p_to) x
    join people p on p.id = x.person_id and p.role = 'staff' and p.active
   where (x.working and coalesce(x.minutes_after_close, 0) >= 30) or not x.working
$$;
revoke all on function public.wl_people_late_stays(uuid, date, date) from public, anon, authenticated;

create or replace function public.wl_my_attendance(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_open time; v_close time;
        v_working boolean; v_days int[]; v_month date; v_month_working int;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(s.timezone, ''), 'Asia/Karachi'), b.open_time, b.close_time, coalesce(b.working_days, '{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_days
    from sites s left join site_business_context b on b.site_id = s.id where s.id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_working := extract(isodow from v_day)::int = any(v_days);
  v_month := date_trunc('month', v_day)::date;
  select count(*) into v_month_working from generate_series(v_month, v_day, interval '1 day') d where extract(isodow from d)::int = any(v_days);
  return jsonb_build_object(
    'date', v_day, 'working_day', v_working,
    'open', to_char(v_open, 'HH24:MI'), 'close', to_char(v_close, 'HH24:MI'),
    'month_working_days', v_month_working,
    'method', 'first recognised to last recognised, site time',
    'people', coalesce((
      select jsonb_agg(row order by row->>'name') from (
        select jsonb_build_object(
                 'person_id', p.id, 'name', p.display_name, 'role', p.role,
                 'present', x.first_seen is not null,
                 'arrived', to_char(x.first_seen at time zone v_tz, 'HH24:MI'),
                 'left', to_char(x.last_seen at time zone v_tz, 'HH24:MI'),
                 'times', coalesce(x.times, 0),
                 'minutes_on_site', coalesce(x.minutes_on_site, 0),
                 'minutes_in_hours', x.minutes_in_hours,
                 'minutes_after_close', x.minutes_after_close,
                 'minutes_before_open', x.minutes_before_open,
                 'late_stay', x.first_seen is not null and ((x.working and coalesce(x.minutes_after_close, 0) >= 30) or not x.working),
                 -- Kept for older screens; the page no longer labels people late from recognition times.
                 'late', false, 'left_early', false,
                 'days_present_month', (select count(*) from public.wl_people_presence(p_site_id, v_month, v_day) m where m.person_id = p.id)) row
          from people p
          left join public.wl_people_presence(p_site_id, v_day, v_day) x on x.person_id = p.id
         where p.tenant_id = v_tenant and p.active and p.role = 'staff'
           and (p.site_ids is null or p_site_id = any(p.site_ids))) q), '[]'::jsonb));
end $$;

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
      'staffed_hours', (select round(coalesce(sum(minutes_in_hours), 0) / 60.0, 1) from pr
                         join people p on p.id = pr.person_id and p.role = 'staff'),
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

-- Daily report people block (0212): same presence; late stays listed; no "late arrival" guess.
create or replace function public.wl_people_day_summary(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_tz text; v_from timestamptz; v_out jsonb;
begin
  select s.tenant_id, coalesce(nullif(s.timezone, ''), 'Asia/Karachi') into v_tenant, v_tz from sites s where s.id = p_site_id;
  if not exists (select 1 from site_people_settings where site_id = p_site_id and enabled) then
    return null;
  end if;
  v_from := (p_date::text || ' 00:00')::timestamp at time zone v_tz;
  with staff as (
    select p.id from people p
     where p.tenant_id = v_tenant and p.active and p.role = 'staff' and (p.site_ids is null or p_site_id = any(p.site_ids))
  ), pr as (
    select x.* from public.wl_people_presence(p_site_id, p_date, p_date) x join staff on staff.id = x.person_id
  )
  select jsonb_build_object(
    'date', p_date,
    'on_list', (select count(*) from staff),
    'present', (select count(*) from pr),
    'late', null, 'left_early', null,
    'stayed_late', coalesce((select jsonb_agg(jsonb_build_object('name', l.name, 'until', to_char(l.last_seen at time zone v_tz, 'HH24:MI'),
                                                                 'minutes_after', l.minutes_after, 'working_day', l.working) order by l.last_seen desc)
                               from public.wl_people_late_stays(p_site_id, p_date, p_date) l), '[]'::jsonb),
    'visitors', (select count(distinct s.visitor_key) from face_sightings s
                  where s.site_id = p_site_id and s.status = 'visitor' and s.visitor_key is not null
                    and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'to_confirm', (select count(*) from face_sightings s
                    where s.site_id = p_site_id and s.status = 'possible' and s.confirmed_at is null
                      and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'))
    into v_out;
  return v_out;
end $$;

-- How much the cameras could recognise in a period (camera views checked, clear faces, named, too small),
-- per camera and per person. Read-only.
create or replace function public.wl_my_people_recognition(p_site_id uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_a timestamptz; v_b timestamptz;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'choose a period of up to 62 days' using errcode = '22023'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_a := (p_from::text || ' 00:00')::timestamp at time zone v_tz;
  v_b := ((p_to + 1)::text || ' 00:00')::timestamp at time zone v_tz;
  return (
    with pics as (
      select camera_id, count(*) n from snapshots where site_id = p_site_id and captured_at >= v_a and captured_at < v_b group by 1
    ), faces as (
      select camera_id, status, person_id, seen_at from face_sightings
       where site_id = p_site_id and tenant_id = v_tenant and seen_at >= v_a and seen_at < v_b
    ), small as (
      select camera_id, count(*) n from face_glimpses where site_id = p_site_id and seen_at >= v_a and seen_at < v_b group by 1
    )
    select jsonb_build_object(
      'from', p_from, 'to', p_to,
      'views', coalesce((select sum(n) from pics), 0),
      'faces_clear', (select count(*) from faces),
      'faces_small', coalesce((select sum(n) from small), 0),
      'named', (select count(*) from faces where status = 'match'),
      'unsure', (select count(*) from faces where status = 'possible'),
      'visitors', (select count(*) from faces where status = 'visitor'),
      'last_named_day', (select max((seen_at at time zone v_tz)::date) from face_sightings
                          where site_id = p_site_id and tenant_id = v_tenant and status = 'match' and seen_at < v_b),
      'cameras', coalesce((
        select jsonb_agg(jsonb_build_object('camera', c.name, 'views', coalesce(pc.n, 0),
                 'faces_clear', (select count(*) from faces f where f.camera_id = c.id),
                 'faces_small', coalesce(sm.n, 0),
                 'named', (select count(*) from faces f where f.camera_id = c.id and f.status = 'match'))
               order by (select count(*) from faces f where f.camera_id = c.id) desc, c.name)
          from cameras c left join pics pc on pc.camera_id = c.id left join small sm on sm.camera_id = c.id
         where c.site_id = p_site_id and coalesce(pc.n, 0) > 0), '[]'::jsonb),
      'people', coalesce((
        select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', p.display_name, 'times', z.n,
                 'first_seen', z.a, 'last_seen', z.b, 'days', z.d) order by p.display_name)
          from (select person_id, count(*) n, min(seen_at) a, max(seen_at) b, count(distinct (seen_at at time zone v_tz)::date) d
                  from faces where status = 'match' group by 1) z
          join people p on p.id = z.person_id), '[]'::jsonb))
  );
end $$;
revoke all on function public.wl_my_people_recognition(uuid, date, date) from public, anon;
grant execute on function public.wl_my_people_recognition(uuid, date, date) to authenticated;

alter table public.notification_reads drop constraint if exists notification_reads_source_kind_check;
alter table public.notification_reads add constraint notification_reads_source_kind_check
  check (source_kind = any (array['incident','report','health','answer','review','people']));

-- Attention: Staff items (late stays). Bodies below are the live 0207 functions plus the 'people' parts.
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
        end) as body,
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

CREATE OR REPLACE FUNCTION public.wl_notification_mark_read(p_source_kind text, p_source_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_site uuid;
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  if p_source_kind='incident' then
    select site_id into v_site from operations_incidents
     where tenant_id=v_tenant and id::text=p_source_id;
  elsif p_source_kind='report' then
    select site_id into v_site from report_snapshots
     where tenant_id=v_tenant and id::text=p_source_id;
  elsif p_source_kind='health' then
    select site_id into v_site from operational_faults
     where tenant_id=v_tenant and id::text=p_source_id;
  elsif p_source_kind='answer' then
    select site_id into v_site from review_requests
     where tenant_id=v_tenant and user_id=v_user and id::text=p_source_id;
  elsif p_source_kind='review' then
    select site_id into v_site from event_review_moments
     where tenant_id=v_tenant and attention in ('medium','high') and id::text=p_source_id;
  elsif p_source_kind='people' then
    select s.id into v_site from sites s
     where s.tenant_id=v_tenant and s.id::text=split_part(p_source_id,'|',1)
       and exists (select 1 from people p where p.tenant_id=v_tenant and p.id::text=split_part(p_source_id,'|',2));
  else
    raise exception 'unsupported notification type' using errcode='22023';
  end if;
  if v_site is null then
    raise exception 'notification not found in your account' using errcode='42501';
  end if;

  insert into notification_reads(tenant_id,user_id,site_id,source_kind,source_id,read_at)
  values(v_tenant,v_user,v_site,p_source_kind,p_source_id,now())
  on conflict(user_id,source_kind,source_id)
  do update set read_at=excluded.read_at,site_id=excluded.site_id,tenant_id=excluded.tenant_id;

  return jsonb_build_object('ok',true);
end $$;

CREATE OR REPLACE FUNCTION public.wl_notifications_mark_all_read(p_site_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_rows int := 0;
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  if p_site_id is not null and not exists(
    select 1 from sites where id=p_site_id and tenant_id=v_tenant
  ) then
    raise exception 'site not in your account' using errcode='42501';
  end if;

  insert into notification_reads(tenant_id,user_id,site_id,source_kind,source_id,read_at)
  select v_tenant,v_user,x.site_id,x.kind,x.id,now()
  from (
    select i.site_id,'incident'::text kind,i.id::text id
      from operations_incidents i
     where i.tenant_id=v_tenant and (p_site_id is null or i.site_id=p_site_id)
       and coalesce(i.incident_started_at,i.occurred_at,i.opened_at)>=now()-interval '90 days'
    union
    select r.site_id,'report',r.id::text
      from report_snapshots r
     where r.tenant_id=v_tenant and (p_site_id is null or r.site_id=p_site_id)
       and r.generated_at>=now()-interval '90 days'
    union
    select f.site_id,'health',f.id::text
      from operational_faults f
     where f.tenant_id=v_tenant and f.state<>'resolved'
       and (p_site_id is null or f.site_id=p_site_id)
       and f.opened_at>=now()-interval '90 days'
    union
    select q.site_id,'answer',q.id::text
      from review_requests q
     where q.tenant_id=v_tenant and q.user_id=v_user and q.status='answered'
       and (p_site_id is null or q.site_id=p_site_id)
       and q.answered_at>=now()-interval '90 days'
    union
    select m.site_id,'review',m.id::text
      from event_review_moments m
     where m.tenant_id=v_tenant and m.attention in ('medium','high')
       and (p_site_id is null or m.site_id=p_site_id)
       and m.reviewed_at>=now()-interval '90 days'
    union
    select st.id,'people',st.id::text||'|'||l.person_id::text||'|'||l.day::text
      from sites st
      cross join lateral public.wl_people_late_stays(st.id, (now() at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'))::date - 13,
                                                      (now() at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'))::date) l
     where st.tenant_id=v_tenant and (p_site_id is null or st.id=p_site_id)
  ) x
  on conflict(user_id,source_kind,source_id)
  do update set read_at=excluded.read_at,site_id=excluded.site_id,tenant_id=excluded.tenant_id;

  get diagnostics v_rows=row_count;
  return jsonb_build_object('ok',true,'marked',v_rows);
end $$;

