-- WL-24 foundation: human-managed work order attached to a validated incident.
-- This does not alter the existing machine or customer incident lifecycle.
create table public.operations_tickets (
  id bigint generated always as identity primary key,
  incident_id bigint not null unique references public.operations_incidents(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  state text not null default 'created' check (state in
    ('created','assigned','acknowledged','in_progress','resolution_submitted','verified','closed','escalated','deferred','reopened','cancelled')),
  severity text not null check (severity in ('info','attention','critical')),
  assignee uuid references auth.users(id) on delete restrict,
  submitted_by uuid references auth.users(id) on delete restrict,
  verified_by uuid references auth.users(id) on delete restrict,
  ack_due_at timestamptz not null,
  resolution_due_at timestamptz not null,
  acknowledged_at timestamptz,
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (resolution_due_at >= ack_due_at)
);
create index operations_tickets_scope_idx on public.operations_tickets(tenant_id,site_id,state);
create table public.operations_ticket_history (
  id bigint generated always as identity primary key,
  ticket_id bigint not null references public.operations_tickets(id) on delete cascade,
  actor uuid not null references auth.users(id) on delete restrict,
  action text not null,
  reason text not null,
  before_state jsonb,
  after_state jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.operations_tickets enable row level security;
alter table public.operations_ticket_history enable row level security;
revoke all on public.operations_tickets,public.operations_ticket_history from public,anon,authenticated,service_role;

create function public.wl_platform_ticket_create(p_incident bigint,p_reason text,p_ack_minutes integer,p_resolution_minutes integer)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.operations_incidents; t public.operations_tickets;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin']);
  if length(btrim(coalesce(p_reason,''))) not between 4 and 2000
     or p_ack_minutes is null or p_resolution_minutes is null
     or p_ack_minutes not between 1 and 1440
     or p_resolution_minutes not between p_ack_minutes and 43200 then
    raise exception 'Valid reason and SLA required' using errcode='22023';
  end if;
  select * into i from public.operations_incidents where id=p_incident for update;
  if not found or i.status not in ('open','acknowledged')
     or not exists(select 1 from public.sites s where s.id=i.site_id and s.tenant_id=i.tenant_id) then
    raise exception 'Validated open incident required' using errcode='22023';
  end if;
  select * into t from public.operations_tickets where incident_id=i.id;
  if found then return to_jsonb(t); end if;
  insert into public.operations_tickets(incident_id,tenant_id,site_id,severity,ack_due_at,resolution_due_at)
  values(i.id,i.tenant_id,i.site_id,i.severity,now()+make_interval(mins=>p_ack_minutes),now()+make_interval(mins=>p_resolution_minutes))
  returning * into t;
  insert into public.operations_ticket_history(ticket_id,actor,action,reason,after_state)
  values(t.id,auth.uid(),'create',btrim(p_reason),to_jsonb(t));
  return to_jsonb(t);
end $$;

create function public.wl_platform_ticket_transition(p_ticket bigint,p_revision integer,p_action text,p_reason text,p_assignee uuid default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t public.operations_tickets; old_t jsonb; u uuid:=auth.uid(); next_state text;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin']);
  if length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then
    raise exception 'Audit reason required' using errcode='22023';
  end if;
  select * into t from public.operations_tickets where id=p_ticket for update;
  if not found then raise exception 'Ticket not found' using errcode='22023'; end if;
  if p_revision is distinct from t.revision then raise exception 'Stale ticket revision' using errcode='40001'; end if;
  old_t:=to_jsonb(t);
  if p_action='assign' and t.state in ('created','assigned','acknowledged','in_progress','escalated','deferred','reopened') then
    if not exists(select 1 from public.platform_admins a where a.user_id=p_assignee and a.role in ('platform_owner','platform_admin')) then
      raise exception 'Eligible platform operator required' using errcode='22023';
    end if;
    t.assignee:=p_assignee; t.acknowledged_at:=null; next_state:='assigned';
  elsif p_action='acknowledge' and t.state='assigned' and t.assignee=u then
    next_state:='acknowledged'; t.acknowledged_at:=now();
  elsif p_action='start' and t.state='acknowledged' and t.assignee=u then
    next_state:='in_progress';
  elsif p_action='submit' and t.state='in_progress' and t.assignee=u then
    next_state:='resolution_submitted'; t.submitted_by:=u; t.verified_by:=null;
  elsif p_action='verify' and t.state='resolution_submitted' and t.submitted_by is not null and t.submitted_by<>u then
    next_state:='verified'; t.verified_by:=u;
  elsif p_action='reject' and t.state='resolution_submitted' and t.submitted_by is not null and t.submitted_by<>u then
    next_state:='in_progress'; t.submitted_by:=null; t.verified_by:=null;
  elsif p_action='close' and t.state='verified' and t.verified_by=u and t.submitted_by<>u then
    next_state:='closed';
  elsif p_action='reopen' and t.state='closed' then
    next_state:='reopened'; t.assignee:=null; t.acknowledged_at:=null; t.submitted_by:=null; t.verified_by:=null;
  elsif p_action in ('escalate','defer') and t.state in ('created','assigned','acknowledged','in_progress','reopened','escalated','deferred') then
    next_state:=case when p_action='escalate' then 'escalated' else 'deferred' end;
  elsif p_action='cancel' and t.state in ('created','assigned','acknowledged','in_progress','reopened','escalated','deferred')
      and public.wl_platform_role()='platform_owner' then
    next_state:='cancelled';
  else raise exception 'Invalid transition or actor' using errcode='22023';
  end if;
  update public.operations_tickets set state=next_state,assignee=t.assignee,acknowledged_at=t.acknowledged_at,
    submitted_by=t.submitted_by,verified_by=t.verified_by,revision=t.revision+1,updated_at=now()
    where id=t.id returning * into t;
  insert into public.operations_ticket_history(ticket_id,actor,action,reason,before_state,after_state)
  values(t.id,u,p_action,btrim(p_reason),old_t,to_jsonb(t));
  return to_jsonb(t);
end $$;

create function public.wl_platform_tickets(p_site uuid,p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin']);
  if p_site is null then raise exception 'Site required' using errcode='22023'; end if;
  return coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at desc,t.id desc)
    from (select * from public.operations_tickets where site_id=p_site
    order by updated_at desc,id desc limit least(greatest(coalesce(p_limit,100),1),200)) t),'[]'::jsonb);
end $$;
revoke all on function public.wl_platform_ticket_create(bigint,text,integer,integer),
 public.wl_platform_ticket_transition(bigint,integer,text,text,uuid),public.wl_platform_tickets(uuid,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_ticket_create(bigint,text,integer,integer),
 public.wl_platform_ticket_transition(bigint,integer,text,text,uuid),public.wl_platform_tickets(uuid,integer)
 to authenticated;
