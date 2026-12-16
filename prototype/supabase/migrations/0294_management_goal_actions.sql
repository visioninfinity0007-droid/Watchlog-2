-- Explicit manager-requested action on a current, verified goal exception.
-- A goal exception is not a security incident and must never be classified as critical.
alter table public.operations_tickets drop constraint operations_tickets_source_kind_check;
alter table public.operations_tickets add constraint operations_tickets_source_kind_check
 check(source_kind in ('incident','service_fault','customer_request','operational_exception','goal_exception'));
alter table public.operations_ticket_alerts drop constraint operations_ticket_alerts_kind_check;
alter table public.operations_ticket_alerts add constraint operations_ticket_alerts_kind_check
 check(kind in ('assigned','urgent_created','resolution_submitted','ack_overdue','resolution_overdue','manual_escalation','goal_exception_created'));

create table public.management_goal_ticket_sources (
 ticket_id bigint primary key references public.operations_tickets(id) on delete cascade,
 goal_id uuid not null references public.site_management_goals(id) on delete cascade,
 goal_revision bigint not null,
 period_end date not null,
 measurement jsonb not null,
 requested_by uuid references auth.users(id) on delete set null,
 requested_at timestamptz not null default now(),
 unique(goal_id,goal_revision,period_end)
);
alter table public.management_goal_ticket_sources enable row level security;
revoke all on public.management_goal_ticket_sources from public,anon,authenticated,service_role;

create function public.wl_my_goal_ticket(p_site uuid,p_goal uuid,p_revision bigint,p_period_end date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.wl_visit_register_scope(p_site); g jsonb; t public.operations_tickets; source text;
 ack int; resolution int; title text;
begin
 if p_goal is null or p_revision is null or p_revision<1 or p_period_end is null then
  raise exception 'Valid goal revision and date required' using errcode='22023'; end if;
 -- The same site lock is used by goal settings and register closeouts.
 perform 1 from public.sites where id=p_site and tenant_id=tid for update;
 select x into g from jsonb_array_elements(public.wl_my_management_goals(p_site)->'goals') x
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
 insert into public.management_goal_ticket_sources(ticket_id,goal_id,goal_revision,period_end,measurement,requested_by)
 values(t.id,p_goal,p_revision,p_period_end,g,auth.uid());
 insert into public.operations_ticket_history(ticket_id,actor,action,reason,after_state)
 values(t.id,auth.uid(),'create','Customer requested review of verified goal exception: '||(g->>'actual')||' of '||(g->>'target')||' target days',to_jsonb(t));
 insert into public.operations_ticket_alerts(ticket_id,recipient,kind,source_revision)
 select t.id,who,'goal_exception_created',t.revision from public.wl_ticket_supervisors(p_site) who on conflict do nothing;
 return jsonb_build_object('site_id',p_site,'goal_id',p_goal,'ticket_id',t.id::text,'created',true,'state',t.state);
end $$;
revoke all on function public.wl_my_goal_ticket(uuid,uuid,bigint,date) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_goal_ticket(uuid,uuid,bigint,date) to authenticated;

-- Minimal customer projection; no staff identifiers, internal notes, or other tenants.
create function public.wl_my_goal_ticket_status(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.wl_visit_register_scope(p_site);
begin
 return jsonb_build_object('site_id',p_site,'tickets',coalesce((select jsonb_agg(q order by q->>'goal_id')
 from (select distinct on (s.goal_id) jsonb_build_object('goal_id',s.goal_id,'ticket_id',t.id::text,
   'period_end',s.period_end,'revision',s.goal_revision,'state',case when t.state in ('closed','cancelled') then t.state
   when t.state in ('resolution_submitted','verified') then 'under_review' else 'open' end) q
 from public.management_goal_ticket_sources s join public.operations_tickets t on t.id=s.ticket_id
 where t.tenant_id=tid and t.site_id=p_site order by s.goal_id,t.id desc) x),'[]'::jsonb));
end $$;
revoke all on function public.wl_my_goal_ticket_status(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_goal_ticket_status(uuid) to authenticated;
