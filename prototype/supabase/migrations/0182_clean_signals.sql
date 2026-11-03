-- =====================================================================
-- 0182 — Clean signals: only real recorder detections are activity; tamper flaps are noise.
--
-- Field (Al-Khalid, 3 Nov 2026, last 24 hours): 6,441 tamper alarms (all working cameras at once
-- when the lights go off, or someone close to a lens), 314 record-delete events (old footage
-- being overwritten), 668 of WatchLog's own 5-minute samples, against 565 person and 68 motion
-- detections. Samples and record-delete became "activity" and 1,633 presence episodes in ten
-- days; tamper flaps made every working camera "status not confirmed" each night.
--
-- One rule: wl_event_not_activity is true for everything that is not a real detection:
--   * WatchLog's own images (visual_sample, periodic_snapshot, recovered_snapshot);
--   * storage housekeeping (recorddelete / record_delete) and heartbeats;
--   * ends, restores, reconnects, restarts, recorder-scoped and unmapped codes (as 0168).
-- Real signals stay: person, vehicle, motion, line crossing, intrusion, object left/removed,
-- the recorder's own analytics, and motion recovered from recordings.
-- A tamper alarm that clears within 2 minutes is not a camera fault (wl_derive_activities), does
-- not change the camera's status, and opens no fault until it has lasted 30 minutes.
-- The room table leaves out empty inputs and cameras the owner does not monitor.
-- Activity already derived under the old rule (last 30 days) is removed and episodes rebuilt.
-- =====================================================================

create or replace function public.wl_event_not_activity(p_type text, p_camera uuid, p_payload jsonb)
returns boolean
language sql
immutable
set search_path = public
as $function$
  select coalesce(p_type, '') in ('video_restore', 'tamper_end', 'camera_reconnect',
                                  'alarm_input_end', 'recorder_restart',
                                  -- 0182: WatchLog's own images and recorder housekeeping
                                  'visual_sample', 'periodic_snapshot', 'recovered_snapshot',
                                  'recorddelete', 'record_delete', 'heartbeat')
      or coalesce(p_payload->>'unmapped', 'false') = 'true'
      or (coalesce(p_payload->>'recorder_scoped', 'false') = 'true'
          and coalesce(p_type, '') not in ('disk_error', 'disk_full'))
$function$;

revoke all on function public.wl_event_not_activity(text, uuid, jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.wl_derive_activities(p_site_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_rows integer;
begin
  insert into activities (tenant_id, site_id, camera_id, activity_type, object_class, semantic,
                          occurred_at, source_event_id, metadata_json)
  select s.tenant_id, e.site_id, e.camera_id,
         case when e.event_type in ('video_loss','tamper','disk_error','disk_full',
                                    'camera_disconnect') then 'camera_fault'
              else e.event_type end,
         e.event_type,
         coalesce(nullif(c.purpose,''), 'unspecified') || ':' || e.event_type,
         e.device_ts, e.id,
         jsonb_build_object('camera_name', c.name, 'camera_purpose', c.purpose)
    from events e
    join sites s on s.id = e.site_id
    left join cameras c on c.id = e.camera_id
   where e.site_id = p_site_id and e.device_ts >= p_from and e.device_ts < p_to
     and not public.wl_event_is_recorder_scoped_disk(e.event_type, e.camera_id, e.payload)
     and not public.wl_event_not_activity(e.event_type, e.camera_id, e.payload)
     -- 0182: a tamper alarm that clears within 2 minutes (lights off, someone close to the lens)
     -- is a flap, not a camera fault.
     and not (e.event_type = 'tamper' and exists (
           select 1 from events x
            where x.site_id = e.site_id and x.camera_id is not distinct from e.camera_id
              and x.event_type = 'tamper_end'
              and x.device_ts >= e.device_ts and x.device_ts < e.device_ts + interval '2 minutes'))
  on conflict (source_event_id, activity_type) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows;
end $function$;

create or replace function public.wl_camera_signal_status(
  p_camera_id uuid, p_truth jsonb, p_configured boolean, p_online boolean)
returns text
language sql stable
set search_path = public, pg_temp
as $$
  with ev as (
    select
      coalesce(c.signal_expected,false) expected,
      exists (select 1 from public.camera_health h
               where h.camera_id=p_camera_id and h.last_ok_at is not null)
        or exists (select 1 from public.camera_health_transitions x
                    where x.camera_id=p_camera_id and x.to_state::text='operational') worked_before,
      -- 0182: since when the camera has reported a tamper alarm (null when it is not).
      (select h.last_change_at from public.camera_health h
        where h.camera_id=p_camera_id and h.health_state::text='offline'
          and h.reason_code::text='tamper') tamper_since
    from public.cameras c
    where c.id=p_camera_id
  )
  select case
    when not coalesce(p_configured,false) then 'not_monitored'
    when not coalesce(p_online,false) then 'site_offline'
    when coalesce((p_truth->>'stale')::boolean,true) then 'not_confirmed'
    when coalesce((p_truth->>'no_signal')::boolean,false) then
      case when coalesce((select expected or worked_before from ev),false) then 'disconnected'
           else 'no_camera' end
    when p_truth->>'health_state'='operational' then 'working'
    -- 0182: a tamper alarm is the recorder saying the view may be covered; the camera still works.
    -- Only one that lasts 30 minutes makes the camera's status unconfirmed.
    when (select tamper_since from ev) > now()-interval '30 minutes' then 'working'
    else 'not_confirmed'
  end
$$;

CREATE OR REPLACE FUNCTION public.wl_reconcile_site_faults(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 set search_path = public
AS $function$
declare
  v_tenant uuid;
  v_now timestamptz := now();
  v_fresh_cut timestamptz := v_now - interval '15 minutes';
  v_current_agent uuid := public.wl_current_site_agent(p_site_id);
  v_configured int := 0;
  v_desired jsonb;
  v_opened int := 0;
  v_reclassified int := 0;
  v_resolved int := 0;
  v_open_total int := 0;
begin
  select tenant_id into v_tenant from public.sites where id = p_site_id;
  if v_tenant is null then
    return jsonb_build_object('ok', false, 'reason', 'unknown_site');
  end if;

  perform pg_advisory_xact_lock(hashtext('wl_reconcile_site_faults'), hashtext(p_site_id::text));

  select count(*) into v_configured
    from public.recorders r
   where r.site_id = p_site_id
     and r.tenant_id = v_tenant
     and r.is_configured;

  with agent_state as (
    select v_current_agent as agent_id,
           exists (select 1 from public.agent_unreachable_intervals aui
                    where aui.agent_id = v_current_agent
                      and aui.ended_at is null) as agent_down,
           (exists (select 1 from public.nvr_health nh
                     where nh.site_id = p_site_id
                       and nh.agent_id = v_current_agent)
            or exists (select 1 from public.recorder_health rh
                        where rh.site_id = p_site_id
                          and rh.agent_id = v_current_agent)) as reported
     where v_current_agent is not null
  ), legacy as (
    -- The Agent-wide row is attributable only while the site has at most
    -- one configured recorder.
    select nh.nvr_reachable, nh.nvr_auth_ok,
           nh.sto_current_state, nh.sto_current_at
      from public.nvr_health nh
     where nh.site_id = p_site_id
       and nh.agent_id = v_current_agent
       and v_configured <= 1
  ), base as (
    select r.id as recorder_id,
           case when v_configured = 1 then 'nvr:' || v_current_agent::text
                else 'nvr:' || r.id::text end as key_prefix,
           case when rh.recorder_id is null then (select l.nvr_reachable from legacy l)
                when rh.updated_at >= v_fresh_cut then rh.nvr_reachable end as nvr_reachable,
           case when rh.recorder_id is null then (select l.nvr_auth_ok from legacy l)
                when rh.updated_at >= v_fresh_cut then rh.nvr_auth_ok end as nvr_auth_ok,
           rh.sto_current_state as rh_storage_state,
           rh.sto_current_at as rh_storage_at,
           (rh.recorder_id is not null and rh.updated_at < v_fresh_cut) as health_stale
      from public.recorders r
      left join public.recorder_health rh
        on rh.recorder_id = r.id
       and rh.agent_id = v_current_agent
     where r.site_id = p_site_id
       and r.tenant_id = v_tenant
       and r.is_configured
       and v_current_agent is not null
    union all
    -- No configured recorder: the historical Agent-wide row is all there is.
    select null::uuid, 'nvr:' || v_current_agent::text,
           l.nvr_reachable, l.nvr_auth_ok, null::text, null::timestamptz, false
      from legacy l
     where v_configured = 0
  ), obs as (
    select s.recorder_id, s.key_prefix, s.nvr_reachable, s.nvr_auth_ok, s.health_stale,
           case when s.use_event then s.ev_state else s.pr_state end as storage_state,
           case when s.use_event then s.ev_reason else s.pr_reason end as storage_reason,
           case when s.use_event then s.ev_at else s.pr_at end as storage_observed_at
      from (
        select b.recorder_id, b.key_prefix, b.nvr_reachable, b.nvr_auth_ok, b.health_stale,
               pr.storage_state as pr_state, pr.storage_reason as pr_reason,
               pr.storage_observed_at as pr_at,
               ev.storage_state as ev_state, ev.storage_reason as ev_reason,
               ev.storage_observed_at as ev_at,
               -- A fresh disk event stands unless a newer (or same-time)
               -- conclusive proof supersedes it; 'unknown' proof never does.
               (ev.storage_observed_at is not null
                and (pr.storage_observed_at is null
                     or coalesce(pr.storage_state,'unknown') not in ('ok','degraded','fault')
                     or pr.storage_observed_at < ev.storage_observed_at)) as use_event
          from base b
          left join lateral (
            select x.storage_state, x.storage_reason, x.storage_observed_at
              from (
                select b.rh_storage_state as storage_state,
                       case when b.rh_storage_state = 'fault'
                            then 'storage_fault' else 'disk_full' end as storage_reason,
                       b.rh_storage_at as storage_observed_at
                 where b.rh_storage_at is not null
                union all
                select l.sto_current_state,
                       case when l.sto_current_state = 'fault'
                            then 'storage_fault' else 'disk_full' end,
                       l.sto_current_at
                  from legacy l
                 where l.sto_current_at is not null
              ) x
             order by x.storage_observed_at desc,
                      case when x.storage_state = 'fault' then 0 else 1 end
             limit 1
          ) pr on true
          left join lateral (
            select case when e.event_type = 'disk_error'
                        then 'fault' else 'degraded' end as storage_state,
                   e.event_type as storage_reason,
                   e.received_at as storage_observed_at
              from public.events e
             where b.recorder_id is not null
               and e.recorder_id = b.recorder_id
               and e.site_id = p_site_id
               and e.agent_id = v_current_agent
               and e.device_ts >= v_fresh_cut
               and e.received_at >= v_fresh_cut
               and public.wl_event_is_recorder_scoped_disk(e.event_type, e.camera_id, e.payload)
             order by e.received_at desc,
                      case when e.event_type = 'disk_error' then 0 else 1 end
             limit 1
          ) ev on true
      ) s
  ), desired as (
    select 'agent:' || a.agent_id::text || ':unreachable' as dedupe_key,
           'agent' as fault_domain, 'agent_unreachable' as fault_type,
           'critical' as severity, 'agent_unreachable' as reason_code,
           null::uuid as camera_id, a.agent_id
      from agent_state a where a.agent_down and a.reported
    union all
    select o.key_prefix || ':unreachable',
           'nvr_connectivity', 'nvr_unreachable', 'critical',
           'nvr_unreachable', null::uuid, a.agent_id
      from obs o cross join agent_state a
     where not a.agent_down and o.nvr_reachable is false
    union all
    -- Silent recorder health is unknown: say so instead of keeping a frozen
    -- reachable/auth value (and the camera faults gated on it) alive.
    select o.key_prefix || ':not_verified',
           'nvr_connectivity', 'recorder_not_verified', 'warning',
           'unknown', null::uuid, a.agent_id
      from obs o cross join agent_state a
     where not a.agent_down and o.health_stale
    union all
    select o.key_prefix || ':auth',
           'nvr_auth', 'nvr_auth_failed', 'critical',
           'nvr_auth_failed', null::uuid, a.agent_id
      from obs o cross join agent_state a
     where not a.agent_down and o.nvr_reachable is true and o.nvr_auth_ok is false
    union all
    select o.key_prefix || ':storage', 'storage',
           case when o.storage_state = 'fault' then 'storage_fault' else 'storage_degraded' end,
           case when o.storage_state = 'fault' then 'critical' else 'warning' end,
           o.storage_reason,
           null::uuid, a.agent_id
      from obs o cross join agent_state a
     where not a.agent_down
       and o.nvr_reachable is true
       and o.nvr_auth_ok is not false
       and o.storage_observed_at >= v_fresh_cut
       and o.storage_state in ('fault','degraded')
    union all
    -- The cause comes from camera_health.reason_code. Only a reported
    -- video-loss signal is a critical camera_offline/video_loss fault; a
    -- probe timeout (or any other cause) means WatchLog could not verify
    -- the camera, which is a warning, never video loss.
    select 'camera:' || ch.camera_id::text || ':offline',
           'camera',
           -- 0180: an input on which no camera has ever worked is an empty input (info), not a
           -- disconnected camera; the owner can switch it off or say a camera belongs there
           -- (cameras.signal_expected), which makes it urgent.
           case when sig.s = 'no_camera' then 'camera_input_unused'
                when ch.reason_code::text = 'video_loss' then 'camera_offline'
                else 'camera_not_verified' end,
           case when sig.s = 'no_camera' then 'info'
                when ch.reason_code::text = 'video_loss' then 'critical'
                else 'warning' end,
           -- (an empty input keeps reason video_loss: that is the signal; fault_type tells them apart)
           case when ch.reason_code::text in
                     ('video_loss','probe_timeout','stale_frame','tamper')
                then ch.reason_code::text else 'unknown' end,
           ch.camera_id, null::uuid
      from public.camera_health ch
      left join public.camera_inventory ci on ci.camera_id = ch.camera_id
      join public.cameras c on c.id = ch.camera_id
      join obs o on (o.recorder_id = c.recorder_id or o.recorder_id is null)
      cross join agent_state a
      cross join lateral (select public.wl_camera_signal_status(
             c.id,
             public.wl_camera_truth(c.is_configured,ch.health_state::text,ch.reason_code::text,
               ch.recording_state::text,ch.observed_at,ch.rec_current_state,ch.rec_current_at,true),
             c.is_configured,true) s) sig
     where ch.site_id = p_site_id
       and c.is_configured
       and ch.health_state = 'offline'
       -- 0182: a tamper alarm opens a fault only when it has lasted 30 minutes.
       and not (ch.reason_code::text = 'tamper' and ch.last_change_at > v_now - interval '30 minutes')
       and coalesce(ci.inventory_state,'present') not in ('missing','disabled')
       and not a.agent_down and o.nvr_reachable is true and o.nvr_auth_ok is true
    union all
    -- 0180: a monitored camera with no current health check is "status not confirmed",
    -- so a camera the owner sees counted as not healthy always has an attention item.
    select 'camera:' || c.id::text || ':offline',
           'camera', 'camera_not_verified', 'warning', 'unknown',
           c.id, null::uuid
      from public.cameras c
      join public.recorders cr
        on cr.id = c.recorder_id and cr.site_id = c.site_id and cr.is_configured
      left join public.camera_health ch on ch.camera_id = c.id
      left join public.camera_inventory ci on ci.camera_id = c.id
      join obs o on (o.recorder_id = c.recorder_id or o.recorder_id is null)
      cross join agent_state a
     where c.site_id = p_site_id
       and c.tenant_id = v_tenant
       and c.is_configured
       and coalesce(c.is_canonical,true)
       and coalesce(ci.inventory_state,'present') not in ('missing','disabled')
       and (ch.camera_id is null or ch.health_state::text <> 'offline')
       and (ch.camera_id is null or ch.observed_at is null
            or ch.observed_at < v_fresh_cut or ch.health_state::text = 'unknown')
       and not a.agent_down and o.nvr_reachable is true and o.nvr_auth_ok is true
    union all
    select 'camera:' || ch.camera_id::text || ':recording',
           'recording',
           case when ch.rec_current_state = 'storage_fault'
                then 'recording_storage_fault' else 'not_recording' end,
           'warning',
           case when ch.rec_current_state = 'storage_fault'
                then 'storage_fault' else 'not_recording' end,
           ch.camera_id, null::uuid
      from public.camera_health ch
      left join public.camera_inventory ci on ci.camera_id = ch.camera_id
      join public.cameras c on c.id = ch.camera_id
      join obs o on (o.recorder_id = c.recorder_id or o.recorder_id is null)
      cross join agent_state a
     where ch.site_id = p_site_id
       and c.is_configured
       and ch.rec_current_at >= v_fresh_cut
       and ch.rec_current_state in ('not_recording','storage_fault')
       and coalesce(ci.inventory_state,'present') not in ('missing','disabled')
       and not a.agent_down and o.nvr_reachable is true and o.nvr_auth_ok is true
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'dedupe_key',dedupe_key,'fault_domain',fault_domain,
           'fault_type',fault_type,'severity',severity,'reason_code',reason_code,
           'camera_id',camera_id,'agent_id',agent_id)),'[]'::jsonb)
    into v_desired from desired;

  with d as (
    select * from jsonb_to_recordset(v_desired) as x(
      dedupe_key text, fault_domain text, fault_type text,
      severity text, reason_code text, camera_id uuid, agent_id uuid)
  ), ins as (
    insert into public.operational_faults
      (tenant_id,site_id,camera_id,agent_id,fault_domain,fault_type,
       severity,state,reason_code,dedupe_key,opened_at)
    select v_tenant,p_site_id,d.camera_id,d.agent_id,d.fault_domain,d.fault_type,
           d.severity,'open',d.reason_code,d.dedupe_key,v_now from d
    on conflict (dedupe_key) where state <> 'resolved' do nothing
    returning 1
  ) select count(*) into v_opened from ins;

  -- A camera's cause can change while its fault stays open (probe timeout
  -- then video loss, or the reverse). Keep the open row's classification
  -- current under the same key; state, acknowledgement and opened_at stay.
  with d as (
    select * from jsonb_to_recordset(v_desired) as x(
      dedupe_key text, fault_domain text, fault_type text,
      severity text, reason_code text)
  ), upd as (
    update public.operational_faults f
       set fault_type=d.fault_type, severity=d.severity,
           reason_code=d.reason_code
      from d
     where f.site_id=p_site_id and f.state<>'resolved'
       and d.fault_domain='camera'
       and f.dedupe_key=d.dedupe_key
       and (f.fault_type, f.severity, f.reason_code::text)
           is distinct from (d.fault_type, d.severity, d.reason_code)
    returning 1
  ) select count(*) into v_reclassified from upd;

  with res as (
    update public.operational_faults f
       set state='resolved', resolved_at=v_now
     where f.site_id=p_site_id and f.state<>'resolved'
       and not exists(select 1 from jsonb_to_recordset(v_desired) as x(dedupe_key text)
                      where x.dedupe_key=f.dedupe_key)
    returning 1
  ) select count(*) into v_resolved from res;

  select count(*) into v_open_total
    from public.operational_faults where site_id=p_site_id and state<>'resolved';

  return jsonb_build_object('ok',true,'site_id',p_site_id,
                            'current_agent_id',v_current_agent,
                            'configured_recorders',v_configured,
                            'evaluated_at',v_now,'opened',v_opened,
                            'reclassified',v_reclassified,
                            'resolved',v_resolved,'open_total',v_open_total);
end
$function$;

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
          select regexp_replace(o->>'camera', '\s*\(ch\s*\d+\)\s*$', '') room,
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
      select jsonb_agg(jsonb_build_object('key', k.key, 'label', k.label, 'total', k.total, 'hours', k.hours)
                       order by k.key)
        from (
          select m->>'key' key,
                 coalesce(max(srm.label), m->>'key') label,
                 sum((m->>'value')::numeric) total,
                 jsonb_object_agg(extract(hour from r.hour_start at time zone v_tz)::int::text, (m->>'value')::numeric) hours
            from public.chatgpt_hourly_reviews r
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(r.review->'metrics')='array' then r.review->'metrics' else '[]'::jsonb end) m
            left join public.site_review_metrics srm on srm.site_id=r.site_id and srm.key=m->>'key'
           where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date
             and jsonb_typeof(m->'value')='number'
           group by m->>'key') k), '[]'::jsonb));
end
$function$;

-- Activity already derived under the old rule: WatchLog's own samples, record-delete and tamper
-- flaps are removed, and each site's episodes are rebuilt from what is left.
create or replace function public.wl_purge_noise_activities(p_since timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare v_rows integer; v_site uuid;
begin
  delete from activities a
   using events e
   where e.id = a.source_event_id
     and a.occurred_at >= p_since
     and (public.wl_event_not_activity(e.event_type, e.camera_id, e.payload)
          or (e.event_type = 'tamper' and exists (
                select 1 from events x
                 where x.site_id = e.site_id and x.camera_id is not distinct from e.camera_id
                   and x.event_type = 'tamper_end'
                   and x.device_ts >= e.device_ts and x.device_ts < e.device_ts + interval '2 minutes')));
  get diagnostics v_rows = row_count;
  for v_site in select distinct site_id from episodes where started_at >= p_since loop
    perform public.wl_derive_episodes(v_site, p_since, now() + interval '1 day');
  end loop;
  return v_rows;
end $function$;

revoke all on function public.wl_purge_noise_activities(timestamptz) from public, anon, authenticated;

select public.wl_purge_noise_activities(now() - interval '30 days');
