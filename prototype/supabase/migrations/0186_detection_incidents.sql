-- =====================================================================
-- 0186 — Incidents from detections: the serious few reach the owner, the rest stay events.
--
-- Events are what the recorder detects (0182: real detections only). Incidents are what an owner
-- must act on, shown at once in Attention (wl_notifications kind 'incident') and later on WhatsApp.
-- Until now no incident path read the site's own hours or restricted areas: operations rules run
-- only on Agents with the operations runtime, and no site has one. Now, every minute, on the
-- server, from real detections on monitored cameras:
--   * restricted_area_activity: a person at a restricted camera after hours (critical). A camera
--     is restricted when its purpose, or a word of its name, is in the site's restricted_purposes
--     (default armory, restricted, vault, strongroom, safe), or it is a critical camera;
--   * after_hours_presence: a person at any other camera after hours (attention);
--   * object_removed / object_left: the recorder's own object analytics, any time (attention);
--   * crowd: a reviewed moment with at least notification_prefs.crowd_min people (attention).
-- OPT-IN per site: nothing runs until notification_prefs.detection_incidents = 'on' (field,
-- Al-Khalid 3-4 Nov: a security office staffed at night would raise 15 incidents a night, 6
-- critical, under its 08:00-19:00 hours; a site's real hours come first). Then the first two are
-- switched by notification_prefs.priority_alerts (set per site type at onboarding); object
-- analytics are always on (a recorder only sends them when set up).
-- One incident per camera and kind while detections continue; it ends after 15 quiet minutes.
-- The minute-level review (0184) closes the loop: a moment judged a false alarm dismisses the
-- incidents it opened; a moment rated high attention makes them critical.
-- =====================================================================

create table if not exists public.detection_incident_cursor (
  site_id       uuid primary key references public.sites(id) on delete cascade,
  last_event_id bigint not null default 0,
  updated_at    timestamptz not null default now()
);
alter table public.detection_incident_cursor enable row level security;

-- Whether a moment is inside the site's working hours (site time; ISO day 1 = Monday). A site
-- without hours is always "in hours": no after-hours incident without known hours.
create or replace function public.wl_site_in_hours(p_site_id uuid, p_at timestamptz)
returns boolean
language plpgsql stable
set search_path = public, pg_temp
as $$
declare
  v_tz text; v_open time; v_close time; v_overnight boolean; v_days int[];
  v_local timestamp; v_t time; v_dow int;
begin
  select coalesce(nullif(s.timezone,''),'Asia/Karachi'), bc.open_time, bc.close_time,
         coalesce(bc.overnight,false), coalesce(bc.working_days,'{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_overnight, v_days
    from sites s left join site_business_context bc on bc.site_id = s.id
   where s.id = p_site_id;
  if v_open is null or v_close is null then
    return true;
  end if;
  v_local := p_at at time zone v_tz;
  v_t := v_local::time;
  v_dow := extract(isodow from v_local)::int;
  if v_overnight or v_close <= v_open then
    return (v_t >= v_open and v_dow = any(v_days))
        or (v_t < v_close and (case when v_dow = 1 then 7 else v_dow - 1 end) = any(v_days));
  end if;
  return v_dow = any(v_days) and v_t >= v_open and v_t < v_close;
end $$;
revoke all on function public.wl_site_in_hours(uuid, timestamptz) from public, anon, authenticated;

-- Whether a camera covers a restricted area of its site.
create or replace function public.wl_camera_is_restricted(p_camera_id uuid)
returns boolean
language sql stable
set search_path = public, pg_temp
as $$
  select coalesce((
    select lower(coalesce(c.purpose,'')) = any(coalesce(bc.restricted_purposes,'{armory,restricted,vault,strongroom,safe}'))
        or lower(coalesce(c.name,'')) ~ ('\m(' || array_to_string(
             coalesce(bc.restricted_purposes,'{armory,restricted,vault,strongroom,safe}'), '|') || ')\M')
        or c.id = any(coalesce(bc.critical_camera_ids,'{}'))
      from cameras c left join site_business_context bc on bc.site_id = c.site_id
     where c.id = p_camera_id), false)
$$;
revoke all on function public.wl_camera_is_restricted(uuid) from public, anon, authenticated;

-- Open an incident, or extend the camera's current one of that kind while detections continue.
create or replace function public.wl_detection_incident(p_site_id uuid, p_camera_id uuid, p_kind text,
                                                        p_severity text, p_object_class text,
                                                        p_at timestamptz, p_event_ids bigint[])
returns bigint
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid; v_base text := 'detection:' || p_kind || ':' || coalesce(p_camera_id::text, p_site_id::text);
  v_id bigint; v_all bigint[];
begin
  select tenant_id into v_tenant from sites where id = p_site_id;
  select id into v_id from operations_incidents
   where base_dedupe_key = v_base and lifecycle_state in ('active','escalated')
   for update;
  if v_id is not null then
    select array_agg(distinct x order by x) into v_all
      from (select jsonb_array_elements_text(coalesce(detail->'event_ids','[]'))::bigint x
              from operations_incidents where id = v_id
            union select unnest(p_event_ids)) q;
    update operations_incidents
       set last_activity_at = greatest(coalesce(last_activity_at, p_at), p_at),
           severity = case when p_severity = 'critical' then 'critical' else severity end,
           detail = detail || jsonb_build_object('event_ids', to_jsonb(v_all), 'detections', cardinality(v_all))
     where id = v_id;
    return v_id;
  end if;
  insert into operations_incidents (tenant_id, site_id, camera_id, incident_type, object_class, severity, status,
                                    occurred_at, dedupe_key, base_dedupe_key, lifecycle_state,
                                    incident_started_at, last_activity_at, evidence_json, detail)
  values (v_tenant, p_site_id, p_camera_id, p_kind,
          case when p_object_class in ('person','car','motorcycle') then p_object_class end,
          p_severity, 'open', p_at, v_base || ':' || extract(epoch from p_at)::bigint, v_base, 'active',
          p_at, p_at, '{}'::jsonb,
          jsonb_build_object('source', 'detection_rules', 'event_ids', to_jsonb(p_event_ids),
                             'detections', cardinality(p_event_ids)))
  returning id into v_id;
  insert into operations_incident_lifecycle_events (incident_id, tenant_id, event_type, occurred_at, detail)
  values (v_id, v_tenant, 'opened', p_at, jsonb_build_object('source', 'detection_rules', 'kind', p_kind));
  return v_id;
end $$;
revoke all on function public.wl_detection_incident(uuid, uuid, text, text, text, timestamptz, bigint[])
  from public, anon, authenticated;

-- One site: new detections since the cursor become incidents by the rules above; quiet episodes end.
create or replace function public.wl_raise_detection_incidents(p_site_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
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
  return jsonb_build_object('site_id', p_site_id, 'groups', v_opened, 'ended', v_ended);
end $$;
revoke all on function public.wl_raise_detection_incidents(uuid) from public, anon, authenticated;

create or replace function public.wl_raise_all_detection_incidents()
returns integer
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_site uuid; v_n int := 0;
begin
  for v_site in
    select s.id from sites s
      join site_business_context bc on bc.site_id = s.id
     where lower(coalesce(bc.notification_prefs->>'detection_incidents','')) in ('on','true')
       and exists (select 1 from agents a where a.site_id = s.id and a.last_seen_at > now() - interval '1 day')
  loop
    begin
      perform public.wl_raise_detection_incidents(v_site);
      v_n := v_n + 1;
    exception when others then
      raise warning 'detection incidents failed for site %: %', v_site, sqlerrm;
    end;
  end loop;
  return v_n;
end $$;
revoke all on function public.wl_raise_all_detection_incidents() from public, anon, authenticated;
grant execute on function public.wl_raise_all_detection_incidents() to service_role;

do $$
declare v_jobid bigint;
begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    begin
      select jobid into v_jobid from cron.job where jobname='watchlog-detection-incidents'
       order by jobid desc limit 1;
      if v_jobid is not null then
        perform cron.unschedule(v_jobid);
      end if;
    exception when undefined_table or invalid_schema_name then
      v_jobid := null;
    end;
    perform cron.schedule('watchlog-detection-incidents', '* * * * *',
                          'select public.wl_raise_all_detection_incidents();');
  end if;
end $$;

create or replace function public.wl_review_save_moment(p_site_id uuid, p_event_ids bigint[], p_verdict text,
                                                        p_people integer, p_attention text, p_title text,
                                                        p_note text, p_stills_reviewed bigint[])
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_ids bigint[];
  v_attention text := coalesce(nullif(trim(p_attention),''),'none');
  v_title text := nullif(trim(coalesce(p_title,'')),'');
  v_note text := nullif(trim(coalesce(p_note,'')),'');
  v_cam uuid; v_from timestamptz; v_to timestamptz; v_id bigint;
  v_dismissed int := 0; v_crowd int;
begin
  if p_verdict not in ('real','false_alarm','unclear') then
    raise exception 'verdict must be real, false_alarm or unclear' using errcode='22023';
  end if;
  if v_attention not in ('none','low','medium','high') then
    raise exception 'attention must be none, low, medium or high' using errcode='22023';
  end if;
  if v_attention in ('medium','high') and (v_title is null or v_note is null) then
    raise exception 'medium or high attention needs a title and a note for the owner' using errcode='22023';
  end if;
  if not (wl_review_owner_text_ok(v_title) and wl_review_owner_text_ok(v_note)) then
    raise exception 'owner text must describe what the recorder showed in plain terms, never images, frames or how the review works'
      using errcode='22023';
  end if;
  select array_agg(e.id order by coalesce(e.device_ts,e.received_at)), min(e.camera_id::text)::uuid,
         min(coalesce(e.device_ts,e.received_at)), max(coalesce(e.device_ts,e.received_at))
    into v_ids, v_cam, v_from, v_to
    from events e
   where e.site_id = p_site_id and e.id = any(coalesce(p_event_ids,'{}'))
     and not exists (select 1 from event_review_moments m where m.site_id = p_site_id and m.event_ids @> array[e.id]);
  if v_ids is null then
    if exists (select 1 from events e where e.site_id = p_site_id and e.id = any(coalesce(p_event_ids,'{}'))) then
      return jsonb_build_object('ok', false, 'reason', 'already_reviewed');
    end if;
    raise exception 'no detections of this site among event_ids' using errcode='22023';
  end if;
  insert into event_review_moments (tenant_id, site_id, camera_id, started_at, ended_at, event_ids, verdict, people,
                                    attention, title, note, stills_reviewed)
  values (v_tenant, p_site_id, v_cam, v_from, v_to, v_ids, p_verdict, p_people, v_attention,
          case when v_attention in ('medium','high') then left(v_title,120) else v_title end,
          left(v_note,1000), coalesce(p_stills_reviewed,'{}'))
  returning id into v_id;
  -- 0186: the review closes the loop on incidents its detections opened.
  if p_verdict = 'false_alarm' then
    update operations_incidents i
       set status = 'dismissed', resolved_at = now(),
           detail = i.detail || jsonb_build_object('dismissed_by_review', v_id)
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.status in ('candidate','open')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
    get diagnostics v_dismissed = row_count;
  elsif v_attention = 'high' then
    update operations_incidents i
       set severity = 'critical', detail = i.detail || jsonb_build_object('escalated_by_review', v_id)
     where i.site_id = p_site_id and i.detail->>'source' = 'detection_rules'
       and i.status in ('candidate','open','acknowledged')
       and exists (select 1 from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x
                    where x::bigint = any(v_ids));
  end if;
  select (bc.notification_prefs->>'crowd_min')::int into v_crowd
    from site_business_context bc where bc.site_id = p_site_id
     and coalesce(bc.notification_prefs->>'crowd_min','') ~ '^[0-9]+$';
  if p_verdict = 'real' and v_crowd is not null and coalesce(p_people,0) >= v_crowd then
    perform public.wl_detection_incident(p_site_id, v_cam, 'crowd', 'attention', 'person', v_from, v_ids);
  end if;
  return jsonb_build_object('ok', true, 'moment_id', v_id, 'detections', cardinality(v_ids),
                            'attention_item', v_attention in ('medium','high'),
                            'incidents_dismissed', v_dismissed);
end $$;
