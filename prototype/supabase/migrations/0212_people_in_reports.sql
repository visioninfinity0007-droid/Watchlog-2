-- 0212 — People module in the daily report and day facts (B5).
--
-- docs/design/2026-11-06-sharper-views-and-known-people.md, Part B. For a site with the People module on,
-- the day facts (wl_daily_intelligence, and so the saved daily report and what the daily compile reads)
-- carry a 'staff' section in counts only: staff on the list, staff present, late arrivals, early
-- leavers, unique visitors, sightings waiting for the owner to confirm. No names: reports go to every
-- member and to report recipients, while names stay on the owner/admin People page.
-- The key is 'staff' because 'people' already holds the older movement-pattern estimates.

create or replace function public.wl_people_day_summary(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_tz text; v_from timestamptz; v_open time; v_close time; v_working boolean; v_out jsonb;
begin
  select s.tenant_id, coalesce(nullif(s.timezone, ''), 'Asia/Karachi') into v_tenant, v_tz from sites s where s.id = p_site_id;
  if not exists (select 1 from site_people_settings where site_id = p_site_id and enabled) then
    return null;
  end if;
  select b.open_time, b.close_time, extract(isodow from p_date)::int = any(coalesce(b.working_days, '{1,2,3,4,5}'))
    into v_open, v_close, v_working from site_business_context b where b.site_id = p_site_id;
  v_from := (p_date::text || ' 00:00')::timestamp at time zone v_tz;
  with staff as (
    select p.id from people p
     where p.tenant_id = v_tenant and p.active and p.role = 'staff' and (p.site_ids is null or p_site_id = any(p.site_ids))
  ), seen as (
    select s.person_id, min(s.seen_at) first_seen, max(s.seen_at) last_seen
      from face_sightings s join staff on staff.id = s.person_id
     where s.site_id = p_site_id and s.status = 'match' and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
     group by 1
  )
  select jsonb_build_object(
    'date', p_date,
    'on_list', (select count(*) from staff),
    'present', (select count(*) from seen),
    'late', case when coalesce(v_working, true) and v_open is not null
                 then (select count(*) from seen where (first_seen at time zone v_tz)::time > v_open + interval '15 minutes') end,
    'left_early', case when coalesce(v_working, true) and v_close is not null and p_date < (now() at time zone v_tz)::date
                       then (select count(*) from seen where (last_seen at time zone v_tz)::time < v_close - interval '15 minutes') end,
    'visitors', (select count(distinct s.visitor_key) from face_sightings s
                  where s.site_id = p_site_id and s.status = 'visitor' and s.visitor_key is not null
                    and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'to_confirm', (select count(*) from face_sightings s
                    where s.site_id = p_site_id and s.status = 'possible' and s.confirmed_at is null
                      and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'))
    into v_out;
  return v_out;
end $$;
revoke all on function public.wl_people_day_summary(uuid, date) from public, anon, authenticated;

create or replace function public.wl_daily_intelligence(
  p_site_id uuid, p_date date default null, p_derive boolean default true
) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_site sites; v_date date; v_start timestamptz; v_end timestamptz; v_to timestamptz; v_tz text; v_partial boolean;
  v_office jsonb; v_coverage jsonb; v_episodes jsonb; v_incidents jsonb; v_attn jsonb;
  v_people jsonb; v_bounds jsonb; v_facts jsonb; v_restricted jsonb; v_restr text[]; v_ratio numeric; v_open time;
  v_staff jsonb;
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
    -- 0206: "times people were seen" in working hours is the day facts' count (review-led), not raw alerts.
    v_office := coalesce(v_office, '{}'::jsonb) || jsonb_build_object('coverage',
                  coalesce(v_office->'coverage', '{}'::jsonb) || jsonb_build_object('person_events', (v_facts->>'in_hours_detections')::int));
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
         -- 0205: not when the hourly review saw nobody at that camera then.
         and not public.wl_review_saw_nobody(p_site_id, c.channel, ep.started_at)
       group by ep.camera_id) z left join cameras c on c.id = z.camera_id;

  -- 0205: the report lists what is still an incident after the review: rule incidents except the duplicates
  -- the system closed when reviewed detection incidents took over, and the detection incidents the review
  -- rated medium (warning) or high (critical) and nobody dismissed.
  with inc as (
    select ii.incident_type typ, ii.severity sev, ii.camera_id cam_id, ii.occurred_at at_, ii.status st,
           ii.detail_json->>'policy' pol, ii.detail_json det
      from intel_incidents ii
     where ii.site_id = p_site_id and ii.occurred_at >= v_start and ii.occurred_at < v_end
       and not (ii.status = 'resolved'
                and (ii.detail_json ? 'resolved_by_migration'
                     or ii.detail_json->>'resolved_reason' = 'superseded_by_reviewed_detection_incidents'))
    union all
    select oi.incident_type, case when oi.detail->>'review_attention' = 'high' then 'critical' else 'warning' end,
           oi.camera_id, coalesce(oi.incident_started_at, oi.opened_at), oi.status, null::text,
           jsonb_build_object('source', 'review', 'review_attention', oi.detail->>'review_attention')
      from operations_incidents oi
     where oi.site_id = p_site_id
       and coalesce(oi.incident_started_at, oi.opened_at) >= v_start and coalesce(oi.incident_started_at, oi.opened_at) < v_end
       and oi.detail->>'source' = 'detection_rules' and oi.detail->>'review_attention' in ('medium','high')
       and oi.status <> 'dismissed'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'type', inc.typ, 'severity', inc.sev,
           'camera', coalesce(case when c.id is not null then public.wl_camera_label(c.id) end, 'unassigned'),
           'purpose', c.purpose, 'time', to_char(inc.at_ at time zone v_tz,'HH24:MI'),
           'status', inc.st, 'policy', inc.pol, 'detail', inc.det)
           order by case inc.sev when 'critical' then 0 when 'warning' then 1 else 2 end, inc.at_), '[]'::jsonb),
         jsonb_build_object('incidents_total', count(*),
           'critical', count(*) filter (where inc.sev='critical'),
           'warning', count(*) filter (where inc.sev='warning'),
           'info', count(*) filter (where inc.sev='info'))
    into v_incidents, v_attn
    from inc left join cameras c on c.id = inc.cam_id;

  v_staff := public.wl_people_day_summary(p_site_id, v_date);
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
      ) z where x is not null))
    -- 0212: the People module's day in counts (no names; names stay on the owner-only People page).
    || case when v_staff is not null
            then jsonb_build_object('staff', v_staff) else '{}'::jsonb end;
end $$;

-- Cached day facts of days with the module on would miss the section; drop those only.
delete from public.daily_intelligence_cache c
 using public.site_people_settings st
 where st.site_id = c.site_id and st.enabled;
