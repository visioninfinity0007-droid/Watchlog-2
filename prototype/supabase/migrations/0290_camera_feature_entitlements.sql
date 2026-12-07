-- Phase 3: explicit commercial authorization, independent of camera rule configuration.
-- Existing sites remain unmanaged until a platform owner reconciles their actual contract.
-- No entitlement or purchase is inferred from an existing rule. Core health is unaffected.
create table public.camera_feature_entitlement_sites (
  site_id uuid primary key references public.sites(id) on delete cascade,
  enrolled_at timestamptz not null default now(),
  enrolled_by uuid references auth.users(id) on delete set null
);
create table public.camera_feature_entitlements (
  camera_id uuid not null references public.cameras(id) on delete cascade,
  feature_key text not null check (public.wl_analytics_valid_key(feature_key)),
  starts_at timestamptz not null,
  ends_at timestamptz,
  enabled boolean not null,
  authorization_ref text not null check (length(btrim(authorization_ref)) between 4 and 200),
  source text not null check (source in ('purchase','administrative_override')),
  updated_at timestamptz not null default now(),
  primary key (camera_id,feature_key),
  check (isfinite(starts_at) and (ends_at is null or (isfinite(ends_at) and ends_at > starts_at)))
);
alter table public.camera_feature_entitlement_sites enable row level security;
alter table public.camera_feature_entitlements enable row level security;
revoke all on public.camera_feature_entitlement_sites,public.camera_feature_entitlements from public,anon,authenticated,service_role;

-- Internal effective-state check. A legacy site is not a paid entitlement.
create function public.wl_camera_feature_allowed(p_site uuid,p_camera uuid,p_key text,p_at timestamptz)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from public.cameras c where c.id=p_camera and c.site_id=p_site
    and (not exists(select 1 from public.camera_feature_entitlement_sites s where s.site_id=p_site)
      or exists(select 1 from public.camera_feature_entitlements e
        where e.camera_id=c.id and e.feature_key=p_key and e.enabled
          and e.starts_at<=p_at and (e.ends_at is null or p_at<e.ends_at))))
$$;
revoke all on function public.wl_camera_feature_allowed(uuid,uuid,text,timestamptz) from public,anon,authenticated,service_role;

-- Every commercial mutation uses the same site lock as rule writes and has an audit record.
create function public.wl_platform_set_camera_feature(p_tenant uuid,p_site uuid,p_camera uuid,p_key text,
  p_starts timestamptz,p_ends timestamptz,p_enabled boolean,p_source text,p_ref text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare before_row jsonb; after_row jsonb;
begin
  perform public.wl_platform_require(array['platform_owner']);
  perform 1 from public.sites where id=p_site and tenant_id=p_tenant for update;
  if not found then raise exception 'site unavailable' using errcode='42501'; end if;
  if not exists(select 1 from public.cameras where id=p_camera and site_id=p_site and tenant_id=p_tenant and coalesce(is_canonical,true)) then
    raise exception 'camera unavailable' using errcode='42501'; end if;
  if p_key is null or not public.wl_analytics_valid_key(p_key) or p_enabled is null or p_source is null
    or p_source not in ('purchase','administrative_override')
    or length(btrim(coalesce(p_ref,''))) not between 4 and 200
    or length(btrim(coalesce(p_reason,''))) not between 4 and 500
    or p_starts is null or not isfinite(p_starts)
    or (p_ends is not null and (not isfinite(p_ends) or p_ends<=p_starts)) then
    raise exception 'invalid entitlement authorization' using errcode='22023'; end if;
  select to_jsonb(e) into before_row from public.camera_feature_entitlements e where camera_id=p_camera and feature_key=p_key;
  insert into public.camera_feature_entitlements(camera_id,feature_key,starts_at,ends_at,enabled,source,authorization_ref)
    values(p_camera,p_key,p_starts,p_ends,p_enabled,p_source,btrim(p_ref))
    on conflict(camera_id,feature_key) do update set starts_at=excluded.starts_at,ends_at=excluded.ends_at,
      enabled=excluded.enabled,source=excluded.source,authorization_ref=excluded.authorization_ref,updated_at=now()
    returning to_jsonb(camera_feature_entitlements) into after_row;
  perform public.wl_platform_write_audit(p_tenant,'camera_feature_entitlement',p_reason,
    before_row,after_row||jsonb_build_object('site_id',p_site));
  perform public.wl_analytics_bump_site(p_site);
  return after_row;
end $$;
revoke all on function public.wl_platform_set_camera_feature(uuid,uuid,uuid,text,timestamptz,timestamptz,boolean,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_set_camera_feature(uuid,uuid,uuid,text,timestamptz,timestamptz,boolean,text,text,text) to authenticated;

-- Irreversible enrollment via this RPC: no tenant toggle and no silent loss of existing rules.
create function public.wl_platform_enroll_camera_entitlements(p_tenant uuid,p_site uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.wl_platform_require(array['platform_owner']);
  perform 1 from public.sites where id=p_site and tenant_id=p_tenant for update;
  if not found then raise exception 'site unavailable' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,''))) not between 4 and 500 then
    raise exception 'audit reason required' using errcode='22023'; end if;
  if exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) then
    return jsonb_build_object('site_id',p_site,'managed',true,'changed',false); end if;
  if exists(select 1 from public.monitoring_rules r where r.site_id=p_site and r.enabled and r.rule_type<>'health'
    and not exists(select 1 from public.camera_feature_entitlements e where e.camera_id=r.camera_id
      and e.feature_key=r.analytic_key and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at))) then
    raise exception 'reconcile existing enabled features before enrollment' using errcode='55000'; end if;
  insert into public.camera_feature_entitlement_sites(site_id,enrolled_by) values(p_site,auth.uid());
  perform public.wl_platform_write_audit(p_tenant,'camera_feature_entitlement_enrollment',p_reason,null,jsonb_build_object('site_id',p_site));
  perform public.wl_analytics_bump_site(p_site);
  return jsonb_build_object('site_id',p_site,'managed',true,'changed',true);
end $$;
revoke all on function public.wl_platform_enroll_camera_entitlements(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_enroll_camera_entitlements(uuid,uuid,text) to authenticated;

-- Protect all rule writers, including legacy RPC and direct writes by service jobs.
create function public.wl_guard_camera_feature_rule()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform 1 from public.sites where id=new.site_id and tenant_id=new.tenant_id for update;
  if not found or not exists(select 1 from public.cameras where id=new.camera_id and site_id=new.site_id and tenant_id=new.tenant_id) then
    raise exception 'rule camera scope mismatch' using errcode='42501'; end if;
  if new.enabled and new.rule_type<>'health' and not public.wl_camera_feature_allowed(new.site_id,new.camera_id,new.analytic_key,now()) then
    raise exception 'camera feature is not authorized' using errcode='42501'; end if;
  return new;
end $$;
revoke all on function public.wl_guard_camera_feature_rule() from public,anon,authenticated,service_role;
create trigger camera_feature_rule_guard before insert or update of enabled,analytic_key,camera_id,site_id,tenant_id,rule_type
on public.monitoring_rules for each row execute function public.wl_guard_camera_feature_rule();

-- Scoped customer view exposes commercial state separately from configured rules.
-- No contract reference or internal approval note is returned.
create function public.wl_my_camera_features(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_tenant uuid:=public.wl_assert_my_site(p_site); v_managed boolean;
begin
  select exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) into v_managed;
  return jsonb_build_object('site_id',p_site,'managed',v_managed,'features',coalesce((
    select jsonb_agg(jsonb_build_object('camera_id',e.camera_id,'feature_key',e.feature_key,
      'starts_at',e.starts_at,'ends_at',e.ends_at,'enabled',e.enabled,
      'effective',v_managed and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at))
      order by e.camera_id,e.feature_key)
    from public.camera_feature_entitlements e join public.cameras c on c.id=e.camera_id
    where c.site_id=p_site and c.tenant_id=v_tenant),'[]'::jsonb));
end $$;
revoke all on function public.wl_my_camera_features(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_camera_features(uuid) to authenticated;

-- Derive a stable config token from active grants, including time boundaries.
create or replace function public.wl_agent_analytics_config(
  p_agent_id uuid,
  p_agent_key text,
  p_known_version bigint default 0
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_agent public.agents;
  v_version bigint;
  v_multi boolean;
  v_config jsonb;
  v_requests jsonb;
begin
  v_agent := public.wl_auth_agent(p_agent_id,p_agent_key);
  if v_agent.id is null then
    raise exception 'agent not recognised' using errcode='28000';
  end if;

  perform public.wl_assert_current_agent_authority(
    v_agent.id,v_agent.site_id
  );

  select analytics_config_version,coalesce(multi_agent_enabled,false)
    into v_version,v_multi
    from public.sites
   where id=v_agent.site_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'request_id',cr.id,
        'camera_id',cr.camera_id,
        'recorder_id',c.recorder_id,
        'channel',c.channel
      )
      order by cr.requested_at
    ),
    '[]'::jsonb
  )
  into v_requests
  from public.camera_snapshot_requests cr
  join public.cameras c
    on c.id=cr.camera_id
   and c.tenant_id=v_agent.tenant_id
   and c.site_id=v_agent.site_id
   and c.recorder_id is not null
  where cr.site_id=v_agent.site_id
    and cr.tenant_id=v_agent.tenant_id
    and cr.completed_at is null
    and coalesce(c.is_canonical,true);

  -- Managed sites need a token that changes at an effective-date boundary even
  -- when nobody writes a row. Keep it within JSON's safe integer range.
  if exists(select 1 from public.camera_feature_entitlement_sites where site_id=v_agent.site_id) then
    select 4503599627370496 + (hashtextextended(v_version::text || ':' ||
      coalesce(string_agg(e.camera_id::text || ':' || e.feature_key,',' order by e.camera_id,e.feature_key),''),0)
      & 4503599627370495::bigint)
      into v_version
      from public.camera_feature_entitlements e join public.cameras c on c.id=e.camera_id
      where c.site_id=v_agent.site_id and c.tenant_id=v_agent.tenant_id
        and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at);
  end if;
  if coalesce(p_known_version,0)=v_version then
    return jsonb_build_object(
      'version',v_version,
      'changed',false,
      'multi_agent_enabled',v_multi,
      'snapshot_requests',v_requests
    );
  end if;

  select jsonb_build_object(
    'site_id',s.id,
    'site_type',s.site_type,
    'timezone',s.timezone,
    'version',v_version,
    'multi_agent_enabled',coalesce(s.multi_agent_enabled,false),
    'schedules',coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',ms.id,
          'name',ms.name,
          'timezone',ms.timezone,
          'schedule',ms.schedule_json,
          'enabled',ms.enabled
        )
      )
      from public.monitoring_schedules ms
      where ms.site_id=s.id and ms.enabled
    ),'[]'::jsonb),
    'cameras',coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',c.id,
          'recorder_id',c.recorder_id,
          'channel',c.channel,
          'name',c.name,
          'purpose',c.purpose,
          'analytics_enabled',c.analytics_enabled,
          'rules',coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id',r.id,
                'analytic_key',r.analytic_key,
                'name',r.name,
                'rule_type',r.rule_type,
                'object_classes',r.object_classes,
                'geometry',r.geometry_json,
                'direction',r.direction_json,
                'schedule_id',r.schedule_id,
                'dwell_seconds',r.dwell_seconds,
                'sample_seconds',r.sample_seconds,
                'severity',r.severity,
                'promote_incident',r.promote_incident,
                'occupancy_min',r.occupancy_min,
                'occupancy_max',r.occupancy_max,
                'confidence_min',r.confidence_min,
                'cooldown_seconds',r.cooldown_seconds,
                'actions',coalesce(r.actions,'[]'::jsonb),
                'evidence_json',coalesce(r.evidence_json,'{}'::jsonb),
                'sensitive',coalesce(r.sensitive,false),
                'review_required',coalesce(r.review_required,false),
                'rule_version',r.rule_version
              )
            )
            from public.monitoring_rules r
            where r.camera_id=c.id
              and r.enabled
              and r.rule_type<>'health'
              and public.wl_camera_feature_allowed(s.id,c.id,r.analytic_key,now())
          ),'[]'::jsonb)
        )
        order by
          c.recorder_id,
          case when c.channel~'^[0-9]+$' then c.channel::int
               else 2147483647 end,
          c.channel
      )
      from public.cameras c
      where c.site_id=s.id
        and c.tenant_id=v_agent.tenant_id
        and c.analytics_enabled
        and coalesce(c.is_canonical,true)
    ),'[]'::jsonb)
  )
  into v_config
  from public.sites s
  where s.id=v_agent.site_id
    and s.tenant_id=v_agent.tenant_id;

  return jsonb_build_object(
    'version',v_version,
    'changed',true,
    'multi_agent_enabled',v_multi,
    'config',v_config,
    'snapshot_requests',v_requests
  );
end
$function$;

-- Reject unauthorized measurements even from a stale recorder configuration.
create or replace function public.wl_ingest_analytic_events(
  p_agent_id uuid,
  p_agent_key text,
  p_events jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_agent public.agents;
  v_received int;
  v_inserted int;
  v_promoted int := 0;
  v_legacy_recorder_id uuid := null;
begin
  v_agent := public.wl_auth_agent(p_agent_id,p_agent_key);
  if v_agent.id is null then
    raise exception 'agent not recognised' using errcode='28000';
  end if;

  if p_events is null or jsonb_typeof(p_events)<>'array' then
    raise exception 'events must be a JSON array' using errcode='22023';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_events) e
     where nullif(e->>'recorder_id','') is not null
  ) then
    perform public.wl_assert_current_agent_authority(
      v_agent.id,v_agent.site_id
    );
  end if;

  select count(*) into v_received
    from jsonb_array_elements(p_events);

  -- Backward compatibility: old analytics runtime emits no recorder_id.
  -- That remains safe only while exactly one recorder exists at the site.
  if exists (
    select 1 from jsonb_array_elements(p_events) e
     where nullif(e->>'recorder_id','') is null
  ) then
    v_legacy_recorder_id := public.wl_legacy_recorder_for_agent(v_agent.id);
  end if;

  -- Explicit recorder IDs are structural identity, not best-effort metadata.
  -- Invalid/foreign recorder identity fails closed rather than silently skipping.
  if exists (
    select 1 from jsonb_array_elements(p_events) e
     where nullif(e->>'recorder_id','') is not null
       and (
         public.wl_try_uuid(e->>'recorder_id') is null
         or not exists (
           select 1 from public.recorders r
            where r.id=public.wl_try_uuid(e->>'recorder_id')
              and r.tenant_id=v_agent.tenant_id
              and r.site_id=v_agent.site_id
              and r.is_configured
         )
       )
  ) then
    raise exception 'analytic event recorder not configured for this agent site'
      using errcode='42501';
  end if;

  with incoming as (
    select
      e,
      public.wl_try_uuid(e->>'rule_id') as rule_id,
      coalesce(
        public.wl_try_uuid(e->>'recorder_id'),
        v_legacy_recorder_id
      ) as recorder_id,
      e->>'channel' as channel,
      coalesce(nullif(e->>'event_type',''),'measurement') as event_type,
      nullif(e->>'object_class','') as object_class,
      nullif(e->>'track_key','') as track_key,
      nullif(e->>'direction','') as direction,
      (e->>'occurred_at')::timestamptz as occurred_at,
      nullif(e->>'duration_seconds','')::numeric as duration_seconds,
      coalesce(nullif(e->>'dedupe_key',''),md5(e::text)) as dedupe_key,
      coalesce(e->'metadata','{}'::jsonb) as metadata
    from jsonb_array_elements(p_events) e
    where e->>'occurred_at' is not null
      and e->>'channel' is not null
  ),
  valid as (
    select
      i.*,
      c.id as camera_id,
      r.analytic_key,
      r.promote_incident,
      r.severity,
      r.name as rule_name
    from incoming i
    join public.cameras c
      on c.site_id=v_agent.site_id
     and c.tenant_id=v_agent.tenant_id
     and c.recorder_id=i.recorder_id
     and c.channel=i.channel
    join public.monitoring_rules r
      on r.id=i.rule_id
     and r.camera_id=c.id
     and r.site_id=v_agent.site_id
     and r.tenant_id=v_agent.tenant_id
     and r.enabled
     and r.rule_type<>'health'
     and public.wl_camera_feature_allowed(v_agent.site_id,c.id,r.analytic_key,now())
     and public.wl_camera_feature_allowed(v_agent.site_id,c.id,r.analytic_key,i.occurred_at)
    where i.object_class is null
       or i.object_class in ('person','car','motorcycle')
  ),
  ins as (
    insert into public.analytic_events(
      tenant_id,site_id,recorder_id,camera_id,agent_id,
      monitoring_rule_id,analytic_key,event_type,
      object_class,track_key,direction,occurred_at,
      duration_seconds,dedupe_key,metadata_json
    )
    select
      v_agent.tenant_id,v_agent.site_id,v.recorder_id,v.camera_id,v_agent.id,
      v.rule_id,v.analytic_key,v.event_type,
      v.object_class,v.track_key,v.direction,v.occurred_at,
      v.duration_seconds,v.dedupe_key,v.metadata
    from valid v
    on conflict(tenant_id,dedupe_key) do nothing
    returning id
  )
  select count(*) into v_inserted from ins;

  with candidates as (
    select ae.*,r.name as rule_name,r.severity
      from public.analytic_events ae
      join public.monitoring_rules r on r.id=ae.monitoring_rule_id
     where ae.agent_id=v_agent.id
       and ae.received_at>now()-interval '2 minutes'
       and r.promote_incident
       and public.wl_camera_feature_allowed(ae.site_id,ae.camera_id,r.analytic_key,now())
  ),
  put as (
    insert into public.events(
      tenant_id,site_id,recorder_id,camera_id,agent_id,
      event_type,device_ts,agent_ts,dedupe_key,payload
    )
    select
      v_agent.tenant_id,v_agent.site_id,c.recorder_id,c.camera_id,v_agent.id,
      'analytic_'||c.event_type,c.occurred_at,now(),
      'analytics:'||c.dedupe_key,
      jsonb_build_object(
        'analytic_event_id',c.id,
        'analytic_key',c.analytic_key,
        'rule_id',c.monitoring_rule_id,
        'rule',c.rule_name,
        'severity',c.severity,
        'object_class',c.object_class,
        'direction',c.direction,
        'duration_seconds',c.duration_seconds,
        'metadata',c.metadata_json
      )
    from candidates c
    on conflict(tenant_id,dedupe_key) do nothing
    returning 1
  )
  select count(*) into v_promoted from put;

  update public.agents set last_seen_at=now() where id=v_agent.id;

  return jsonb_build_object(
    'received',v_received,
    'inserted',v_inserted,
    'skipped',v_received-v_inserted,
    'promoted_incidents',v_promoted,
    'server_time',now()
  );
end
$function$;
