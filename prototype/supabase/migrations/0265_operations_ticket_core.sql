-- WL-24 foundation: human-managed work order attached to a validated incident.
-- This does not alter the existing machine or customer incident lifecycle.
create table public.operations_tickets (
  id bigint generated always as identity primary key,
  incident_id bigint unique references public.operations_incidents(id) on delete set null,
  source_incident_id bigint not null unique,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  state text not null default 'created' check (state in
    ('created','assigned','acknowledged','in_progress','resolution_submitted','verified','closed','escalated','deferred','reopened','cancelled')),
  severity text not null check (severity in ('info','attention','critical')),
  assignee uuid references auth.users(id) on delete set null,
  submitted_by uuid references auth.users(id) on delete set null,
  verified_by uuid references auth.users(id) on delete set null,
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
  actor uuid not null, -- historical opaque actor ID; account deletion must not block retention
  action text not null,
  reason text not null,
  before_state jsonb,
  after_state jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.operations_tickets enable row level security;
alter table public.operations_ticket_history enable row level security;
revoke all on public.operations_tickets,public.operations_ticket_history from public,anon,authenticated,service_role;

-- Explicit site coverage, separate from customer membership and global platform access.
create table public.operations_ticket_staff (
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check(role in ('operator','supervisor')),
  primary key(site_id,user_id)
);
alter table public.operations_ticket_staff enable row level security;
revoke all on public.operations_ticket_staff from public,anon,authenticated,service_role;

create function public.wl_ticket_role(p_site uuid,p_user uuid)
returns text language sql stable security definer set search_path=public,pg_temp as $$
  select case when exists(select 1 from public.platform_admins where user_id=p_user and role in ('platform_owner','platform_admin'))
    then 'platform' else (select role from public.operations_ticket_staff where site_id=p_site and user_id=p_user) end
$$;
revoke all on function public.wl_ticket_role(uuid,uuid) from public,anon,authenticated,service_role;

create function public.wl_platform_ticket_staff_set(p_site uuid,p_user uuid,p_role text,p_reason text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare tenant uuid; old_role text;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin']);
  if length(btrim(coalesce(p_reason,''))) not between 4 and 2000
     or (p_role is not null and p_role not in ('operator','supervisor')) then
    raise exception 'Valid role and reason required' using errcode='22023';
  end if;
  select tenant_id into tenant from public.sites where id=p_site for update;
  if not found or not exists(select 1 from auth.users where id=p_user) then
    raise exception 'Valid site and user required' using errcode='22023';
  end if;
  select role into old_role from public.operations_ticket_staff where site_id=p_site and user_id=p_user;
  if p_role is null then
    delete from public.operations_ticket_staff where site_id=p_site and user_id=p_user;
  else
    insert into public.operations_ticket_staff(site_id,user_id,role) values(p_site,p_user,p_role)
    on conflict(site_id,user_id) do update set role=excluded.role;
  end if;
  perform public.wl_platform_write_audit(tenant,'ticket_staff_change',p_reason,
    jsonb_build_object('site_id',p_site,'user_id',p_user,'role',old_role),
    jsonb_build_object('site_id',p_site,'user_id',p_user,'role',p_role));
end $$;

create function public.wl_platform_ticket_create(p_incident bigint,p_reason text,p_ack_minutes integer,p_resolution_minutes integer)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.operations_incidents; t public.operations_tickets;
begin
  if auth.uid() is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,''))) not between 4 and 2000
     or p_ack_minutes is null or p_resolution_minutes is null
     or p_ack_minutes not between 1 and 1440
     or p_resolution_minutes not between p_ack_minutes and 43200 then
    raise exception 'Valid reason and SLA required' using errcode='22023';
  end if;
  select * into i from public.operations_incidents where id=p_incident for update;
  if not found or coalesce(public.wl_ticket_role(i.site_id,auth.uid()),'') not in ('platform','supervisor') then
    raise exception 'Ticket access denied' using errcode='42501';
  end if;
  if i.status not in ('open','acknowledged')
     or not exists(select 1 from public.sites s where s.id=i.site_id and s.tenant_id=i.tenant_id) then
    raise exception 'Validated open incident required' using errcode='22023';
  end if;
  select * into t from public.operations_tickets where source_incident_id=i.id;
  if found then return to_jsonb(t); end if;
  insert into public.operations_tickets(incident_id,source_incident_id,tenant_id,site_id,severity,ack_due_at,resolution_due_at)
  values(i.id,i.id,i.tenant_id,i.site_id,i.severity,now()+make_interval(mins=>p_ack_minutes),now()+make_interval(mins=>p_resolution_minutes))
  returning * into t;
  insert into public.operations_ticket_history(ticket_id,actor,action,reason,after_state)
  values(t.id,auth.uid(),'create',btrim(p_reason),to_jsonb(t));
  return to_jsonb(t);
end $$;

create function public.wl_platform_ticket_transition(p_ticket bigint,p_revision integer,p_action text,p_reason text,p_assignee uuid default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t public.operations_tickets; old_t jsonb; u uuid:=auth.uid(); next_state text; role text; supervisor boolean;
begin
  if u is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then
    raise exception 'Audit reason required' using errcode='22023';
  end if;
  select * into t from public.operations_tickets where id=p_ticket for update;
  if not found then raise exception 'Ticket access denied' using errcode='42501'; end if;
  role:=public.wl_ticket_role(t.site_id,u);
  if role is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
  supervisor:=role in ('platform','supervisor');
  if p_revision is distinct from t.revision then raise exception 'Stale ticket revision' using errcode='40001'; end if;
  old_t:=to_jsonb(t);
  if p_action='assign' and supervisor and t.state in ('created','assigned','acknowledged','in_progress','escalated','deferred','reopened') then
    if public.wl_ticket_role(t.site_id,p_assignee) is null then
      raise exception 'Eligible platform operator required' using errcode='22023';
    end if;
    if t.state='assigned' and t.assignee=p_assignee then raise exception 'Already assigned' using errcode='22023'; end if;
    t.assignee:=p_assignee; t.acknowledged_at:=null; next_state:='assigned';
  elsif p_action='acknowledge' and t.state='assigned' and t.assignee=u then
    next_state:='acknowledged'; t.acknowledged_at:=now();
  elsif p_action='start' and t.state='acknowledged' and t.assignee=u then
    next_state:='in_progress';
  elsif p_action='submit' and t.state='in_progress' and t.assignee=u then
    next_state:='resolution_submitted'; t.submitted_by:=u; t.verified_by:=null;
  elsif p_action='verify' and supervisor and t.state='resolution_submitted' and t.submitted_by is not null and t.submitted_by<>u then
    next_state:='verified'; t.verified_by:=u;
  elsif p_action='reject' and supervisor and t.state='resolution_submitted' and t.submitted_by is not null and t.submitted_by<>u then
    next_state:='in_progress'; t.submitted_by:=null; t.verified_by:=null;
  elsif p_action='close' and supervisor and t.state='verified' and t.verified_by=u and t.submitted_by<>u then
    next_state:='closed';
  elsif p_action='reopen' and supervisor and t.state='closed' then
    next_state:='reopened'; t.assignee:=null; t.acknowledged_at:=null; t.submitted_by:=null; t.verified_by:=null;
  elsif p_action in ('escalate','defer') and supervisor and t.state in ('created','assigned','acknowledged','in_progress','reopened','escalated','deferred') then
    next_state:=case when p_action='escalate' then 'escalated' else 'deferred' end;
    if t.state=next_state then raise exception 'Already in requested state' using errcode='22023'; end if;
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
  if public.wl_ticket_role(p_site,auth.uid()) is null or p_site is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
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

create function public.wl_ticket_workspace(p_site uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare u uuid:=auth.uid(); r text;
begin
  if u is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
  if p_site is null then
    return jsonb_build_object('sites',coalesce((select jsonb_agg(jsonb_build_object(
      'site_id',s.id,'site',s.name,'tenant',t.name,'role',public.wl_ticket_role(s.id,u)) order by t.name,s.name)
      from public.sites s join public.tenants t on t.id=s.tenant_id
      where public.wl_ticket_role(s.id,u) is not null),'[]'::jsonb));
  end if;
  r:=public.wl_ticket_role(p_site,u);
  if r is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
  return jsonb_build_object('role',r,
    'tickets',public.wl_platform_tickets(p_site,200),
    'candidates',case when r in ('platform','supervisor') then coalesce((
      select jsonb_agg(to_jsonb(i) order by i.occurred_at desc,i.id desc) from (
        select id,incident_type,severity,occurred_at from public.operations_incidents i
        where i.site_id=p_site and i.status in ('open','acknowledged')
        and not exists(select 1 from public.operations_tickets t where t.source_incident_id=i.id)
        order by occurred_at desc,id desc limit 100) i),'[]'::jsonb) else '[]'::jsonb end,
    'assignees',case when r in ('platform','supervisor') then coalesce((
      select jsonb_agg(jsonb_build_object('user_id',a.id,'email',a.email) order by a.email)
      from auth.users a where public.wl_ticket_role(p_site,a.id) is not null),'[]'::jsonb) else '[]'::jsonb end,
    'staff',case when r='platform' then coalesce((select jsonb_agg(jsonb_build_object('user_id',a.user_id,'role',a.role,'email',au.email))
      from public.operations_ticket_staff a join auth.users au on au.id=a.user_id where a.site_id=p_site),'[]'::jsonb) else '[]'::jsonb end);
end $$;

create function public.wl_ticket_history(p_ticket bigint)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare sid uuid;
begin
  select site_id into sid from public.operations_tickets where id=p_ticket;
  if sid is null or public.wl_ticket_role(sid,auth.uid()) is null then
    raise exception 'Ticket access denied' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'action',h.action,'reason',h.reason,
    'actor',h.actor,'created_at',h.created_at,'state',h.after_state->>'state') order by h.id)
    from public.operations_ticket_history h where h.ticket_id=p_ticket),'[]'::jsonb);
end $$;

-- Customer projection intentionally omits staff IDs, reasons and internal audit history.
create function public.wl_my_ticket_status(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_tenant uuid:=public.wl_my_tenant();
begin
  if v_tenant is null or not exists(select 1 from public.sites where id=p_site and tenant_id=v_tenant) then
    raise exception 'Ticket access denied' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'incident_id',t.incident_id,
    'severity',t.severity,'state',case when t.state in ('closed','cancelled') then t.state
    when t.state in ('resolution_submitted','verified') then 'under_review' else 'open' end,
    'created_at',t.created_at,'updated_at',t.updated_at) order by t.updated_at desc)
    from (select * from public.operations_tickets where site_id=p_site and tenant_id=v_tenant
      order by updated_at desc limit 100) t),'[]'::jsonb);
end $$;
revoke all on function public.wl_platform_ticket_staff_set(uuid,uuid,text,text),public.wl_ticket_workspace(uuid),
 public.wl_ticket_history(bigint),public.wl_my_ticket_status(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_ticket_staff_set(uuid,uuid,text,text),public.wl_ticket_workspace(uuid),
 public.wl_ticket_history(bigint),public.wl_my_ticket_status(uuid) to authenticated;
