-- Factory manager targets. Append-only revisions. No direct application access.
create table public.factory_home_targets (
 tenant_id uuid not null,
 site_id uuid not null references public.sites(id),
 metric text not null check(metric in ('attendance','review_coverage','reviewed_days','shift_compliance','active_departments','dispatches','vehicle_entries','unresolved','security_response_minutes','monitoring')),
 revision integer not null check(revision>0),
 target integer not null check(target between 0 and 100000 and case
 when metric in ('attendance','review_coverage','shift_compliance','monitoring') then target between 1 and 100
 when metric='reviewed_days' then target between 1 and 7
 when metric='unresolved' then true else target>0 end),
 actor uuid not null,
 saved_at timestamptz not null default now(),
 primary key(tenant_id,site_id,metric,revision)
);
alter table public.factory_home_targets enable row level security;
revoke all on public.factory_home_targets from public,anon,authenticated,service_role;

create function public.wl_factory_home_targets(p_site uuid,p_metric text default null,p_target integer default null,p_expected integer default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); v integer;
begin
 if auth.uid() is null or not exists(select from public.memberships where user_id=auth.uid() and tenant_id=t and role in ('owner','admin')) or not exists(select from public.sites where id=p_site and tenant_id=t and site_type='manufacturing')
 then raise exception 'factory unavailable' using errcode='42501';end if;
 if p_metric is not null or p_target is not null or p_expected is not null then
  if p_metric is null or p_target is null or p_expected is null then raise exception 'incomplete target' using errcode='22023';end if;
  perform pg_advisory_xact_lock(hashtextextended(p_site::text||p_metric,0));
  select coalesce(max(revision),0) into v from public.factory_home_targets where tenant_id=t and site_id=p_site and metric=p_metric;
  if v<>p_expected then raise exception 'refresh targets' using errcode='40001';end if;
  insert into public.factory_home_targets(tenant_id,site_id,metric,revision,target,actor) values(t,p_site,p_metric,v+1,p_target,auth.uid());
 end if;
 return jsonb_build_object('site_id',p_site,'targets',coalesce((select jsonb_agg(to_jsonb(r) order by metric) from
  (select distinct on(metric) metric,target,revision,saved_at from public.factory_home_targets where tenant_id=t and site_id=p_site order by metric,revision desc) r),'[]'::jsonb));
end $$;
revoke all on function public.wl_factory_home_targets(uuid,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.wl_factory_home_targets(uuid,text,integer,integer) to authenticated;
notify pgrst,'reload schema';
