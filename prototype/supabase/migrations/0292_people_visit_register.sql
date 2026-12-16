-- Non-biometric reception register: recorded visits are not unique people or attendance.
-- No name, contact information, identity document, photograph or camera inference is stored.
create table public.people_visit_register (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 business_date date not null,
 request_id uuid not null,
 category text not null check(category in ('visitor','temporary_worker','contractor','recruitment','other')),
 arrived_at timestamptz not null default now(),
 departed_at timestamptz,
 recorded_by uuid references auth.users(id) on delete set null,
 departed_by uuid references auth.users(id) on delete set null,
 unique(site_id,request_id),
 check(departed_at is null or departed_at>=arrived_at)
);
create index people_visit_register_day_idx on public.people_visit_register(site_id,business_date,arrived_at);
create table public.people_visit_day_closures (
 site_id uuid not null references public.sites(id) on delete cascade,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 business_date date not null,
 closed_at timestamptz not null default now(),
 closed_by uuid references auth.users(id) on delete set null,
 completeness text not null check(completeness in ('reviewed','incomplete')),
 primary key(site_id,business_date)
);
alter table public.people_visit_register enable row level security;
alter table public.people_visit_day_closures enable row level security;
revoke all on public.people_visit_register,public.people_visit_day_closures from public,anon,authenticated,service_role;

create function public.wl_visit_register_scope(p_site uuid)
returns uuid language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_people_manager();
begin
 if public.wl_assert_my_site(p_site) is distinct from t then raise exception 'site unavailable' using errcode='42501'; end if;
 return t;
end $$;
revoke all on function public.wl_visit_register_scope(uuid) from public,anon,authenticated,service_role;

create function public.wl_my_visit_day(p_site uuid,p_date date default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); day_info jsonb; active_day jsonb; d date; tz text;
 closure public.people_visit_day_closures; rows jsonb; n integer; pending integer;
begin
 active_day:=public.wl_my_business_day_v2(p_site,null);
 day_info:=public.wl_my_business_day_v2(p_site,p_date);
 d:=(day_info->>'date')::date; tz:=day_info->>'timezone';
 if d is null or d>(now() at time zone tz)::date then raise exception 'invalid visit date' using errcode='22023'; end if;
 select * into closure from public.people_visit_day_closures where tenant_id=t and site_id=p_site and business_date=d;
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'category',category,'arrived_at',arrived_at,'departed_at',departed_at) order by arrived_at,id),'[]'::jsonb),
 count(*),count(*) filter(where departed_at is null)
 into rows,n,pending from public.people_visit_register where tenant_id=t and site_id=p_site and business_date=d;
 return jsonb_build_object('schema','visit-day-v1','site_id',p_site,'date',d,'timezone',tz,
   'calendar_state',day_info->>'state','calendar_phase',day_info->>'phase','calendar_source',day_info->>'source',
   'from',day_info->'from','to',day_info->'to','active_date',active_day->>'date',
   'can_register',closure.site_id is null and d=(active_day->>'date')::date and day_info->>'state'<>'invalid',
   'can_close',closure.site_id is null and (coalesce((day_info->>'complete')::boolean,false) or
     (day_info->>'state' in ('unknown','closed') and d<(now() at time zone tz)::date)),
   'status',case when closure.site_id is not null then 'closed' when day_info->>'phase'='completed' then 'awaiting_close'
     when d=(active_day->>'date')::date then 'provisional' else 'not_closed' end,
   'completeness',closure.completeness,'closed_at',closure.closed_at,'records',rows,
   'recorded_visits',n,'open_visits',pending,'attendance_status','not_integrated');
end $$;
revoke all on function public.wl_my_visit_day(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_visit_day(uuid,date) to authenticated;

create function public.wl_register_visit(p_site uuid,p_request uuid,p_category text,p_expected_date date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); d date; day_info jsonb; v public.people_visit_register;
begin
 if p_request is null or p_expected_date is null or p_category is null or p_category not in ('visitor','temporary_worker','contractor','recruitment','other') then
   raise exception 'invalid visit category or reference' using errcode='22023'; end if;
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 select * into v from public.people_visit_register where site_id=p_site and tenant_id=t and request_id=p_request;
 if found then
   if v.category<>p_category or v.business_date<>p_expected_date then raise exception 'visit request already used' using errcode='23505'; end if;
   return jsonb_build_object('id',v.id,'date',v.business_date,'duplicate',true);
 end if;
 day_info:=public.wl_my_visit_day(p_site,null); d:=(day_info->>'date')::date;
 if d is distinct from p_expected_date then raise exception 'business date changed; refresh register' using errcode='40001'; end if;
 if not coalesce((day_info->>'can_register')::boolean,false) then raise exception 'visit register is closed or unavailable' using errcode='55000'; end if;
 insert into public.people_visit_register(tenant_id,site_id,business_date,request_id,category,recorded_by)
 values(t,p_site,d,p_request,p_category,auth.uid()) returning * into v;
 return jsonb_build_object('id',v.id,'date',d,'duplicate',false);
end $$;
revoke all on function public.wl_register_visit(uuid,uuid,text,date) from public,anon,authenticated,service_role;
grant execute on function public.wl_register_visit(uuid,uuid,text,date) to authenticated;

create function public.wl_depart_visit(p_site uuid,p_visit uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); v public.people_visit_register;
begin
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 select * into v from public.people_visit_register where id=p_visit and site_id=p_site and tenant_id=t;
 if not found then raise exception 'visit unavailable' using errcode='42501'; end if;
 if v.departed_at is not null then return jsonb_build_object('id',v.id,'departed_at',v.departed_at,'changed',false); end if;
 if exists(select 1 from public.people_visit_day_closures where site_id=p_site and business_date=v.business_date) then
   raise exception 'day register is closed' using errcode='55000'; end if;
 update public.people_visit_register set departed_at=now(),departed_by=auth.uid() where id=v.id returning * into v;
 return jsonb_build_object('id',v.id,'departed_at',v.departed_at,'changed',true);
end $$;
revoke all on function public.wl_depart_visit(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_depart_visit(uuid,uuid) to authenticated;

-- Closure is an operator statement about register records only, not proof of full attendance/coverage.
create function public.wl_close_visit_day(p_site uuid,p_date date,p_completeness text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); state jsonb;
begin
 if p_date is null or p_completeness is null or p_completeness not in ('reviewed','incomplete') then
   raise exception 'choose date and record completeness' using errcode='22023'; end if;
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 state:=public.wl_my_visit_day(p_site,p_date);
 if state->>'status'='closed' then
   if state->>'completeness'<>p_completeness then raise exception 'day register already closed' using errcode='55000'; end if;
   return state;
 end if;
 if not coalesce((state->>'can_close')::boolean,false) then raise exception 'business day is not ready to close' using errcode='55000'; end if;
 if p_completeness='reviewed' and (state->>'open_visits')::int>0 then raise exception 'open visits must be resolved or marked incomplete' using errcode='55000'; end if;
 insert into public.people_visit_day_closures(site_id,tenant_id,business_date,closed_by,completeness)
 values(p_site,t,p_date,auth.uid(),p_completeness);
 return public.wl_my_visit_day(p_site,p_date);
end $$;
revoke all on function public.wl_close_visit_day(uuid,date,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_close_visit_day(uuid,date,text) to authenticated;
