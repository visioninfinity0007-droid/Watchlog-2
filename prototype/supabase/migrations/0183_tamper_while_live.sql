-- =====================================================================
-- 0183 — A tamper alarm on a camera that is still sending detections is not a camera problem.
--
-- Field (Al-Khalid, 3 Nov 2026, after 0182): at night the Armory and Directors Office cameras raise a
-- tamper alarm and clear it every minute or two (109 alarms / 108 clears in 3 hours) while still
-- sending motion and person detections. The 5-minute health check usually catches them mid-alarm,
-- so the 30-minute rule of 0182 still made them "status not confirmed" all night.
--
-- Rule: a tamper alarm makes a camera unconfirmed (and opens a warning) only when it has lasted
-- 30 minutes and in those 30 minutes the camera sent no alarm clear and no real detection.
-- A covered or turned camera goes silent; a flapping one does not.
-- =====================================================================

create index if not exists events_camera_device_ts_idx
  on public.events (camera_id, device_ts desc) where camera_id is not null;

-- True when the camera sent a tamper clear or a real detection since p_since.
create or replace function public.wl_camera_live_since(p_camera_id uuid, p_since timestamptz)
returns boolean
language sql stable
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.events x
     where x.camera_id = p_camera_id
       and x.device_ts >= p_since
       and (x.event_type = 'tamper_end'
            or (x.event_type not in ('tamper', 'video_loss', 'camera_disconnect', 'disk_error', 'disk_full')
                and not public.wl_event_not_activity(x.event_type, x.camera_id, x.payload))))
$$;

revoke all on function public.wl_camera_live_since(uuid, timestamptz) from public, anon, authenticated;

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
    -- 0183: it makes the camera's status unconfirmed only when it has lasted 30 minutes AND the
    -- camera has gone silent (no alarm clear, no detection) for those 30 minutes.
    when (select tamper_since from ev) > now()-interval '30 minutes'
      or ((select tamper_since from ev) is not null
          and public.wl_camera_live_since(p_camera_id, now()-interval '30 minutes')) then 'working'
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
       -- 0182: a tamper alarm opens a fault only when it has lasted 30 minutes;
       -- 0183: and the camera has gone silent for those 30 minutes.
       and not (ch.reason_code::text = 'tamper'
                and (ch.last_change_at > v_now - interval '30 minutes'
                     or public.wl_camera_live_since(ch.camera_id, v_now - interval '30 minutes')))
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
