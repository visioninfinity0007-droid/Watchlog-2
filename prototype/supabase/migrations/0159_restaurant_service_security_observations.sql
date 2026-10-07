-- 0159 - Restaurant service-team and security/safety observation contract.
--
-- Adds structured per-image evidence for visible service actions and security/safety review.
-- Anonymous service-actor keys are service-day scoped continuity labels, never identity.
-- Security rows are review candidates only; this migration does not auto-confirm or auto-alert incidents.

alter table public.restaurant_table_observations
  add column if not exists service_interaction_observed boolean null;

update public.restaurant_table_observations
set service_interaction_observed=staff_present
where service_interaction_observed is null and staff_present is not null;

comment on column public.restaurant_table_observations.service_interaction_observed is
  'A defensible visible table-service interaction at/for the occupied table. Not identity, attendance, headcount or productivity.';

create table if not exists public.restaurant_service_actor_observations (
  event_id bigint not null references public.snapshot_visual_reviews(event_id) on delete cascade,
  actor_local_key text not null,
  action_type text not null check (action_type in (
    'approach','occupied_table_interaction','serve','clear_reset','handoff_pickup','carry_service_item','other_service'
  )),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  camera_id uuid null references public.cameras(id) on delete set null,
  captured_at timestamptz not null,
  table_keys text[] not null default '{}',
  continuity_hint text null,
  day_actor_key text null,
  continuity_confidence numeric(5,4) null check (
    continuity_confidence is null or (continuity_confidence>=0 and continuity_confidence<=1)
  ),
  confidence numeric(5,4) null check (confidence is null or (confidence>=0 and confidence<=1)),
  source text not null default 'vision' check (source in ('vision','manual_review','reconciled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(event_id,actor_local_key,action_type)
);

comment on table public.restaurant_service_actor_observations is
  'Per-observation anonymous visible service activity. day_actor_key may only be assigned within one service day after continuity review; it is not a person identity.';
comment on column public.restaurant_service_actor_observations.continuity_hint is
  'Non-biometric visible continuity cue for review (for example clothing colour/action context). It cannot establish identity by itself.';
comment on column public.restaurant_service_actor_observations.day_actor_key is
  'Optional service-day-scoped anonymous continuity key. Never a name, biometric identifier, attendance ID or cross-day identity.';

create index if not exists restaurant_service_actor_site_time_idx
  on public.restaurant_service_actor_observations(site_id,captured_at);
create index if not exists restaurant_service_actor_day_key_idx
  on public.restaurant_service_actor_observations(site_id,day_actor_key,captured_at)
  where day_actor_key is not null;

create table if not exists public.restaurant_security_observations (
  event_id bigint primary key references public.snapshot_visual_reviews(event_id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  camera_id uuid null references public.cameras(id) on delete set null,
  captured_at timestamptz not null,
  physical_aggression boolean null,
  weapon_like_object boolean null,
  unexpected_smoke_or_uncontrolled_flame boolean null,
  person_down_or_fall boolean null,
  forced_or_unusual_access boolean null,
  till_area_exception boolean null,
  camera_tamper_or_obstruction boolean null,
  crowd_escalation boolean null,
  object_removal_candidate boolean null,
  route_obstruction boolean null,
  kitchen_safety_exception boolean null,
  candidates jsonb not null default '[]'::jsonb check (jsonb_typeof(candidates)='array'),
  confidence numeric(5,4) null check (confidence is null or (confidence>=0 and confidence<=1)),
  review_state text not null default 'candidate_only'
    check (review_state in ('candidate_only','reviewed_clear','reviewed_attention','reviewed_serious')),
  reviewed_at timestamptz null,
  review_note text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.restaurant_security_observations is
  'Per-observation security/safety candidate review. Candidate flags are not confirmed incidents; serious or ambiguous cases require the governed incident/evidence review path.';

create index if not exists restaurant_security_site_time_idx
  on public.restaurant_security_observations(site_id,captured_at);
create index if not exists restaurant_security_attention_idx
  on public.restaurant_security_observations(site_id,review_state,captured_at);

alter table public.restaurant_service_actor_observations enable row level security;
alter table public.restaurant_security_observations enable row level security;

revoke all on public.restaurant_service_actor_observations from public,anon,authenticated;
revoke all on public.restaurant_security_observations from public,anon,authenticated;
grant all on public.restaurant_service_actor_observations to service_role;
grant all on public.restaurant_security_observations to service_role;

drop policy if exists restaurant_service_actor_no_direct on public.restaurant_service_actor_observations;
create policy restaurant_service_actor_no_direct on public.restaurant_service_actor_observations
  for all to authenticated using (false) with check (false);

drop policy if exists restaurant_security_no_direct on public.restaurant_security_observations;
create policy restaurant_security_no_direct on public.restaurant_security_observations
  for all to authenticated using (false) with check (false);

create or replace function public.wl_extract_restaurant_visual_observation()
returns trigger
language plpgsql
set search_path=public
as $function$
declare
  v_profile public.restaurant_camera_profiles;
  v_rest jsonb;
  v_row jsonb;
  v_actor jsonb;
  v_action jsonb;
  v_security jsonb;
  v_table public.restaurant_tables;
  v_visible integer;
  v_staff integer;
  v_occ integer;
  v_served integer;
  v_kitchen numeric;
  v_handoff numeric;
  v_conf numeric;
  v_counter boolean;
  v_actor_key text;
  v_action_type text;
  v_table_keys text[];
begin
  if new.status <> 'done' or new.analysis is null or jsonb_typeof(new.analysis) <> 'object' then
    return new;
  end if;

  select * into v_profile
    from public.restaurant_camera_profiles
   where camera_id=new.camera_id
     and site_id=new.site_id
     and tenant_id=new.tenant_id
     and enabled;
  if v_profile.camera_id is null then return new; end if;

  v_rest := new.analysis->'restaurant';
  if (v_rest is null or jsonb_typeof(v_rest)<>'object')
     and jsonb_typeof(new.analysis->'business')='object' then
    v_rest := new.analysis->'business'->'restaurant';
  end if;
  if v_rest is null or jsonb_typeof(v_rest)<>'object' then return new; end if;

  v_visible := case when coalesce(v_rest->>'visible_customers','') ~ '^\\d+$'
                    then (v_rest->>'visible_customers')::integer end;
  v_staff := case when coalesce(v_rest->>'staff_count','') ~ '^\\d+$'
                  then (v_rest->>'staff_count')::integer end;
  v_occ := case when coalesce(v_rest->>'occupied_tables','') ~ '^\\d+$'
                then (v_rest->>'occupied_tables')::integer end;
  v_served := case when coalesce(v_rest->>'served_tables','') ~ '^\\d+$'
                   then (v_rest->>'served_tables')::integer end;
  v_kitchen := case when coalesce(v_rest->>'kitchen_load','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
                    then (v_rest->>'kitchen_load')::numeric end;
  v_handoff := case when coalesce(v_rest->>'handoff_load','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
                    then (v_rest->>'handoff_load')::numeric end;
  v_conf := case when coalesce(v_rest->>'confidence','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
                 then (v_rest->>'confidence')::numeric end;
  v_counter := case
    when lower(coalesce(v_rest->>'counter_active','')) in ('true','1','yes') then true
    when lower(coalesce(v_rest->>'counter_active','')) in ('false','0','no') then false
  end;

  if v_profile.analytics_role <> 'dining_floor' then
    v_visible := null; v_occ := null; v_served := null;
  end if;
  if v_profile.analytics_role <> 'kitchen' then v_kitchen := null; end if;
  if v_profile.analytics_role <> 'service_handoff' then v_handoff := null; end if;
  if v_profile.analytics_role <> 'cash_counter' then v_counter := null; end if;

  insert into public.restaurant_visual_observations(
    event_id,tenant_id,site_id,camera_id,captured_at,camera_role,
    visible_customers,staff_count,occupied_tables,served_tables,
    kitchen_load,handoff_load,counter_active,confidence,activity,schema_version,updated_at
  ) values (
    new.event_id,new.tenant_id,new.site_id,new.camera_id,new.captured_at,v_profile.analytics_role,
    v_visible,v_staff,v_occ,v_served,v_kitchen,v_handoff,v_counter,
    v_conf,v_rest,coalesce(nullif(v_rest->>'schema_version',''),'restaurant-vision-v5'),now()
  )
  on conflict(event_id) do update set
    camera_role=excluded.camera_role,
    visible_customers=excluded.visible_customers,
    staff_count=excluded.staff_count,
    occupied_tables=excluded.occupied_tables,
    served_tables=excluded.served_tables,
    kitchen_load=excluded.kitchen_load,
    handoff_load=excluded.handoff_load,
    counter_active=excluded.counter_active,
    confidence=excluded.confidence,
    activity=excluded.activity,
    schema_version=excluded.schema_version,
    updated_at=now();

  if v_profile.analytics_role='dining_floor'
     and jsonb_typeof(v_rest->'tables')='array' then
    for v_row in select value from jsonb_array_elements(v_rest->'tables')
    loop
      if jsonb_typeof(v_row)<>'object' or coalesce(v_row->>'table_key','')='' then continue; end if;
      select * into v_table
        from public.restaurant_tables
       where site_id=new.site_id and camera_id=new.camera_id
         and table_key=v_row->>'table_key' and active
       limit 1;
      if v_table.id is null then continue; end if;

      insert into public.restaurant_table_observations(
        event_id,table_id,tenant_id,site_id,camera_id,captured_at,
        occupied,customer_count,food_present,drinks_present,staff_present,
        service_interaction_observed,clearing_state,combined_group,visibility_quality,confidence
      ) values (
        new.event_id,v_table.id,new.tenant_id,new.site_id,new.camera_id,new.captured_at,
        case when lower(coalesce(v_row->>'occupied','')) in ('true','1','yes') then true
             when lower(coalesce(v_row->>'occupied','')) in ('false','0','no') then false end,
        case when coalesce(v_row->>'customer_count','') ~ '^\\d+$'
             then (v_row->>'customer_count')::integer end,
        case when lower(coalesce(v_row->>'food_present','')) in ('true','1','yes') then true
             when lower(coalesce(v_row->>'food_present','')) in ('false','0','no') then false end,
        case when lower(coalesce(v_row->>'drinks_present','')) in ('true','1','yes') then true
             when lower(coalesce(v_row->>'drinks_present','')) in ('false','0','no') then false end,
        case when lower(coalesce(v_row->>'staff_present','')) in ('true','1','yes') then true
             when lower(coalesce(v_row->>'staff_present','')) in ('false','0','no') then false end,
        case when lower(coalesce(v_row->>'service_interaction_observed',v_row->>'staff_present','')) in ('true','1','yes') then true
             when lower(coalesce(v_row->>'service_interaction_observed',v_row->>'staff_present','')) in ('false','0','no') then false end,
        case when lower(coalesce(v_row->>'clearing_state','')) in ('true','1','yes') then true
             when lower(coalesce(v_row->>'clearing_state','')) in ('false','0','no') then false end,
        nullif(left(coalesce(v_row->>'combined_group',''),80),''),
        case when coalesce(v_row->>'visibility_quality','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
             then (v_row->>'visibility_quality')::numeric end,
        case when coalesce(v_row->>'confidence','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
             then (v_row->>'confidence')::numeric end
      )
      on conflict(event_id,table_id) do update set
        occupied=excluded.occupied,
        customer_count=excluded.customer_count,
        food_present=excluded.food_present,
        drinks_present=excluded.drinks_present,
        staff_present=excluded.staff_present,
        service_interaction_observed=excluded.service_interaction_observed,
        clearing_state=excluded.clearing_state,
        combined_group=excluded.combined_group,
        visibility_quality=excluded.visibility_quality,
        confidence=excluded.confidence;
    end loop;
  end if;

  delete from public.restaurant_service_actor_observations where event_id=new.event_id;
  if jsonb_typeof(v_rest->'service_actors')='array' then
    for v_actor in select value from jsonb_array_elements(v_rest->'service_actors')
    loop
      if jsonb_typeof(v_actor)<>'object' then continue; end if;
      v_actor_key:=nullif(left(coalesce(v_actor->>'actor_local_key',''),80),'');
      if v_actor_key is null then continue; end if;

      select coalesce(array_agg(left(value,80)),'{}'::text[]) into v_table_keys
      from jsonb_array_elements_text(
        case when jsonb_typeof(v_actor->'table_keys')='array' then v_actor->'table_keys' else '[]'::jsonb end
      );

      if jsonb_typeof(v_actor->'action_types')='array' then
        for v_action in select to_jsonb(value) from jsonb_array_elements_text(v_actor->'action_types')
        loop
          v_action_type:=trim(both '"' from v_action::text);
          if v_action_type not in ('approach','occupied_table_interaction','serve','clear_reset','handoff_pickup','carry_service_item','other_service') then
            continue;
          end if;
          insert into public.restaurant_service_actor_observations(
            event_id,actor_local_key,action_type,tenant_id,site_id,camera_id,captured_at,
            table_keys,continuity_hint,continuity_confidence,confidence,source,updated_at
          ) values (
            new.event_id,v_actor_key,v_action_type,new.tenant_id,new.site_id,new.camera_id,new.captured_at,
            coalesce(v_table_keys,'{}'::text[]),
            nullif(left(coalesce(v_actor->>'continuity_hint',''),240),''),
            case when coalesce(v_actor->>'continuity_confidence','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
                 then (v_actor->>'continuity_confidence')::numeric end,
            case when coalesce(v_actor->>'confidence','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
                 then (v_actor->>'confidence')::numeric end,
            'vision',now()
          ) on conflict(event_id,actor_local_key,action_type) do update set
            table_keys=excluded.table_keys,
            continuity_hint=excluded.continuity_hint,
            continuity_confidence=excluded.continuity_confidence,
            confidence=excluded.confidence,
            updated_at=now();
        end loop;
      end if;
    end loop;
  end if;

  v_security:=v_rest->'security_review';
  if jsonb_typeof(v_security)='object' then
    insert into public.restaurant_security_observations(
      event_id,tenant_id,site_id,camera_id,captured_at,
      physical_aggression,weapon_like_object,unexpected_smoke_or_uncontrolled_flame,
      person_down_or_fall,forced_or_unusual_access,till_area_exception,
      camera_tamper_or_obstruction,crowd_escalation,object_removal_candidate,
      route_obstruction,kitchen_safety_exception,candidates,confidence,updated_at
    ) values (
      new.event_id,new.tenant_id,new.site_id,new.camera_id,new.captured_at,
      case when lower(coalesce(v_security->>'physical_aggression','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'physical_aggression','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'weapon_like_object','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'weapon_like_object','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'unexpected_smoke_or_uncontrolled_flame','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'unexpected_smoke_or_uncontrolled_flame','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'person_down_or_fall','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'person_down_or_fall','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'forced_or_unusual_access','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'forced_or_unusual_access','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'till_area_exception','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'till_area_exception','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'camera_tamper_or_obstruction','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'camera_tamper_or_obstruction','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'crowd_escalation','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'crowd_escalation','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'object_removal_candidate','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'object_removal_candidate','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'route_obstruction','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'route_obstruction','')) in ('false','0','no') then false end,
      case when lower(coalesce(v_security->>'kitchen_safety_exception','')) in ('true','1','yes') then true when lower(coalesce(v_security->>'kitchen_safety_exception','')) in ('false','0','no') then false end,
      case when jsonb_typeof(v_security->'candidates')='array' then v_security->'candidates' else '[]'::jsonb end,
      case when coalesce(v_security->>'confidence','') ~ '^(0(\\.\\d+)?|1(\\.0+)?)$'
           then (v_security->>'confidence')::numeric end,
      now()
    )
    on conflict(event_id) do update set
      physical_aggression=excluded.physical_aggression,
      weapon_like_object=excluded.weapon_like_object,
      unexpected_smoke_or_uncontrolled_flame=excluded.unexpected_smoke_or_uncontrolled_flame,
      person_down_or_fall=excluded.person_down_or_fall,
      forced_or_unusual_access=excluded.forced_or_unusual_access,
      till_area_exception=excluded.till_area_exception,
      camera_tamper_or_obstruction=excluded.camera_tamper_or_obstruction,
      crowd_escalation=excluded.crowd_escalation,
      object_removal_candidate=excluded.object_removal_candidate,
      route_obstruction=excluded.route_obstruction,
      kitchen_safety_exception=excluded.kitchen_safety_exception,
      candidates=excluded.candidates,
      confidence=excluded.confidence,
      updated_at=now();
  end if;

  return new;
exception when others then
  -- Structured restaurant extraction must never block canonical visual-review completion.
  return new;
end
$function$;

drop trigger if exists trg_extract_restaurant_visual_observation on public.snapshot_visual_reviews;
create trigger trg_extract_restaurant_visual_observation
after insert or update of status,analysis on public.snapshot_visual_reviews
for each row execute function public.wl_extract_restaurant_visual_observation();

create or replace function public.wl_restaurant_service_security_day(
  p_site_id uuid,
  p_date date default null
) returns jsonb
language plpgsql
stable
security definer
set search_path=public,pg_temp
as $function$
declare
  v_tenant uuid := public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_date date;
  v_local_now timestamp;
  v_start timestamptz;
  v_end timestamptz;
  v_service jsonb;
  v_security jsonb;
begin
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;

  v_local_now:=now() at time zone v_site.timezone;
  v_date:=coalesce(p_date,v_local_now::date);
  if p_date is null and coalesce(v_ctx.overnight,false)
     and v_ctx.open_time is not null and v_ctx.close_time is not null
     and v_ctx.close_time<=v_ctx.open_time and v_local_now::time<v_ctx.open_time then
    v_date:=v_date-1;
  end if;

  v_start := (v_date+coalesce(v_ctx.open_time,'00:00'::time)) at time zone v_site.timezone;
  if coalesce(v_ctx.overnight,false) and v_ctx.close_time<=v_ctx.open_time then
    v_end := ((v_date+1)+v_ctx.close_time) at time zone v_site.timezone;
  else
    v_end := (v_date+coalesce(v_ctx.close_time,'23:59:59'::time)) at time zone v_site.timezone;
  end if;

  with base as (
    select * from public.restaurant_service_actor_observations
    where site_id=p_site_id and tenant_id=v_tenant and captured_at>=v_start and captured_at<v_end
  ),
  action_counts as (
    select action_type,count(*)::integer n from base group by action_type order by action_type
  ),
  hourly as (
    select to_char(date_trunc('hour',captured_at at time zone v_site.timezone),'HH24:00') period,
           count(*)::integer actions,
           count(distinct day_actor_key)::integer tracked_actors
    from base
    group by date_trunc('hour',captured_at at time zone v_site.timezone)
    order by date_trunc('hour',captured_at at time zone v_site.timezone)
  ),
  tracked as (
    select day_actor_key,count(distinct event_id)::integer observations,
           count(*)::integer actions,
           array_agg(distinct action_type order by action_type) action_types
    from base
    where day_actor_key is not null
    group by day_actor_key
  )
  select jsonb_build_object(
    'visible_service_actions',count(*)::integer,
    'action_counts',coalesce((select jsonb_agg(to_jsonb(a)) from action_counts a),'[]'::jsonb),
    'hourly',coalesce((select jsonb_agg(to_jsonb(h) order by h.period) from hourly h),'[]'::jsonb),
    'estimated_distinct_visible_service_actors',
      case when count(*) filter(where day_actor_key is not null)=0 then null
           else count(distinct day_actor_key) filter(where day_actor_key is not null) end,
    'distinct_actor_status',
      case when count(*) filter(where day_actor_key is not null)=0 then 'unavailable' else 'estimated' end,
    'actor_tracks',coalesce((select jsonb_agg(to_jsonb(t) order by t.day_actor_key) from tracked t),'[]'::jsonb),
    'measurement_note',
      'Service-actor keys are anonymous service-day continuity estimates, not employee identity, attendance or productivity.'
  ) into v_service
  from base;

  with base as (
    select * from public.restaurant_security_observations
    where site_id=p_site_id and tenant_id=v_tenant and captured_at>=v_start and captured_at<v_end
  ),
  flags as (
    select
      count(*)::integer reviewed_observations,
      count(*) filter(where physical_aggression)::integer physical_aggression,
      count(*) filter(where weapon_like_object)::integer weapon_like_object,
      count(*) filter(where unexpected_smoke_or_uncontrolled_flame)::integer unexpected_smoke_or_uncontrolled_flame,
      count(*) filter(where person_down_or_fall)::integer person_down_or_fall,
      count(*) filter(where forced_or_unusual_access)::integer forced_or_unusual_access,
      count(*) filter(where till_area_exception)::integer till_area_exception,
      count(*) filter(where camera_tamper_or_obstruction)::integer camera_tamper_or_obstruction,
      count(*) filter(where crowd_escalation)::integer crowd_escalation,
      count(*) filter(where object_removal_candidate)::integer object_removal_candidate,
      count(*) filter(where route_obstruction)::integer route_obstruction,
      count(*) filter(where kitchen_safety_exception)::integer kitchen_safety_exception,
      count(*) filter(where review_state='reviewed_serious')::integer reviewed_serious,
      count(*) filter(where review_state='reviewed_attention')::integer reviewed_attention
    from base
  )
  select jsonb_build_object(
    'reviewed_observations',f.reviewed_observations,
    'candidate_counts',jsonb_build_object(
      'physical_aggression',f.physical_aggression,
      'weapon_like_object',f.weapon_like_object,
      'unexpected_smoke_or_uncontrolled_flame',f.unexpected_smoke_or_uncontrolled_flame,
      'person_down_or_fall',f.person_down_or_fall,
      'forced_or_unusual_access',f.forced_or_unusual_access,
      'till_area_exception',f.till_area_exception,
      'camera_tamper_or_obstruction',f.camera_tamper_or_obstruction,
      'crowd_escalation',f.crowd_escalation,
      'object_removal_candidate',f.object_removal_candidate,
      'route_obstruction',f.route_obstruction,
      'kitchen_safety_exception',f.kitchen_safety_exception
    ),
    'reviewed_serious',f.reviewed_serious,
    'reviewed_attention',f.reviewed_attention,
    'posture',case
      when f.reviewed_serious>0 then 'critical'
      when f.reviewed_attention>0 then 'attention'
      when f.reviewed_observations>0 then 'clear_for_represented_review'
      else 'unknown'
    end,
    'measurement_note',
      'Candidate flags are observations for review, not automatic confirmed incidents. Unverified time remains unknown.'
  ) into v_security
  from flags f;

  return jsonb_build_object(
    'enabled',true,
    'schema','restaurant-service-security-day-v1',
    'service_date',v_date,
    'timezone',v_site.timezone,
    'window',jsonb_build_object('start',v_start,'end',v_end),
    'service_team',coalesce(v_service,'{}'::jsonb),
    'security_safety',coalesce(v_security,'{}'::jsonb)
  );
end
$function$;

revoke all on function public.wl_restaurant_service_security_day(uuid,date) from public,anon;
grant execute on function public.wl_restaurant_service_security_day(uuid,date) to authenticated,service_role;
