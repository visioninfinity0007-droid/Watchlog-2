-- =====================================================================
-- 0180 — Camera connection truth: empty recorder inputs, disconnected cameras, unconfirmed cameras.
--
-- Field (Al-Khalid, 3 Nov 2026):
--   * the owner portal said "4/5 cameras healthy" with nothing in Needs attention: a camera
--     with no current health report counted as not healthy, but only an 'offline' camera
--     opened a fault, so nothing explained the missing one;
--   * recorder inputs 5, 7 and 8 have had no camera since 26 Sep (38 days) and were
--     "Urgent · camera offline"; the recorder reports the same video loss for an empty input
--     and for a camera that lost power, and WatchLog said it "cannot tell which".
--
-- One per-camera status, wl_camera_signal_status, used by every owner view and by faults:
--   working        camera connected and working now
--   disconnected   no video signal now, and a camera worked on this input before (or the owner
--                  said a camera belongs there, cameras.signal_expected)     -> critical fault
--   no_camera      no video signal, and no camera has ever worked on it      -> info fault, at once
--                  (a camera already broken at install reads as no_camera until the owner says
--                  a camera belongs there; then it is disconnected, urgent)
--   not_confirmed  site online but no current health check                  -> warning fault
--   site_offline   the site PC is offline (the site-level fault covers it)
--   not_monitored  the owner did not choose this camera
-- wl_camera_summary turns the rows into the counts every page shows; wl_set_camera_input lets
-- an owner or admin switch an empty input off or say a camera should be there.
-- =====================================================================

alter table public.cameras
  add column if not exists signal_expected boolean;

comment on column public.cameras.signal_expected is
  '0180: owner said a camera should be on this input; its no-signal state is then a disconnected camera, never an empty input.';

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
                    where x.camera_id=p_camera_id and x.to_state::text='operational') worked_before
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
    else 'not_confirmed'
  end
$$;

revoke all on function public.wl_camera_signal_status(uuid,jsonb,boolean,boolean) from public, anon, authenticated;

create or replace function public.wl_camera_summary(p_cameras jsonb, p_online boolean)
returns jsonb
language sql immutable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'site_online',coalesce(p_online,false),
    'cameras',count(*) filter (where s in ('working','disconnected','not_confirmed','site_offline')),
    'working',count(*) filter (where s='working'),
    'disconnected',count(*) filter (where s='disconnected'),
    'not_confirmed',count(*) filter (where s='not_confirmed'),
    'unused_inputs',count(*) filter (where s='no_camera'),
    'not_monitored',count(*) filter (where s='not_monitored'))
  from (select e->>'signal_status' s
          from jsonb_array_elements(coalesce(p_cameras,'[]'::jsonb)) e) x
$$;

revoke all on function public.wl_camera_summary(jsonb,boolean) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.wl_my_site_diagnosis(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_owner uuid;
  v_role text;
  v_site public.sites;
  v_tz text;
  v_recorder_count integer := 0;
  v_single public.recorders;
  v_agent public.agents;
  v_vendor text;
  v_model text;
  v_driver text;
  v_firmware text;
  v_identified boolean := false;
  v_online boolean;
  v_seen timestamptz;
  v_profile jsonb;
  v_recorders jsonb;
  v_cameras jsonb;
  v_faults jsonb;
  v_start timestamptz;
  v_now timestamptz := now();
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;

  select tenant_id into v_owner
    from public.sites
   where id=p_site_id;
  if v_owner is null or v_owner<>v_tenant then
    raise exception 'not authorized for this site' using errcode='42501';
  end if;

  select role into v_role
    from public.memberships
   where user_id=auth.uid() and tenant_id=v_tenant
   limit 1;

  select * into v_site
    from public.sites
   where id=p_site_id;

  v_tz := v_site.timezone;

  select bool_or(last_seen_at>now()-interval '3 min'),
         max(last_seen_at)
    into v_online,v_seen
    from public.agents
   where site_id=p_site_id
     and coalesce(device_driver,'')<>'recorder-push';   -- 0176: the recorder's own push link is not the site PC

  select count(*)::integer
    into v_recorder_count
    from public.recorders r
   where r.site_id=p_site_id
     and r.tenant_id=v_tenant
     and r.is_configured;

  if v_recorder_count<=1 then
    select r.* into v_single
      from public.recorders r
     where r.site_id=p_site_id
       and r.tenant_id=v_tenant
       and r.is_configured
     limit 1;

    select a.* into v_agent
      from public.agents a
     where a.id=public.wl_current_site_agent(p_site_id)
       and a.site_id=p_site_id;

    if v_single.vendor is not null and v_single.model is not null then
      v_vendor := v_single.vendor;
      v_model := v_single.model;
      v_firmware := v_single.firmware;
      v_driver := coalesce(v_single.driver,v_agent.device_driver);
    elsif v_agent.device_vendor is not null and v_agent.device_model is not null then
      v_vendor := v_agent.device_vendor;
      v_model := v_agent.device_model;
      v_driver := coalesce(v_agent.device_driver,v_single.driver);
    elsif v_single.vendor is not null or v_single.model is not null then
      v_vendor := v_single.vendor;
      v_model := v_single.model;
      v_firmware := v_single.firmware;
      v_driver := coalesce(v_single.driver,v_agent.device_driver);
    else
      v_vendor := v_agent.device_vendor;
      v_model := v_agent.device_model;
      v_driver := coalesce(v_agent.device_driver,v_single.driver);
    end if;

    v_identified := v_vendor is not null and v_model is not null;
    if v_identified
       and v_single.id is not null
       and v_single.vendor=v_vendor
       and v_single.model=v_model then
      v_profile := coalesce(public.wl_recorder_profile_for_recorder(v_single.id),'[]'::jsonb);
    elsif v_identified then
      v_profile := coalesce(public.wl_recorder_profile_model_scoped(v_vendor,v_model),'[]'::jsonb);
    else
      v_profile := '[]'::jsonb;
    end if;
  else
    v_profile := null;
  end if;

  with cam as (
    select
      c.id camera_id,
      c.recorder_id,
      r.display_name recorder_name,
      r.is_primary,
      r.created_at recorder_created_at,
      coalesce(c.physical_channel,c.channel) channel,
      case
        when c.name ~* '^(Legacy )?MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
          then 'Camera '||coalesce(c.physical_channel,c.channel)
        else c.name
      end camera_name,
      c.purpose,
      t.v->>'health_state' health_state,
      (t.v->>'no_signal')::boolean video_loss,
      t.v->>'recording_state' recording_state,
      t.v->>'last_known_health_state' last_known_health_state,
      t.v->>'last_known_recording_state' last_known_recording_state,
      (t.v->>'stale')::boolean stale,
      public.wl_camera_signal_status(c.id,t.v,c.is_configured,coalesce(v_online,false)) signal_status,
      h.observed_at,
      h.health_state::text raw_health_state,
      h.reason_code::text reason_code
    from public.cameras c
    join public.recorders r
      on r.id=c.recorder_id
     and r.tenant_id=c.tenant_id
     and r.site_id=c.site_id
     and r.is_configured
    left join public.camera_health h on h.camera_id=c.id
    cross join lateral (select public.wl_camera_truth(
      c.is_configured,h.health_state::text,h.reason_code::text,h.recording_state::text,
      h.observed_at,h.rec_current_state,h.rec_current_at,coalesce(v_online,false)) v) t
    where c.site_id=p_site_id
      and c.tenant_id=v_tenant
      and c.is_configured
      and coalesce(c.is_canonical,true)
  ),
  ordered as (
    select
      cam.*,
      case when cam.channel~'^[0-9]+$' then cam.channel::int else 2147483647 end channel_num
    from cam
  )
  select
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'camera_id',o.camera_id,
          'recorder_id',o.recorder_id,
          'recorder_name',o.recorder_name,
          'channel',o.channel,
          'name',o.camera_name,
          'purpose',o.purpose,
          'health_state',o.health_state,
          'video_loss',o.video_loss,
          'no_signal',o.video_loss,
          'recording_state',o.recording_state,
          'stale',o.stale,
          'signal_status',o.signal_status,
          'last_known_health_state',o.last_known_health_state,
          'last_known_recording_state',o.last_known_recording_state,
          'observed_at',o.observed_at
        )
        order by o.is_primary desc,o.recorder_created_at,o.recorder_id,
                 o.channel_num,o.channel,o.camera_id
      )
      from ordered o
    ),'[]'::jsonb),
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'camera_id',o.camera_id,
          'recorder_id',o.recorder_id,
          'camera',o.camera_name,
          'reason',o.reason_code
        )
        order by o.camera_name,o.camera_id
      )
      from ordered o
      where o.raw_health_state='offline'
        and not o.stale            -- 0176: a fault is current only while the site reports it
    ),'[]'::jsonb)
  into v_cameras,v_faults;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'recorder_id',r.id,
        'display_name',r.display_name,
        'is_primary',r.is_primary,
        'vendor',case when v_recorder_count=1 then v_vendor else r.vendor end,
        'model',case when v_recorder_count=1 then v_model else r.model end,
        'firmware',case when v_recorder_count=1 then v_firmware else r.firmware end,
        'identified',case
          when v_recorder_count=1 then v_identified
          else r.vendor is not null and r.model is not null
        end,
        'capability_known',case
          when v_recorder_count=1 then jsonb_array_length(v_profile)>0
          when r.vendor is not null and r.model is not null then jsonb_array_length(
            coalesce(public.wl_recorder_profile_for_recorder(r.id),'[]'::jsonb)
          )>0
          else false
        end,
        'camera_count',jsonb_array_length(rc.cameras),
        'cameras',rc.cameras
      )
      order by r.is_primary desc,r.created_at,r.id
    ),
    '[]'::jsonb
  )
  into v_recorders
  from public.recorders r
  cross join lateral (
    select coalesce(
      jsonb_agg(x-'recorder_id'-'recorder_name' order by e.ord),
      '[]'::jsonb
    ) cameras
    from jsonb_array_elements(v_cameras) with ordinality e(x,ord)
    where x->>'recorder_id'=r.id::text
  ) rc
  where r.site_id=p_site_id
    and r.tenant_id=v_tenant
    and r.is_configured;

  v_start := (
    (v_now at time zone v_tz)::date::text||' 00:00:00'
  )::timestamp at time zone v_tz;

  return jsonb_build_object(
    'site',v_site.name,
    'site_id',v_site.id,
    'timezone',v_tz,
    'role',coalesce(v_role,'viewer'),
    'recorder_count',v_recorder_count,
    'multi_recorder',v_recorder_count>1,
    'recorder',case
      when v_recorder_count>1 then null
      else jsonb_build_object(
        'vendor',v_vendor,
        'model',v_model,
        'driver',v_driver,
        'firmware',v_firmware,
        'identified',v_identified
      )
    end,
    'recorders',v_recorders,
    'connectivity',jsonb_build_object(
      'agent_online',coalesce(v_online,false),
      'last_seen',v_seen
    ),
    'capabilities',v_profile,
    'capability_known',coalesce(jsonb_array_length(v_profile)>0,false),
    'cameras',v_cameras,
    'camera_summary',public.wl_camera_summary(v_cameras,coalesce(v_online,false)),
    'faults',v_faults,
    'coverage',
      public.wl_site_coverage_report_classes(p_site_id,v_start,v_now),
    'clock',jsonb_build_object(
      'note','clock/NTP verified via a Site Control READ (never assumed)'
    ),
    'tiers',jsonb_build_object(
      'read',true,
      'recommend',coalesce(v_role in ('owner','admin','manager'),false),
      'approve',coalesce(v_role in ('owner','admin'),false)
    )
  );
end
$function$;

CREATE OR REPLACE FUNCTION public.wl_ai_context(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid := wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_diag jsonb;
  v_ctx jsonb;
  v_onboarding jsonb;
  v_recent jsonb;
  v_camera_rows jsonb;
  v_recorders jsonb;
  v_recorder_count int := 0;
  v_online boolean := false;
begin
  select * into v_site
    from public.sites
   where id=p_site_id
     and tenant_id=v_tenant;

  v_diag := public.wl_my_site_diagnosis(p_site_id);
  v_ctx := public.wl_my_site_context(p_site_id);
  v_onboarding := public.wl_onboarding_status(p_site_id);
  v_recorders := public.wl_my_site_recorders(p_site_id);
  v_recorder_count := coalesce(jsonb_array_length(v_recorders->'recorders'),0);
  v_online := coalesce((v_diag->'connectivity'->>'agent_online')::boolean,false);

  select coalesce(
    jsonb_agg(to_jsonb(r) order by r.device_ts desc),
    '[]'::jsonb
  )
  into v_recent
  from (
    select
      e.id as event_id,
      e.camera_id,
      e.recorder_id,
      e.event_type,
      e.device_ts,
      e.received_at,
      case
        when c.name ~* '^(Legacy )?MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
          then 'Camera '||coalesce(c.physical_channel,c.channel)
        else c.name
      end as camera,
      coalesce(c.physical_channel,c.channel) as channel,
      coalesce(e.payload->>'source','live') as source,
      case lower(trim(coalesce(e.payload->>'recovered','false')))
        when 'true' then true
        when 't' then true
        when '1' then true
        when 'yes' then true
        else false
      end as recovered
    from public.events e
    left join public.cameras c on c.id=e.camera_id
    where e.site_id=p_site_id
      and e.tenant_id=v_tenant
    order by e.device_ts desc
    limit 20
  ) r;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',c.id,
        'recorder_id',c.recorder_id,
        'channel',coalesce(c.physical_channel,c.channel),
        'name',case
          when c.name ~* '^(Legacy )?MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
            then 'Camera '||coalesce(c.physical_channel,c.channel)
          else c.name
        end,
        'purpose',c.purpose,
        'monitor',c.is_configured,
        'analytics_enabled',coalesce(c.analytics_enabled,false),
        -- 0176: current truth only. Stale or disconnected -> unknown (last known kept separately);
        -- no video signal -> never "recording"; not monitored -> unknown.
        'health_state',t.v->>'health_state',
        'recording_state',t.v->>'recording_state',
        'no_signal',(t.v->>'no_signal')::boolean,
        'stale',(t.v->>'stale')::boolean,
        'signal_status',public.wl_camera_signal_status(c.id,t.v,c.is_configured,v_online),
        'last_known_health_state',t.v->>'last_known_health_state',
        'last_known_recording_state',t.v->>'last_known_recording_state',
        'reason',h.reason_code::text,
        'observed_at',h.observed_at
      )
      order by
        c.recorder_id,
        case
          when coalesce(c.physical_channel,c.channel) ~ '^[0-9]+$'
            then coalesce(c.physical_channel,c.channel)::int
          else 2147483647
        end,
        coalesce(c.physical_channel,c.channel)
    ),
    '[]'::jsonb
  )
  into v_camera_rows
  from public.cameras c
  join public.recorders cr
    on cr.id=c.recorder_id
   and cr.tenant_id=c.tenant_id
   and cr.site_id=c.site_id
   and cr.is_configured
  left join public.camera_health h on h.camera_id=c.id
  cross join lateral (select public.wl_camera_truth(
    c.is_configured,h.health_state::text,h.reason_code::text,h.recording_state::text,
    h.observed_at,h.rec_current_state,h.rec_current_at,v_online) v) t
  where c.site_id=p_site_id
    and c.tenant_id=v_tenant
    and coalesce(c.is_canonical,true);

  return jsonb_build_object(
    'facts_version','watchlog-ai-context-v9',
    'generated_at',now(),
    'site',jsonb_build_object(
      'id',v_site.id,
      'name',v_site.name,
      'timezone',v_site.timezone
    ),
    'business_context',v_ctx,
    'onboarding',v_onboarding,
    'recorder',case when v_recorder_count<=1 then v_diag->'recorder' else null end,
    'recorders',coalesce(v_recorders->'recorders','[]'::jsonb),
    'connectivity',v_diag->'connectivity',
    'capabilities',case
      when v_recorder_count<=1 then v_diag->'capabilities'
      else '{}'::jsonb
    end,
    'capability_known',case
      when v_recorder_count<=1 then coalesce((v_diag->>'capability_known')::boolean,false)
      else false
    end,
    'cameras',v_camera_rows,
    'camera_summary',public.wl_camera_summary(v_camera_rows,v_online),
    'faults',(
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'camera_id',c.id,
            'recorder_id',c.recorder_id,
            'camera',c.name,
            'reason',coalesce(h.reason_code::text,'unknown')
          )
          order by c.name,c.id
        ),
        '[]'::jsonb
      )
      from public.camera_health h
      join public.cameras c on c.id=h.camera_id
      join public.recorders fr
        on fr.id=c.recorder_id
       and fr.tenant_id=c.tenant_id
       and fr.site_id=c.site_id
       and fr.is_configured
      where h.site_id=p_site_id
        and h.tenant_id=v_tenant
        and c.is_configured
        and coalesce(c.is_canonical,true)
        and h.health_state::text='offline'
        and v_online
        and h.observed_at >= now()-interval '30 minutes'   -- 0176: current faults only
        -- 0180: an input that has never had a camera is not a camera fault.
        and public.wl_camera_signal_status(c.id,public.wl_camera_truth(
              true,h.health_state::text,h.reason_code::text,h.recording_state::text,
              h.observed_at,h.rec_current_state,h.rec_current_at,v_online),true,v_online)<>'no_camera'
    ),
    'coverage',v_diag->'coverage',
    'permissions',v_diag->'tiers',
    'recent_events',v_recent,
    'safety',jsonb_build_object(
      'recorder_credentials_leave_site',false,
      'recorder_writes_require_approval',true,
      'unknown_capability_must_not_be_assumed',true
    )
  );
end
$function$;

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

CREATE OR REPLACE FUNCTION public.wl_notifications(p_site_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
        initcap(replace(coalesce(nullif(i.incident_type,''),'Incident'),'_',' ')) as title,
        case
          when c.name is not null then 'Activity needs review on '||c.name||'.'
          else 'Activity at this site needs review.'
        end as body,
        '/incidents/?site='||i.site_id::text as href
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      where i.tenant_id=v_tenant
        and (p_site_id is null or i.site_id=p_site_id)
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
        '/reports/?view=yesterday&date='||r.report_date::text||'&site='||r.site_id::text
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
            then c.name||': camera disconnected'
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_not_verified'
            then c.name||': status not confirmed'
          when f.camera_id is not null and c.name is not null
            then c.name||' needs attention'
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
        '/site-health/?site='||f.site_id::text
      from operational_faults f
      join sites s on s.id=f.site_id
      left join cameras c on c.id=f.camera_id
      where f.tenant_id=v_tenant
        and f.state<>'resolved'
        and (p_site_id is null or f.site_id=p_site_id)
        and f.opened_at >= now()-interval '90 days'
    ),
    ranked as (
      select feed.*, (nr.id is not null) as is_read
      from feed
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
$function$;


-- Owner/admin answer for an empty input: 'switch_off' stops monitoring it (it leaves every count
-- and its fault resolves); 'camera_expected' says a camera belongs there, so it is a disconnected
-- camera (urgent) until one works there.
create or replace function public.wl_set_camera_input(p_camera_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_tenant uuid := public.wl_my_tenant();
  v_role text;
  v_row public.cameras;
begin
  if v_tenant is null then
    raise exception 'not a member of any account' using errcode='42501';
  end if;
  select m.role into v_role
    from public.memberships m
   where m.user_id=auth.uid() and m.tenant_id=v_tenant;
  if v_role is null or not (v_role = any(array['owner','admin'])) then
    raise exception 'this needs the owner or admin role; you are %',
      coalesce(v_role,'not a member') using errcode='42501';
  end if;
  if coalesce(p_action,'') not in ('switch_off','camera_expected') then
    raise exception 'unknown action %', coalesce(p_action,'(none)') using errcode='22023';
  end if;

  update public.cameras c
     set is_configured = case when p_action='switch_off' then false else c.is_configured end,
         analytics_enabled = case when p_action='switch_off' then false else c.analytics_enabled end,
         signal_expected = case when p_action='camera_expected' then true else c.signal_expected end
   where c.id=p_camera_id
     and c.tenant_id=v_tenant
  returning * into v_row;

  if v_row.id is null then
    return jsonb_build_object('ok',false,'reason','unknown_camera');
  end if;

  perform public.wl_reconcile_site_faults(v_row.site_id);

  return jsonb_build_object(
    'ok',true,'camera_id',v_row.id,'site_id',v_row.site_id,'channel',v_row.channel,
    'is_configured',v_row.is_configured,'signal_expected',v_row.signal_expected);
end
$function$;

revoke all on function public.wl_set_camera_input(uuid,text) from public, anon;
grant execute on function public.wl_set_camera_input(uuid,text) to authenticated;
