-- Opt-in automatic service review. No existing goal is enrolled by this migration.
alter table public.management_goal_ticket_sources add column automatic boolean not null default false;
create table public.management_goal_automation (
 goal_id uuid primary key references public.site_management_goals(id) on delete cascade,
 goal_revision bigint not null,
 revision bigint not null check(revision>0),
 enabled boolean not null,
 grace_minutes int not null check(grace_minutes between 15 and 1440),
 authorized_by uuid references auth.users(id) on delete set null,
 authorized_at timestamptz not null default now(),
 last_checked_at timestamptz,
 last_outcome text
);
create table public.management_goal_automation_history (
 goal_id uuid not null references public.site_management_goals(id) on delete cascade,
 revision bigint not null,
 actor uuid references auth.users(id) on delete set null,
 reason text not null,
 definition jsonb not null,
 created_at timestamptz not null default now(),
 primary key(goal_id,revision)
);
alter table public.management_goal_automation enable row level security;
alter table public.management_goal_automation_history enable row level security;
revoke all on public.management_goal_automation,public.management_goal_automation_history from public,anon,authenticated,service_role;

CREATE FUNCTION public.wl_goal_day_internal(t uuid,p_site_id uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE tz text; d date; r jsonb; prev jsonb; f timestamptz; z timestamptz; state text;
BEGIN
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 d:=coalesce(p_date,(now() AT TIME ZONE tz)::date);
 IF p_date IS NULL THEN
  prev:=wl_calendar_day_checked(t,p_site_id,d-1);
  IF prev->>'state'='scheduled' AND EXISTS(SELECT 1 FROM jsonb_array_elements(prev->'windows') x WHERE (x->>'to')::timestamptz>now() AND (x->>'from')::timestamptz<=now()) THEN d:=d-1;END IF;
 END IF;
 r:=wl_calendar_day_checked(t,p_site_id,d);
 SELECT min((x->>'from')::timestamptz),max((x->>'to')::timestamptz) INTO f,z FROM jsonb_array_elements(r->'windows') x;
 state:=r->>'state';
 RETURN r||jsonb_build_object('schema','business-day-v2','site_id',p_site_id,'from',f,'to',z,'complete',state='scheduled' AND z<=now(),'phase',CASE WHEN state<>'scheduled' THEN state WHEN z<=now() THEN 'completed' WHEN f>now() THEN 'upcoming' ELSE 'partial' END);
END $$;
CREATE FUNCTION public.wl_goal_dates_internal(t uuid,p_site_id uuid,p_days int,p_end_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE tz text; d date; r jsonb;
 selected jsonb:='[]'::jsonb; prior jsonb:='[]'::jsonb; n int:=0; i int; today date; calendar_known boolean:=false;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30) THEN RAISE EXCEPTION 'Choose 1, 7 or 30 days' USING errcode='22023'; END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site_id AND tenant_id=t;
 today:=(now() AT TIME ZONE tz)::date;
 d:=least(coalesce(p_end_date,today),today);
 IF NOT EXISTS(SELECT 1 FROM site_calendar_versions WHERE site_id=p_site_id AND tenant_id=t AND effective_from<=d)
 AND NOT EXISTS(SELECT 1 FROM site_business_context WHERE site_id=p_site_id AND tenant_id=t AND open_time IS NOT NULL AND close_time IS NOT NULL AND open_time<>close_time AND cardinality(working_days)>0) THEN
 RETURN jsonb_build_object('schema','business-dates-v2','site_id',p_site_id,'schedule_configured',false,'days',selected,'previous_days',prior);
 END IF;
 FOR i IN 0..730 LOOP
  r:=wl_goal_day_internal(t,p_site_id,d-i);
  IF r->>'state' IN('scheduled','closed') THEN calendar_known:=true;END IF;
  IF r->>'state'='scheduled' AND r->>'complete'='true' THEN
   IF n<p_days THEN selected:=jsonb_build_array(r)||selected;ELSE prior:=jsonb_build_array(r)||prior;END IF;
   n:=n+1;IF n=2*p_days THEN EXIT;END IF;
  END IF;
 END LOOP;
 RETURN jsonb_build_object('schema','business-dates-v2','site_id',p_site_id,'schedule_configured',calendar_known,'days',selected,'previous_days',prior);
END $$;
create function public.wl_goal_measure_internal(t uuid,p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare g public.site_management_goals; d jsonb; dates jsonb;
 rows jsonb:='[]'::jsonb; known_days int; qualifying int; value int; status text;
begin
 for g in select * from public.site_management_goals where site_id=p_site and tenant_id=t order by metric loop
   d:=public.wl_goal_dates_internal(t,p_site,g.period_days,null);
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
create function public.wl_goal_ticket_internal(tid uuid,p_site uuid,p_goal uuid,p_revision bigint,p_period_end date,p_actor uuid,p_automatic boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare g jsonb; t public.operations_tickets; source text;
 ack int; resolution int; title text;
begin
 if p_goal is null or p_revision is null or p_revision<1 or p_period_end is null then
  raise exception 'Valid goal revision and date required' using errcode='22023'; end if;
 -- The same site lock is used by goal settings and register closeouts.
 perform 1 from public.sites where id=p_site and tenant_id=tid for update;
 select x into g from jsonb_array_elements(public.wl_goal_measure_internal(tid,p_site)->'goals') x
 where x->>'id'=p_goal::text;
 if g is null then raise exception 'Goal access denied' using errcode='42501';end if;
 if (g->>'revision')::bigint<>p_revision or (g->>'period_end')::date is distinct from p_period_end then
  raise exception 'Goal changed; refresh first' using errcode='40001';end if;
 -- Return an already-created receipt even if the same exception was subsequently resolved.
 select ot.* into t from public.management_goal_ticket_sources s join public.operations_tickets ot on ot.id=s.ticket_id
 where s.goal_id=p_goal and s.goal_revision=p_revision and s.period_end=p_period_end
   and ot.site_id=p_site and ot.tenant_id=tid;
 if found then return jsonb_build_object('site_id',p_site,'goal_id',p_goal,'ticket_id',t.id::text,'created',false,'state',t.state);end if;
 if g->>'status'<>'below_target' or g->>'actual' is null then
  raise exception 'Current verified exception required' using errcode='55000'; end if;
 -- Do not create daily duplicates while work on the same goal is outstanding.
 select ot.* into t from public.management_goal_ticket_sources s join public.operations_tickets ot on ot.id=s.ticket_id
 where s.goal_id=p_goal and ot.site_id=p_site and ot.tenant_id=tid and ot.state not in ('closed','cancelled')
 order by ot.id desc limit 1;
 if found then return jsonb_build_object('site_id',p_site,'goal_id',p_goal,'ticket_id',t.id::text,'created',false,'state',t.state);end if;
 if not exists(select 1 from public.wl_ticket_supervisors(p_site)) then
  raise exception 'No authorized service supervisor available' using errcode='55000';end if;
 select ack_minutes,resolution_minutes into ack,resolution from public.operations_ticket_sla
 where site_id=p_site and severity='attention';
 ack:=coalesce(ack,15);resolution:=coalesce(resolution,120);
 source:=p_goal::text||':'||p_revision::text||':'||p_period_end::text;
 title:=case g->>'metric' when 'register_closed_days' then 'Visit register closure target missed'
 when 'register_reviewed_days' then 'Reviewed register target missed' end;
 insert into public.operations_tickets(tenant_id,site_id,source_kind,source_key,title,severity,ack_due_at,resolution_due_at)
 values(tid,p_site,'goal_exception',source,title,'attention',now()+make_interval(mins=>ack),now()+make_interval(mins=>resolution))
 returning * into t;
 insert into public.management_goal_ticket_sources(ticket_id,goal_id,goal_revision,period_end,measurement,requested_by,automatic)
 values(t.id,p_goal,p_revision,p_period_end,g,p_actor,p_automatic);
 insert into public.operations_ticket_history(ticket_id,actor,action,reason,after_state)
 values(t.id,p_actor,'create',case when p_automatic then 'Automatic review under manager authorization: ' else 'Customer requested review of verified goal exception: ' end||(g->>'actual')||' of '||(g->>'target')||' target days',to_jsonb(t));
 insert into public.operations_ticket_alerts(ticket_id,recipient,kind,source_revision)
 select t.id,who,'goal_exception_created',t.revision from public.wl_ticket_supervisors(p_site) who on conflict do nothing;
 return jsonb_build_object('site_id',p_site,'goal_id',p_goal,'ticket_id',t.id::text,'created',true,'state',t.state);
end $$;

revoke all on function public.wl_goal_day_internal(uuid,uuid,date),public.wl_goal_dates_internal(uuid,uuid,int,date),public.wl_goal_measure_internal(uuid,uuid),public.wl_goal_ticket_internal(uuid,uuid,uuid,bigint,date,uuid,boolean) from public,anon,authenticated,service_role;

create or replace function public.wl_my_management_goals(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 return public.wl_goal_measure_internal(public.wl_visit_register_scope(p_site),p_site);
end $$;
create or replace function public.wl_my_goal_ticket(p_site uuid,p_goal uuid,p_revision bigint,p_period_end date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 return public.wl_goal_ticket_internal(public.wl_visit_register_scope(p_site),p_site,p_goal,p_revision,p_period_end,auth.uid(),false);
end $$;

create function public.wl_my_goal_automation(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site);
begin
 return jsonb_build_object('site_id',p_site,'policies',coalesce((select jsonb_agg(jsonb_build_object(
 'goal_id',g.id,'revision',coalesce(a.revision,0),'grace_minutes',coalesce(a.grace_minutes,60),
 'enabled',coalesce(a.enabled,false),'current',coalesce(a.enabled and a.goal_revision=g.revision and g.active and exists(
 select 1 from public.memberships m where m.tenant_id=t and m.user_id=a.authorized_by and m.role in ('owner','admin')),false),
 'last_checked_at',a.last_checked_at,'last_outcome',a.last_outcome))
 from public.site_management_goals g left join public.management_goal_automation a on a.goal_id=g.id
 where g.site_id=p_site and g.tenant_id=t),'[]'::jsonb));
end $$;
revoke all on function public.wl_my_goal_automation(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_goal_automation(uuid) to authenticated;

create function public.wl_set_goal_automation(p_site uuid,p_goal uuid,p_goal_revision bigint,p_expected_revision bigint,p_enabled boolean,p_grace int,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); g public.site_management_goals; a public.management_goal_automation;
begin
 if p_enabled is null or p_grace is null or p_grace not between 15 and 1440 or p_expected_revision is null
 or length(btrim(coalesce(p_reason,''))) not between 4 and 500 then raise exception 'Invalid automation policy' using errcode='22023';end if;
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 select * into g from public.site_management_goals where id=p_goal and site_id=p_site and tenant_id=t;
 if not found then raise exception 'Goal access denied' using errcode='42501';end if;
 select * into a from public.management_goal_automation where goal_id=g.id;
 if g.revision is distinct from p_goal_revision or coalesce(a.revision,0)<>p_expected_revision then
 raise exception 'Goal or policy changed; refresh first' using errcode='40001';end if;
 if p_enabled and not g.active then raise exception 'Active goal required' using errcode='55000';end if;
 insert into public.management_goal_automation(goal_id,goal_revision,revision,enabled,grace_minutes,authorized_by)
 values(g.id,g.revision,1,p_enabled,p_grace,auth.uid())
 on conflict(goal_id) do update set goal_revision=excluded.goal_revision,revision=management_goal_automation.revision+1,
 enabled=excluded.enabled,grace_minutes=excluded.grace_minutes,authorized_by=excluded.authorized_by,authorized_at=now(),
 last_checked_at=null,last_outcome=null returning * into a;
 insert into public.management_goal_automation_history(goal_id,revision,actor,reason,definition)
 values(g.id,a.revision,auth.uid(),btrim(p_reason),to_jsonb(a));
 return public.wl_my_goal_automation(p_site);
end $$;
revoke all on function public.wl_set_goal_automation(uuid,uuid,bigint,bigint,boolean,int,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_set_goal_automation(uuid,uuid,bigint,bigint,boolean,int,text) to authenticated;

-- Bounded oldest-first service-only scan; lock site before policy, as writers do.
-- Never impersonate a caller or fabricate a human action: source marks automatic and records the authorizer.
create function public.wl_scan_goal_automation(p_limit int default 25)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r record; a public.management_goal_automation; g public.site_management_goals; measured jsonb; day_end timestamptz;
 receipt jsonb; outcome text; checked int:=0; created int:=0;
begin
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid scan limit' using errcode='22023';end if;
 for r in select x.goal_id,x.last_checked_at,y.site_id from public.management_goal_automation x
 join public.site_management_goals y on y.id=x.goal_id where x.enabled
 and (x.last_checked_at is null or x.last_checked_at<=now()-interval '10 minutes')
 order by x.last_checked_at nulls first,x.goal_id limit p_limit loop
  begin
   perform 1 from public.sites where id=r.site_id for update skip locked;
   if not found then continue;end if;
   select * into a from public.management_goal_automation where goal_id=r.goal_id for update;
   if not found or not a.enabled or a.last_checked_at>now()-interval '10 minutes' then continue;end if;
   select * into g from public.site_management_goals where id=a.goal_id and site_id=r.site_id;
   outcome:='not_due';
   if not found or not g.active or g.revision<>a.goal_revision then outcome:='reauthorization_required';
   else
    perform 1 from public.tenants t join public.memberships m on m.tenant_id=t.id
    where t.id=g.tenant_id and t.account_status='active' and m.user_id=a.authorized_by and m.role in ('owner','admin')
    for share of t,m;
    if not found then outcome:='authorization_unavailable';
    else
     select x into measured from jsonb_array_elements(public.wl_goal_measure_internal(g.tenant_id,g.site_id)->'goals') x where x->>'id'=g.id::text;
     if measured->>'status'='below_target' and measured->>'period_end' is not null then
      select max((x->>'to')::timestamptz) into day_end from jsonb_array_elements(public.wl_calendar_day_checked(g.tenant_id,g.site_id,(measured->>'period_end')::date)->'windows') x;
      if day_end is not null and day_end>=a.authorized_at and now()>=day_end+make_interval(mins=>a.grace_minutes) then
       if not exists(select 1 from public.wl_ticket_supervisors(g.site_id)) then outcome:='routing_unavailable';
       else
        receipt:=public.wl_goal_ticket_internal(g.tenant_id,g.site_id,g.id,g.revision,(measured->>'period_end')::date,a.authorized_by,true);
        outcome:=case when receipt->>'created'='true' then 'ticket_created' else 'existing_ticket' end;
        if outcome='ticket_created' then created:=created+1;end if;
       end if;
      end if;
     elsif measured->>'status'='met' then outcome:='target_met';
     elsif measured->>'status'='calendar_unconfirmed' then outcome:='calendar_unconfirmed';
     end if;
    end if;
   end if;
   update public.management_goal_automation set last_checked_at=now(),last_outcome=outcome where goal_id=r.goal_id;
   checked:=checked+1;
  exception when others then
   -- An isolated failure must not stop other sites; no raw exception text in the customer view.
   update public.management_goal_automation set last_checked_at=now(),last_outcome='check_failed' where goal_id=r.goal_id and revision=a.revision;
   checked:=checked+1;
  end;
 end loop;
 return jsonb_build_object('checked',checked,'created',created);
end $$;
revoke all on function public.wl_scan_goal_automation(int) from public,anon,authenticated,service_role;
grant execute on function public.wl_scan_goal_automation(int) to service_role;

do $$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
  perform cron.schedule('watchlog-goal-automation','*/15 * * * *','select public.wl_scan_goal_automation(25);');
 end if;
end $$;
