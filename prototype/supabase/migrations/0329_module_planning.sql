-- Drafts cannot change subscriptions, monitoring, rules or camera permissions.
create table public.module_plans(
 tenant_id uuid not null,site_id uuid not null references public.sites(id),
 module text not null check(module in ('dispatch','vehicles')),
 revision integer not null check(revision>0), selections jsonb not null,
 saved_at timestamptz not null default now(),actor uuid not null,
 primary key(tenant_id,site_id,module)
);
create table public.module_catalog(
 module text primary key check(module in ('dispatch','vehicles')),
 available boolean not null default false,
 test_base numeric(12,2) check(test_base>=0),test_per_camera numeric(12,2) check(test_per_camera>=0),
 currency text check(currency~'^[A-Z]{3}$')
);
create table public.module_licenses(
 tenant_id uuid not null,site_id uuid not null references public.sites(id),
 module text not null references public.module_catalog(module),camera_id uuid not null references public.cameras(id),
 starts_at timestamptz not null,ends_at timestamptz, suspended boolean not null default true,
 approved_revision integer check(approved_revision>0),
 primary key(tenant_id,site_id,module,camera_id),check(ends_at>starts_at)
);
alter table public.module_plans enable row level security;
alter table public.module_catalog enable row level security;
alter table public.module_licenses enable row level security;
revoke all on public.module_plans,public.module_catalog,public.module_licenses from public,anon,authenticated,service_role;

create function public.wl_module_plan(p_site uuid,p_module text,p_expected integer default null,p_choices jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); d public.module_plans; cat public.module_catalog; n int; licensed int; ready int; valid int; paid boolean;
begin
 if p_module is null or p_module not in ('dispatch','vehicles') or t is null then raise exception 'module unavailable' using errcode='42501'; end if;
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 if not found then raise exception 'site unavailable' using errcode='42501'; end if;
 select * into d from public.module_plans where tenant_id=t and site_id=p_site and module=p_module;
 if p_choices is not null then
  if p_expected is distinct from coalesce(d.revision,0) then raise exception 'reload choices' using errcode='40001'; end if;
  if jsonb_typeof(p_choices)<>'array' or jsonb_array_length(p_choices)>300 then raise exception 'invalid choices'; end if;
  if jsonb_array_length(p_choices)<>(select count(distinct c.id) from jsonb_array_elements(p_choices) x
    join public.cameras c on c.id::text=x->>'camera' and c.tenant_id=t and c.site_id=p_site
    join public.recorders r on r.id=c.recorder_id and r.site_id=p_site and r.tenant_id=t and r.is_configured
    where c.is_canonical and c.image_review_excluded=false and jsonb_typeof(x)='object'
    and (x-'camera'-'area')='{}'::jsonb and
    case when p_module='dispatch' then x->>'area' in ('loading','staging','unloading') else x->>'area' in ('entry','exit','parking') end)
   then raise exception 'check camera and area' using errcode='42501'; end if;
  insert into public.module_plans values(t,p_site,p_module,p_expected+1,p_choices,now(),auth.uid())
   on conflict(tenant_id,site_id,module) do update set revision=excluded.revision,selections=excluded.selections,saved_at=excluded.saved_at,actor=excluded.actor returning * into d;
 end if;
 select * into cat from public.module_catalog where module=p_module;
 select subscription_status='active' into paid from public.tenants where id=t;
 select count(*),count(l.camera_id) filter(where not l.suspended),count(l.camera_id) filter(where not l.suspended and l.approved_revision=d.revision and c.is_configured and s.operations_runtime_enabled and c.analytics_enabled),
 count(c.id) into n,licensed,ready,valid from jsonb_array_elements(d.selections)x
 left join public.cameras c on c.id::text=x->>'camera' and c.tenant_id=t and c.site_id=p_site and c.is_canonical and c.image_review_excluded=false
  and exists(select 1 from public.recorders r where r.id=c.recorder_id and r.tenant_id=t and r.site_id=p_site and r.is_configured)
 left join public.sites s on s.id=p_site and s.tenant_id=t
 left join public.module_licenses l on l.tenant_id=t and l.site_id=p_site and l.camera_id=c.id and l.module=p_module and l.starts_at<=now() and (l.ends_at is null or l.ends_at>now());
 return jsonb_build_object('site',p_site,'module',p_module,'revision',coalesce(d.revision,0),'choices',coalesce(d.selections,'[]'::jsonb),
 'base',cat.test_base,'rate',cat.test_per_camera,'currency',cat.currency,'subscribed',coalesce(paid,false),
 'state',case when n<>valid then 'unavailable' when cat.available is not true then 'coming'
 when n=0 and exists(select 1 from public.module_licenses where tenant_id=t and site_id=p_site and module=p_module and not suspended and starts_at<=now() and (ends_at is null or ends_at>now())) then 'purchased'
 when n=0 then 'available' when licensed<n or paid is not true then 'unavailable'
 when ready<n then 'configuring' else 'approved' end);
end $$;
revoke all on function public.wl_module_plan(uuid,text,integer,jsonb) from public,anon,service_role;
grant execute on function public.wl_module_plan(uuid,text,integer,jsonb) to authenticated;

-- Only a separately validated rule may support an observation. A plan is never a license.
alter table public.module_licenses add column rule_id uuid references public.monitoring_rules(id);
create unique index module_rule_assignment on public.module_licenses(rule_id) where rule_id is not null;
create function public.wl_module_activity(p_site uuid,p_module text,p_date date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site);tz text;data jsonb;
begin
 if t is null or p_module is null or p_module not in ('dispatch','vehicles') then raise insufficient_privilege; end if;
 select timezone into tz from public.sites where tenant_id=t and id=p_site;
 if tz is null or p_date is null or p_date>(now() at time zone tz)::date then raise exception 'Invalid day';end if;
 with eligible as (
 select c.id,c.recorder_id,x->>'area' as area,l.rule_id,l.starts_at,l.ends_at,d.saved_at,r.updated_at,r.analytic_key
 from public.module_plans d
 join public.module_catalog cat on cat.module=d.module and cat.available
 join public.tenants a on a.id=d.tenant_id and a.subscription_status='active'
 cross join lateral jsonb_array_elements(d.selections)x
 join public.cameras c on c.id::text=x->>'camera' and c.tenant_id=t and c.site_id=p_site and c.is_canonical and c.image_review_excluded=false
 join public.recorders rec on rec.id=c.recorder_id and rec.site_id=p_site and rec.tenant_id=t
 join public.module_licenses l on l.camera_id=c.id and l.site_id=p_site and l.tenant_id=t and l.module=p_module and not l.suspended
 and l.approved_revision=d.revision and l.starts_at<=now() and (l.ends_at is null or l.ends_at>now())
 join public.monitoring_rules r on r.id=l.rule_id and r.tenant_id=t and r.site_id=p_site and r.camera_id=c.id and r.enabled
 and r.analytic_key in ('vehicle_flow','vehicle_activity','zone_activity')
 where d.tenant_id=t and d.site_id=p_site and d.module=p_module
 ), observations as (
 select distinct on(e.camera_id,e.occurred_at,e.event_type) e.camera_id,e.occurred_at,e.event_type,v.area,
 (select min(i.id) from public.operations_incidents i where i.site_id=p_site and i.tenant_id=t and i.camera_id=e.camera_id
 and i.rule_id=v.rule_id and not i.sensitive and i.evidence_json->>'analytic_event_id'=e.id::text) incident
 from eligible v join public.analytic_events e on e.tenant_id=t and e.site_id=p_site and e.camera_id=v.id and e.recorder_id=v.recorder_id and e.monitoring_rule_id=v.rule_id and e.analytic_key=v.analytic_key
 where e.occurred_at>=p_date::timestamp at time zone tz and e.occurred_at<(p_date+1)::timestamp at time zone tz
 and e.occurred_at between greatest(v.starts_at,v.saved_at,v.updated_at) and now()
 and e.object_class in ('car','motorcycle') and e.event_type in ('line_crossing','zone_entry','zone_exit','vehicle_activity')
 and public.wl_camera_feature_allowed(p_site,e.camera_id,e.analytic_key,e.occurred_at)
 and public.wl_camera_feature_allowed(p_site,e.camera_id,e.analytic_key,now())
 order by e.camera_id,e.occurred_at,e.event_type,e.id
 ), periods as (
 select camera_id,area,date_trunc('hour',occurred_at,tz) as hour,min(occurred_at) as first_seen,max(occurred_at) as last_seen,
 (array_agg(incident::text order by occurred_at) filter(where incident is not null))[1] as incident from observations group by 1,2,3
 )
 select jsonb_build_object('site',p_site,'module',p_module,'date',p_date,'timezone',tz,
 'configured',exists(select 1 from eligible),'periods',coalesce((select jsonb_agg(to_jsonb(z) order by z.hour,z.camera_id) from periods z),'[]'::jsonb)) into data;
 return data;
end $$;
revoke all on function public.wl_module_activity(uuid,text,date) from public,anon,service_role;
grant execute on function public.wl_module_activity(uuid,text,date) to authenticated;
