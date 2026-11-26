-- 0242: approved customer business discovery extends the existing site context.
-- Drafts are stored separately from verified/approved configuration; no monitoring rules are enabled.
alter table public.site_business_context add column if not exists discovery_profile jsonb not null default '{}'::jsonb;
alter table public.site_onboarding add column if not exists discovery_draft jsonb not null default '{}'::jsonb;
alter table public.site_onboarding add column if not exists discovery_revision bigint not null default 0;
create table if not exists public.site_discovery_versions(
 site_id uuid not null references public.sites(id) on delete cascade,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 revision bigint not null,
 approved_profile jsonb not null,
 approved_by uuid not null,
 approved_at timestamptz not null default now(),
 primary key(site_id,revision)
);
alter table public.site_discovery_versions enable row level security;
revoke all on public.site_discovery_versions from public,anon,authenticated;

create or replace function public.wl_my_business_discovery(p_site_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_tenant uuid:=wl_assert_my_site(p_site_id); v_result jsonb; v_can boolean;
begin
 select exists(select 1 from memberships m where m.tenant_id=v_tenant and m.user_id=auth.uid() and m.role in ('owner','admin')) into v_can;
 select jsonb_build_object('site_id',s.id,'site_name',s.name,'timezone',s.timezone,'company',t.name,'can_edit',v_can,
 'context',wl_my_site_context(s.id),'approved',coalesce(b.discovery_profile,'{}'::jsonb),
 'draft',case when v_can then coalesce(o.discovery_draft,'{}'::jsonb) else '{}'::jsonb end,'revision',coalesce(o.discovery_revision,0))
 into v_result
 from sites s join tenants t on t.id=s.tenant_id
 left join site_business_context b on b.site_id=s.id and b.tenant_id=s.tenant_id
 left join site_onboarding o on o.site_id=s.id and o.tenant_id=s.tenant_id
 where s.id=p_site_id and s.tenant_id=v_tenant;
 return v_result;
end $$;
revoke all on function public.wl_my_business_discovery(uuid) from public,anon,authenticated;
grant execute on function public.wl_my_business_discovery(uuid) to authenticated;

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
 if v_industry is not null and v_industry not in ('office','school','restaurant','retail','factory','warehouse','clinic','other') then raise exception 'Invalid business type' using errcode='22023'; end if;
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
revoke all on function public.wl_save_business_discovery(uuid,bigint,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.wl_save_business_discovery(uuid,bigint,jsonb,boolean) to authenticated;

create or replace function public.wl_my_site_context(p_site_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := wl_assert_my_site(p_site_id); v_ctx site_business_context;
begin
  select * into v_ctx from site_business_context where site_id = p_site_id;
  return jsonb_build_object(
    'site_id', p_site_id,
    'business_discovery', coalesce(v_ctx.discovery_profile,'{}'::jsonb),
    'captured', v_ctx.site_id is not null,
    'site_type', v_ctx.site_type,
    'open_time', v_ctx.open_time, 'close_time', v_ctx.close_time, 'overnight', coalesce(v_ctx.overnight,false),
    'working_days', to_jsonb(coalesce(v_ctx.working_days, '{1,2,3,4,5}'::int[])),
    'entrance_camera_ids', to_jsonb(coalesce(v_ctx.entrance_camera_ids, '{}'::uuid[])),
    'reception_camera_ids', to_jsonb(coalesce(v_ctx.reception_camera_ids, '{}'::uuid[])),
    'management_camera_ids', to_jsonb(coalesce(v_ctx.management_camera_ids, '{}'::uuid[])),
    'critical_camera_ids', to_jsonb(coalesce(v_ctx.critical_camera_ids, '{}'::uuid[])),
    'restricted_purposes', to_jsonb(coalesce(v_ctx.restricted_purposes, '{armory,restricted,vault,strongroom,safe}'::text[])),
    'reporting_prefs', coalesce(v_ctx.reporting_prefs, '{"daily":true,"weekly":false,"monthly":true}'::jsonb),
    'notification_prefs', coalesce(v_ctx.notification_prefs, '{"critical":true,"warning":true,"quiet_hours":null}'::jsonb));
end $$;
revoke all on function public.wl_my_site_context(uuid) from public, anon;
grant execute on function public.wl_my_site_context(uuid) to authenticated, service_role;
