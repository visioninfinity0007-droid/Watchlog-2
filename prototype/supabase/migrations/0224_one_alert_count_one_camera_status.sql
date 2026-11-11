-- 0224 — The re-audit's two code gaps (12 Nov 2026).
--
--   * wl_daily_intelligence: the day summary (Home, report) counts every alert that is still open, also the
--     ones opened because no review arrived within 30 minutes (0202); it used to count only alerts the
--     review rated medium or high, so 11 Nov said "0 alerts" while Attention showed the 9:08 pm one. It
--     also carries the day's alert count (raised / open / checked and closed), the same as every page.
--   * wl_portal_overview: camera problems come from System Health itself (wl_my_site_diagnosis), so the
--     camera pages can never disagree with it (0223 read the raw camera health instead, which listed
--     cameras with a short tamper alarm that System Health still counts as working).

CREATE OR REPLACE FUNCTION public.wl_daily_intelligence(p_site_id uuid, p_date date DEFAULT NULL::date, p_derive boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
       and oi.detail->>'source' = 'detection_rules' and oi.status <> 'dismissed'
       -- 0224: rated medium/high by the review, or still open (also when no review came within 30 minutes)
       and (oi.detail->>'review_attention' in ('medium','high') or oi.status in ('open','acknowledged'))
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
    'alerts', public.wl_site_alert_counts(p_site_id, v_date),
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

CREATE OR REPLACE FUNCTION public.wl_portal_overview(p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
        -- 0224: System Health's own verdict per camera (wl_my_site_diagnosis), so both pages agree
        'faults_24h', (select coalesce(jsonb_agg(jsonb_build_object('event_type', x.cam->>'signal_status',
                                  'camera', x.cam->>'name', 'count', 1, 'since', x.cam->>'observed_at')), '[]'::jsonb)
                         from (select jsonb_array_elements(coalesce(public.wl_my_site_diagnosis(s.id)->'cameras', '[]'::jsonb)) cam
                                 from sites s where s.tenant_id = v_tenant) x
                        where coalesce(x.cam->>'signal_status', '') not in ('working', 'not_monitored', ''))),
      'open_codes', (select coalesce(jsonb_agg(jsonb_build_object('code', ec.code, 'site', s.name, 'expires_at', ec.expires_at)), '[]'::jsonb)
                       from enrollment_codes ec join sites s on s.id = ec.site_id
                      where ec.tenant_id = v_tenant and ec.used_at is null and ec.expires_at > now()))
  );
end $$;
