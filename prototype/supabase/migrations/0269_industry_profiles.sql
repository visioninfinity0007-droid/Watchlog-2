-- WL-31/34/35: explicit industry types and configured camera purposes.
-- No site is reclassified, no analytic is enabled and no historical data is rewritten.

alter table public.site_business_context drop constraint if exists site_business_context_site_type_check;

alter table public.site_business_context add constraint site_business_context_site_type_check check (site_type in ('office','retail','factory','restaurant','warehouse','clinic','school','other','dark_store','security_company','site_association'));

CREATE OR REPLACE FUNCTION public.wl_upsert_site_context(p_site_id uuid, p_site_type text DEFAULT NULL::text, p_open_time time without time zone DEFAULT NULL::time without time zone, p_close_time time without time zone DEFAULT NULL::time without time zone, p_overnight boolean DEFAULT NULL::boolean, p_working_days integer[] DEFAULT NULL::integer[], p_entrance_camera_ids uuid[] DEFAULT NULL::uuid[], p_reception_camera_ids uuid[] DEFAULT NULL::uuid[], p_management_camera_ids uuid[] DEFAULT NULL::uuid[], p_critical_camera_ids uuid[] DEFAULT NULL::uuid[], p_restricted_purposes text[] DEFAULT NULL::text[], p_reporting_prefs jsonb DEFAULT NULL::jsonb, p_notification_prefs jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare v_tenant uuid := wl_assert_my_site(p_site_id); v_bad int;
begin
  if p_site_type is not null and p_site_type not in ('office','retail','factory','restaurant','warehouse','clinic','school','other','dark_store','security_company','site_association') then
    raise exception 'invalid site_type' using errcode = '22023';
  end if;
  -- Every supplied camera id must belong to this site (no cross-site references).
  select count(*) into v_bad from (
    select unnest(coalesce(p_entrance_camera_ids,'{}') || coalesce(p_reception_camera_ids,'{}')
        || coalesce(p_management_camera_ids,'{}') || coalesce(p_critical_camera_ids,'{}')) as cid
  ) z where cid is not null and not exists (select 1 from cameras c where c.id = z.cid and c.site_id = p_site_id);
  if v_bad > 0 then raise exception 'camera id does not belong to this site' using errcode = '22023'; end if;

  insert into site_business_context as b (site_id, tenant_id, site_type, open_time, close_time, overnight,
      working_days, entrance_camera_ids, reception_camera_ids, management_camera_ids, critical_camera_ids,
      restricted_purposes, reporting_prefs, notification_prefs, updated_at)
  values (p_site_id, v_tenant, p_site_type, p_open_time, p_close_time, coalesce(p_overnight,false),
      coalesce(p_working_days,'{1,2,3,4,5}'), coalesce(p_entrance_camera_ids,'{}'),
      coalesce(p_reception_camera_ids,'{}'), coalesce(p_management_camera_ids,'{}'),
      coalesce(p_critical_camera_ids,'{}'),
      coalesce(p_restricted_purposes,'{armory,restricted,vault,strongroom,safe}'),
      coalesce(p_reporting_prefs,'{"daily":true,"weekly":false,"monthly":true}'::jsonb),
      coalesce(p_notification_prefs,'{"critical":true,"warning":true,"quiet_hours":null}'::jsonb), now())
  on conflict (site_id) do update set
      site_type = coalesce(p_site_type, b.site_type),
      open_time = coalesce(p_open_time, b.open_time),
      close_time = coalesce(p_close_time, b.close_time),
      overnight = coalesce(p_overnight, b.overnight),
      working_days = coalesce(p_working_days, b.working_days),
      entrance_camera_ids = coalesce(p_entrance_camera_ids, b.entrance_camera_ids),
      reception_camera_ids = coalesce(p_reception_camera_ids, b.reception_camera_ids),
      management_camera_ids = coalesce(p_management_camera_ids, b.management_camera_ids),
      critical_camera_ids = coalesce(p_critical_camera_ids, b.critical_camera_ids),
      restricted_purposes = coalesce(p_restricted_purposes, b.restricted_purposes),
      reporting_prefs = coalesce(p_reporting_prefs, b.reporting_prefs),
      notification_prefs = coalesce(p_notification_prefs, b.notification_prefs),
      updated_at = now();

  -- Capturing context ticks its onboarding step.
  insert into site_onboarding (site_id, tenant_id, steps, updated_at)
  values (p_site_id, v_tenant, jsonb_build_object('context_captured', true), now())
  on conflict (site_id) do update set steps = site_onboarding.steps || jsonb_build_object('context_captured', true),
                                      updated_at = now();
  return jsonb_build_object('ok', true, 'site_id', p_site_id);
end $$;

CREATE OR REPLACE FUNCTION public.wl_platform_set_site_profile(p_tenant_id uuid,p_site_id uuid,p_site_type text,p_open_time time,p_close_time time,p_overnight boolean,p_working_days integer[],p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_role text:=wl_platform_require(array['platform_owner','platform_admin']); v_before jsonb; v_after jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sites WHERE id=p_site_id AND tenant_id=p_tenant_id) THEN RAISE EXCEPTION 'Site not in selected customer' USING errcode='42501'; END IF;
 IF coalesce(p_site_type,'') NOT IN ('office','retail','factory','restaurant','warehouse','clinic','school','other','dark_store','security_company','site_association') OR p_open_time IS NULL OR p_close_time IS NULL OR p_overnight IS NULL OR p_open_time=p_close_time OR (p_overnight AND p_close_time>p_open_time) OR (NOT p_overnight AND p_close_time<p_open_time) OR coalesce(cardinality(p_working_days),0) NOT BETWEEN 1 AND 7 OR EXISTS(SELECT 1 FROM unnest(p_working_days) d WHERE d IS NULL OR d NOT BETWEEN 1 AND 7) OR cardinality(p_working_days)<>(SELECT count(DISTINCT d) FROM unnest(p_working_days) d) OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 400 THEN RAISE EXCEPTION 'Valid profile, schedule, working days and reason required' USING errcode='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text,2));
 v_before:=wl_platform_site_profile(p_tenant_id,p_site_id);
 INSERT INTO site_business_context(site_id,tenant_id,site_type,open_time,close_time,overnight,working_days) VALUES(p_site_id,p_tenant_id,p_site_type,p_open_time,p_close_time,p_overnight,p_working_days)
 ON CONFLICT(site_id) DO UPDATE SET site_type=excluded.site_type,open_time=excluded.open_time,close_time=excluded.close_time,overnight=excluded.overnight,working_days=excluded.working_days,updated_at=now()
 WHERE site_business_context.tenant_id=p_tenant_id;
 INSERT INTO site_onboarding(site_id,tenant_id,steps,updated_at) VALUES(p_site_id,p_tenant_id,jsonb_build_object('context_captured',true),now())
 ON CONFLICT(site_id) DO UPDATE SET steps=site_onboarding.steps||jsonb_build_object('context_captured',true),updated_at=now() WHERE site_onboarding.tenant_id=p_tenant_id;
 v_after:=wl_platform_site_profile(p_tenant_id,p_site_id);
 PERFORM wl_platform_write_audit(p_tenant_id,'site_business_profile_updated',btrim(p_reason),v_before,v_after);
 RETURN v_after;
END $$;

create or replace function public.wl_save_business_discovery(p_site_id uuid,p_expected_revision bigint,p_profile jsonb,p_approve boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_tenant uuid:=wl_assert_my_site(p_site_id);
 v_revision bigint; v_answers jsonb; v_skips jsonb; v_industry text; v_open time; v_close time; v_days int[];
 v_approved jsonb; v_confirmed boolean;
 v_fields constant text[]:=array['services','priorities','layout','people','visitors','safety','reporting','integrations','success'];
begin
 if not exists(select 1 from memberships m where m.tenant_id=v_tenant and m.user_id=auth.uid() and m.role in ('owner','admin')) then
  raise exception 'Business profile changes require an account manager' using errcode='42501';
 end if;
 if p_expected_revision is null or p_expected_revision<0 or p_approve is null or p_profile is null or jsonb_typeof(p_profile)<>'object'
 or octet_length(p_profile::text)>24000 then raise exception 'Invalid business profile' using errcode='22023'; end if;
 if exists(select 1 from jsonb_object_keys(p_profile) k where k not in ('industry','open_time','close_time','working_days','schedule_confirmed','answers','skipped')) then
  raise exception 'Unexpected business profile field' using errcode='22023';
 end if;
 v_industry:=nullif(p_profile->>'industry','');
 if v_industry is not null and v_industry not in ('office','school','restaurant','retail','factory','warehouse','clinic','other','dark_store','security_company','site_association') then raise exception 'Invalid business type' using errcode='22023'; end if;
 v_answers:=coalesce(p_profile->'answers','{}'::jsonb);v_skips:=coalesce(p_profile->'skipped','[]'::jsonb);
 if jsonb_typeof(v_answers)<>'object' or jsonb_typeof(v_skips)<>'array' or jsonb_array_length(v_skips)>9 then raise exception 'Invalid discovery answers' using errcode='22023'; end if;
 if exists(select 1 from jsonb_each(v_answers) e where not(e.key=any(v_fields)) or jsonb_typeof(e.value)<>'string' or length(e.value#>>'{}')>1800 or length(btrim(e.value#>>'{}'))=0) then raise exception 'Invalid answer' using errcode='22023';end if;
 if exists(select 1 from jsonb_array_elements(v_skips) e where jsonb_typeof(e)<>'string' or not((e#>>'{}')=any(v_fields)) or v_answers ? (e#>>'{}')) then raise exception 'Invalid skipped question' using errcode='22023';end if;
 if p_profile ? 'schedule_confirmed' and jsonb_typeof(p_profile->'schedule_confirmed')<>'boolean' then raise exception 'Invalid schedule confirmation' using errcode='22023';end if;
 v_confirmed:=coalesce((p_profile->>'schedule_confirmed')::boolean,false);
 if p_profile ? 'working_days' then
  if jsonb_typeof(p_profile->'working_days')<>'array' or jsonb_array_length(p_profile->'working_days')>7 then raise exception 'Invalid working days' using errcode='22023';end if;
  if exists(select 1 from jsonb_array_elements(p_profile->'working_days') d where jsonb_typeof(d)<>'number' or d::text !~ '^[1-7]$') then raise exception 'Invalid working day' using errcode='22023';end if;
  select coalesce(array_agg(distinct (d::text)::int order by (d::text)::int),'{}'::int[]) into v_days from jsonb_array_elements(p_profile->'working_days') d;
 end if;
 if nullif(p_profile->>'open_time','') is not null then
  if p_profile->>'open_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Invalid opening time' using errcode='22023';end if;
  v_open:=(p_profile->>'open_time')::time;
 end if;
 if nullif(p_profile->>'close_time','') is not null then
  if p_profile->>'close_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Invalid closing time' using errcode='22023';end if;
  v_close:=(p_profile->>'close_time')::time;
 end if;
 if p_approve and (v_industry is null or not v_confirmed or v_open is null or v_close is null or v_open=v_close or coalesce(cardinality(v_days),0)=0 or not(v_answers ? 'priorities')) then
  raise exception 'Confirm business type, schedule and management priorities first' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_site_id::text,3));
 insert into site_onboarding(site_id,tenant_id,steps) values(p_site_id,v_tenant,'{}'::jsonb) on conflict(site_id) do nothing;
 select discovery_revision into v_revision from site_onboarding where site_id=p_site_id and tenant_id=v_tenant for update;
 if v_revision is null or v_revision<>p_expected_revision then raise exception 'Business profile changed elsewhere. Refresh before editing.' using errcode='40001';end if;
 v_revision:=v_revision+1;
 if p_approve then
  perform wl_upsert_site_context(p_site_id=>p_site_id,p_site_type=>v_industry,p_open_time=>v_open,p_close_time=>v_close,p_overnight=>v_close<v_open,p_working_days=>v_days);
  v_approved:=jsonb_build_object('source','customer_confirmed','answers',v_answers,'skipped',v_skips,'approved_at',now(),'revision',v_revision);
  update site_business_context set discovery_profile=v_approved where site_id=p_site_id and tenant_id=v_tenant;
  insert into site_discovery_versions(site_id,tenant_id,revision,approved_profile,approved_by)
   values(p_site_id,v_tenant,v_revision,p_profile||jsonb_build_object('source','customer_confirmed'),auth.uid());
 end if;
 update site_onboarding set discovery_draft=case when p_approve then '{}'::jsonb else p_profile end,
 discovery_revision=v_revision,updated_at=now() where site_id=p_site_id and tenant_id=v_tenant;
 return wl_my_business_discovery(p_site_id);
end $$;

CREATE OR REPLACE FUNCTION public.wl_site_period(p_site_id uuid, p_days integer DEFAULT 7, p_working_only boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_tenant uuid := public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_type text;
  v_days integer[];
  v_cursor date;
  v_end_date date;
  v_start_date date;
  v_prev_start date;
  v_prev_end date;
  v_current jsonb := '[]'::jsonb;
  v_previous jsonb := '[]'::jsonb;
  v_f jsonb;
  v_count integer := 0;
  v_prev_count integer := 0;
  v_working boolean;
  v_sum jsonb;
  v_prev_sum jsonb;
begin
  if p_days < 2 or p_days > 31 then
    raise exception 'p_days must be between 2 and 31' using errcode = '22023';
  end if;

  select * into v_site from public.sites where id = p_site_id and tenant_id = v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode = '42501'; end if;
  select * into v_ctx from public.site_business_context where site_id = p_site_id and tenant_id = v_tenant;
  v_type := coalesce(v_ctx.site_type, v_site.site_type, 'other');
  if v_type not in ('office','warehouse','factory','retail','school','dark_store','security_company','site_association') then
    return jsonb_build_object('enabled', false, 'site_type', v_type,
      'reason', case when v_type = 'restaurant' then 'restaurant_period' else 'site_type_not_profiled' end);
  end if;

  v_days := coalesce(v_ctx.working_days, array[1,2,3,4,5]);
  if p_working_only then
    v_cursor := public.wl_my_last_completed_business_date(p_site_id, now());
  else
    v_cursor := (now() at time zone coalesce(v_site.timezone,'UTC'))::date - 1;
  end if;
  v_end_date := v_cursor;

  while v_count < p_days and v_cursor > v_end_date - 90 loop
    v_working := extract(isodow from v_cursor)::integer = any(v_days);
    if (not p_working_only) or v_working then
      v_f := public.wl_site_day_facts(public.wl_my_daily_intelligence(p_site_id, v_cursor))
             || jsonb_build_object('date', v_cursor, 'working_day', v_working);
      v_current := jsonb_build_array(v_f) || v_current;
      v_count := v_count + 1;
      v_start_date := v_cursor;
    end if;
    v_cursor := v_cursor - 1;
  end loop;

  v_prev_end := v_cursor;
  while v_prev_count < p_days and v_cursor > v_prev_end - 90 loop
    v_working := extract(isodow from v_cursor)::integer = any(v_days);
    if (not p_working_only) or v_working then
      v_f := public.wl_site_day_facts(public.wl_my_daily_intelligence(p_site_id, v_cursor))
             || jsonb_build_object('date', v_cursor, 'working_day', v_working);
      v_previous := jsonb_build_array(v_f) || v_previous;
      v_prev_count := v_prev_count + 1;
      v_prev_start := v_cursor;
    end if;
    v_cursor := v_cursor - 1;
  end loop;

  v_sum := public.wl_site_period_summary(v_current);
  v_prev_sum := public.wl_site_period_summary(v_previous);

  return jsonb_build_object(
    'enabled', true,
    'schema', 'site-period-v1',
    'site_type', v_type,
    'window_type', case when p_working_only then 'completed_working_days' else 'completed_calendar_days' end,
    'period', jsonb_build_object('start_date', v_start_date, 'end_date', v_end_date,
                                 'previous_start_date', v_prev_start, 'previous_end_date', v_prev_end),
    'summary', v_sum,
    'previous_period', v_prev_sum,
    -- Deterministic differences only; whether a comparison is reliable (enough observed days on both
    -- sides) is decided by the reader from observed_days, never implied here.
    'comparison', jsonb_build_object(
      'coverage_delta_points', case when (v_sum->>'avg_coverage_ratio') is null or (v_prev_sum->>'avg_coverage_ratio') is null then null
        else round(100*((v_sum->>'avg_coverage_ratio')::numeric-(v_prev_sum->>'avg_coverage_ratio')::numeric),1) end,
      'incidents_delta', (v_sum->>'incidents_total')::integer-(v_prev_sum->>'incidents_total')::integer,
      'critical_delta', (v_sum->>'critical_total')::integer-(v_prev_sum->>'critical_total')::integer,
      'after_hours_delta', (v_sum->>'after_hours_total')::integer-(v_prev_sum->>'after_hours_total')::integer,
      'activity_episodes_delta', (v_sum->>'activity_episodes')::integer-(v_prev_sum->>'activity_episodes')::integer,
      'activity_detections_delta', (v_sum->>'activity_detections')::integer-(v_prev_sum->>'activity_detections')::integer,
      'vehicle_episodes_delta', (v_sum->>'vehicle_episodes')::integer-(v_prev_sum->>'vehicle_episodes')::integer
    ),
    'daily', v_current,
    'measurement_notes', jsonb_build_array(
      'Activity episodes and detections are camera observations, not unique people or vehicles.',
      'Days without monitoring coverage are missing evidence, not zero activity.',
      'Area facts are grouped by each camera''s configured purpose; unassigned cameras are reported as unassigned.',
      'Facts are observations only; they carry no business cause, production, throughput, sales or attendance meaning.'
    )
  );
end $$;

create or replace function public.wl_analytics_valid_purpose(p text)
returns boolean language sql immutable set search_path to 'public', 'pg_temp' as $$
  select p in (
    'entrance_exit','main_gate','reception','checkout_till','loading_bay',
    'warehouse_floor','perimeter','restricted_area','parking','office_floor',
    'school_gate','corridor','custom',
    -- Existing production purpose vocabulary retained for safe editing.
    'entrance','general','management','queue','restricted',
    -- 0235: school campus areas and the office portal purposes Setup already saves.
    'classroom','library','sports_area','cafeteria','common_area','workspace','meeting_area',
    'gate','yard','receiving','loading_dock','dispatch','storage','restricted_storage','production_zone','assembly','packing','raw_materials','finished_goods','maintenance','sales_floor','product_zone','promotional_zone','checkout','queue_area','stock_room','dining','outdoor_seating','cashier','kitchen','service_area','loading','order_handover','guard_post','security_gate','equipment_area','waste_collection','access_road'
  )
$$;
