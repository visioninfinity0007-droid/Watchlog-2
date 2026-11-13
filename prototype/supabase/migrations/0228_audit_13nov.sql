-- 0228 — Re-audit fixes (13 Nov 2026).
--
--   * Attention: no recorder channel numbers in titles and notes ("Armory Room (ch 6)" -> "Armory Room").
--   * The 30 minutes after closing are staff leaving (0223 rule) for the review's alerts too: a medium
--     moment there leaves Attention, a high one shows as a warning; alert-rule presence incidents there
--     leave Attention unless the review called them high (then 'attention', not critical).
--   * After-hours count (day facts, report "seen after hours") leaves out those 30 minutes.
--   * Day summary: today's activity is re-derived at most every 5 minutes per site (daily_derive_marks).
--   * wl_review_day_staff: the day compile gets who was recognised and who stayed late, so the report
--     can name them instead of "authorization not established".

create table if not exists public.daily_derive_marks (
  site_id uuid not null references public.sites(id) on delete cascade,
  day date not null,
  derived_at timestamptz not null default now(),
  primary key (site_id, day)
);
alter table public.daily_derive_marks enable row level security;
revoke all on table public.daily_derive_marks from public, anon, authenticated;

create or replace function public.wl_review_day_staff(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.wl_review_site_guard(p_site_id);
  return public.wl_people_day_summary(p_site_id, p_date);
end $$;
revoke all on function public.wl_review_day_staff(uuid, date) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'watchlog_reviewer') then
    grant execute on function public.wl_review_day_staff(uuid, date) to watchlog_reviewer;
  end if;
end $$;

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
        -- 0228: in the 30 minutes after closing (staff leaving) a presence alert is at most 'attention'
        case when i.incident_type in ('after_hours_presence','restricted_area_activity') and (not public.wl_site_in_hours(i.site_id, coalesce(i.incident_started_at,i.occurred_at,i.opened_at)) and public.wl_site_in_hours(i.site_id, coalesce(i.incident_started_at,i.occurred_at,i.opened_at) - interval '30 minutes'))
             then 'attention' else coalesce(nullif(i.severity,''),'attention') end as severity,
        -- 0205: the review's own words when it looked at this incident.
        regexp_replace(coalesce(rm.title, public.wl_incident_title(i.incident_type)), '\s*\(ch\s*\d+\)', '', 'gi') as title,
        regexp_replace(coalesce(rm.note, case
          when c.name is not null then public.wl_incident_body(i.incident_type, public.wl_camera_label(c.id))
          else 'Activity at this site needs review.'
        end), '\s*\(ch\s*\d+\)', '', 'gi') || coalesce(' Recognised: '||rn.names||'.', '') as body,
        '/incidents/?site='||i.site_id::text||'&incident='||i.id::text as href,
        -- 0207: incidents that carry the same review note are one item (the latest).
        coalesce('m'||rm.id::text, 'i'||i.id::text) as dedupe_key
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      left join lateral (
        select m.id, m.title, m.note, m.attention from event_review_moments m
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
        -- 0228: presence in the 30 minutes after closing is staff leaving, unless the review called it high
        and not (i.incident_type in ('after_hours_presence','restricted_area_activity') and (not public.wl_site_in_hours(i.site_id, coalesce(i.incident_started_at,i.occurred_at,i.opened_at)) and public.wl_site_in_hours(i.site_id, coalesce(i.incident_started_at,i.occurred_at,i.opened_at) - interval '30 minutes'))
                 and coalesce(rm.attention, i.detail->>'review_attention', '') <> 'high')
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
        case when (not public.wl_site_in_hours(m.site_id, coalesce(m.started_at, m.reviewed_at)) and public.wl_site_in_hours(m.site_id, coalesce(m.started_at, m.reviewed_at) - interval '30 minutes')) then 'warning' when m.attention='high' then 'critical' else 'warning' end,
        regexp_replace(m.title, '\s*\(ch\s*\d+\)', '', 'gi'),
        regexp_replace(m.note, '\s*\(ch\s*\d+\)', '', 'gi'),
        '/incidents/?site='||m.site_id::text||'&moment='||m.id::text,
        null::text
      from event_review_moments m
      join sites s on s.id=m.site_id
      where m.tenant_id=v_tenant
        and m.attention in ('medium','high')
        -- 0228: a medium moment in the 30 minutes after closing is staff leaving
        and not (m.attention = 'medium' and (not public.wl_site_in_hours(m.site_id, coalesce(m.started_at, m.reviewed_at)) and public.wl_site_in_hours(m.site_id, coalesce(m.started_at, m.reviewed_at) - interval '30 minutes')))
        and (p_site_id is null or m.site_id=p_site_id)
        -- 0226: a reviewed moment stays on Attention for 3 days; it stays on the Incidents page.
        and m.reviewed_at >= now()-interval '3 days'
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

CREATE OR REPLACE FUNCTION public.wl_site_working_day_facts(p_site_id uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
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
             v_working and e.device_ts >= v_wstart and e.device_ts < v_wend in_hours,
             -- 0228: the first 30 minutes after closing are staff leaving, not after hours
             v_working and e.device_ts >= v_wend and e.device_ts < v_wend + interval '30 minutes' grace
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
      'after_hours_detections', (select count(*) from d where not in_hours and not grace and lt < (p_date + 1)::timestamp),
      'peak_in_hours', (select jsonb_build_object('hour', hr, 'count', n) from h where wh order by n desc, hr limit 1),
      'hourly', coalesce((select jsonb_agg(jsonb_build_object('hour', hr, 'count', n, 'working', wh) order by hr) from h), '[]'::jsonb),
      'working_hours_coverage_ratio', v_ratio,
      'restricted_configured', exists (select 1 from cameras c where c.site_id = p_site_id and c.is_configured
                                                              and public.wl_camera_is_restricted(c.id)))
  );
end $$;

CREATE OR REPLACE FUNCTION public.wl_my_daily_intelligence(p_site_id uuid, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_tenant uuid := wl_my_tenant();
  v_owner  uuid;
  v_tz     text;
  v_today  date;
  v_start  timestamptz;
  v_derive boolean;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select tenant_id, coalesce(nullif(timezone,''),'UTC') into v_owner, v_tz from sites where id = p_site_id;
  if v_owner is null or v_owner <> v_tenant then
    raise exception 'not authorized for this site' using errcode = '42501';
  end if;
  v_today := (now() at time zone v_tz)::date;
  v_start := (coalesce(p_date, v_today)::text || ' 00:00:00')::timestamp at time zone v_tz;
  v_derive := p_date is null or p_date >= v_today - 1
              or not exists (select 1 from activities a
                              where a.site_id = p_site_id
                                and a.occurred_at >= v_start and a.occurred_at < v_start + interval '1 day');
  -- 0228: today's activity is worked out again at most every 5 minutes per site and day (it took ~3.5 s
  -- on every page load); in between, the day summary reads what was last worked out.
  if v_derive then
    if exists (select 1 from daily_derive_marks dm where dm.site_id = p_site_id and dm.day = coalesce(p_date, v_today)
                                                     and dm.derived_at > now() - interval '5 minutes') then
      v_derive := false;
    else
      insert into daily_derive_marks (site_id, day, derived_at) values (p_site_id, coalesce(p_date, v_today), now())
      on conflict (site_id, day) do update set derived_at = excluded.derived_at;
    end if;
  end if;
  return wl_daily_intelligence(p_site_id, p_date, v_derive);
end $$;
