-- Management goals measured against operator-recorded closeouts, never camera-inferred productivity.
create table public.site_management_goals (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 metric text not null check(metric in ('register_closed_days','register_reviewed_days')),
 period_days int not null check(period_days in (1,7,30)),
 target int not null check(target between 1 and period_days),
 responsibility text not null check(responsibility in ('owner','admin')),
 starts_on date not null,
 active boolean not null default true,
 revision bigint not null default 1,
 updated_at timestamptz not null default now(),
 updated_by uuid references auth.users(id) on delete set null,
 unique(site_id,metric)
);
create table public.site_management_goal_history (
 goal_id uuid not null references public.site_management_goals(id) on delete cascade,
 revision bigint not null,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 recorded_at timestamptz not null default now(),
 recorded_by uuid references auth.users(id) on delete set null,
 change_reason text not null check(length(btrim(change_reason)) between 4 and 500),
 definition jsonb not null,
 primary key(goal_id,revision)
);
alter table public.site_management_goals enable row level security;
alter table public.site_management_goal_history enable row level security;
revoke all on public.site_management_goals,public.site_management_goal_history from public,anon,authenticated,service_role;

-- A missing closeout is a missing operational record, not evidence of no activity.
create function public.wl_my_management_goals(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); g public.site_management_goals; d jsonb; dates jsonb;
 rows jsonb:='[]'::jsonb; known_days int; qualifying int; value int; status text;
begin
 for g in select * from public.site_management_goals where site_id=p_site and tenant_id=t order by metric loop
   d:=public.wl_my_business_dates_v2(p_site,g.period_days,null);
   select coalesce(jsonb_agg(x order by x->>'date'),'[]'::jsonb) into dates
    from jsonb_array_elements(d->'days') x
    where (x->>'date')::date>=g.starts_on and x->>'state'='scheduled' and x->>'complete'='true';
   known_days:=jsonb_array_length(dates);
   select count(*) into qualifying from jsonb_array_elements(dates) x
    join public.people_visit_day_closures c on c.site_id=p_site and c.tenant_id=t and c.business_date=(x->>'date')::date
    where g.metric='register_closed_days' or c.completeness='reviewed';
   value:=case when known_days=g.period_days then qualifying else null end;
   status:=case when not g.active then 'paused' when d->>'schedule_configured'<>'true' then 'calendar_unconfirmed'
     when value is null then 'collecting' when value>=g.target then 'met' else 'below_target' end;
   rows:=rows||jsonb_build_array(jsonb_build_object('id',g.id,'metric',g.metric,'period_days',g.period_days,
     'target',g.target,'responsibility',g.responsibility,'starts_on',g.starts_on,'active',g.active,
     'revision',g.revision,'status',status,'actual',case when g.active then value else null end,
     'observed_days',known_days,'period_start',dates->0->>'date','period_end',dates->(known_days-1)->>'date',
     'source','operator_visit_register'));
 end loop;
 return jsonb_build_object('schema','management-goals-v1','site_id',p_site,'goals',rows);
end $$;
revoke all on function public.wl_my_management_goals(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_management_goals(uuid) to authenticated;

-- Revision fencing and audit history. New or materially changed goals start prospectively.
create function public.wl_save_management_goal(p_site uuid,p_metric text,p_expected_revision bigint,p_period int,
 p_target int,p_responsibility text,p_active boolean,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); g public.site_management_goals; d date; old_revision bigint;
begin
 if p_metric is null or p_metric not in ('register_closed_days','register_reviewed_days')
 or p_expected_revision is null or p_expected_revision<0 or p_period is null or p_period not in (1,7,30)
 or p_target is null or p_target not between 1 and p_period
 or p_responsibility is null or p_responsibility not in ('owner','admin') or p_active is null
 or length(btrim(coalesce(p_reason,''))) not between 4 and 500 then
   raise exception 'invalid goal definition' using errcode='22023'; end if;
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 select * into g from public.site_management_goals where site_id=p_site and tenant_id=t and metric=p_metric;
 old_revision:=coalesce(g.revision,0);
 if p_expected_revision<>old_revision then raise exception 'goal changed; refresh first' using errcode='40001'; end if;
 d:=((now() at time zone (select coalesce(nullif(timezone,''),'UTC') from public.sites where id=p_site))::date)+1;
 if old_revision=0 then
   insert into public.site_management_goals(tenant_id,site_id,metric,period_days,target,responsibility,starts_on,active,updated_by)
    values(t,p_site,p_metric,p_period,p_target,p_responsibility,d,p_active,auth.uid()) returning * into g;
 else
   update public.site_management_goals set period_days=p_period,target=p_target,responsibility=p_responsibility,
    starts_on=case when period_days<>p_period or target<>p_target or (not active and p_active) then d else starts_on end,
    active=p_active,revision=revision+1,updated_at=now(),updated_by=auth.uid()
    where id=g.id returning * into g;
 end if;
 insert into public.site_management_goal_history(goal_id,revision,tenant_id,site_id,recorded_by,change_reason,definition)
 values(g.id,g.revision,t,p_site,auth.uid(),btrim(p_reason),to_jsonb(g));
 return public.wl_my_management_goals(p_site);
end $$;
revoke all on function public.wl_save_management_goal(uuid,text,bigint,int,int,text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_save_management_goal(uuid,text,bigint,int,int,text,boolean,text) to authenticated;
