-- =====================================================================
-- 0176 — Camera and recording status: current truth only.
--
-- Owner views (wl_ai_context -> Home, Control Room, System Health, Ask WatchLog; and
-- wl_my_site_diagnosis) passed camera_health through raw. At Al-Khalid that showed:
--   * channels with no video signal (video_loss: nothing connected, or a camera without power)
--     as "recording confirmed";
--   * camera states from 26 Oct as current although the site PC had been offline for days;
--   * the site as online whenever the recorder's own push link was alive.
-- wl_camera_truth is the one rule both functions use:
--   * no video signal -> recording 'unknown' + no_signal=true (last known 'no_signal');
--   * not monitored (is_configured=false) -> unknown;
--   * a state counts as current only while the site PC is online and the state is <30 min old;
--     otherwise 'unknown', with last_known_* kept for "last known" wording.
-- Connectivity ignores recorder-push agents; camera faults are current-only.
-- =====================================================================

create or replace function public.wl_camera_truth(
  p_configured boolean, p_health text, p_reason text, p_recording text,
  p_observed timestamptz, p_rec_state text, p_rec_at timestamptz, p_online boolean)
returns jsonb
language sql stable
set search_path = public, pg_temp
as $$
  with v as (
    select coalesce(p_configured,false) cfg,
           coalesce(p_health,'unknown') lh,
           coalesce(p_health,'')='offline' and coalesce(p_reason,'') in ('video_loss','channel_missing') no_signal,
           coalesce(p_online,false) and coalesce(p_observed >= now()-interval '30 minutes',false) fresh_h,
           coalesce(p_online,false) and coalesce(p_rec_at >= now()-interval '30 minutes',false) fresh_r
  )
  select jsonb_build_object(
    'health_state', case when cfg and fresh_h then lh else 'unknown' end,
    'recording_state', case
        when not cfg or no_signal then 'unknown'
        when fresh_r then coalesce(p_rec_state,p_recording,'unknown')
        else 'unknown' end,
    'no_signal', cfg and no_signal,
    'stale', not fresh_h,
    'last_known_health_state', case when cfg then lh else 'unknown' end,
    'last_known_recording_state', case
        when not cfg then 'unknown'
        when no_signal then 'no_signal'
        else coalesce(p_recording,'unknown') end)
  from v
$$;
revoke all on function public.wl_camera_truth(boolean,text,text,text,timestamptz,text,timestamptz,boolean) from public, anon, authenticated;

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
    'facts_version','watchlog-ai-context-v8',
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
