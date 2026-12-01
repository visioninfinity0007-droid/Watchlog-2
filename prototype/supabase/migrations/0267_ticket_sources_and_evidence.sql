-- WL-24: non-incident work, site SLA policy, scoped evidence and approved customer notes.
alter table public.operations_tickets alter column source_incident_id drop not null;
alter table public.operations_tickets add column source_kind text not null default 'incident'
  check(source_kind in ('incident','service_fault','customer_request','operational_exception'));
alter table public.operations_tickets add column source_key text;
alter table public.operations_tickets add column title text;
alter table public.operations_tickets add column customer_resolution text;
alter table public.operations_tickets add constraint ticket_source_consistency check(
 (source_kind='incident' and source_incident_id is not null and source_key is null)
 or (source_kind<>'incident' and source_incident_id is null and incident_id is null and source_key is not null and title is not null));
create unique index ticket_nonincident_source_idx on public.operations_tickets(site_id,source_kind,source_key) where source_kind<>'incident';

create table public.operations_ticket_sla (
 site_id uuid not null references public.sites(id) on delete cascade,
 severity text not null check(severity in ('info','attention','critical')),
 ack_minutes integer not null check(ack_minutes between 1 and 1440),
 resolution_minutes integer not null check(resolution_minutes between ack_minutes and 43200),
 primary key(site_id,severity)
);
alter table public.operations_ticket_sla enable row level security;
revoke all on public.operations_ticket_sla from public,anon,authenticated,service_role;
create function public.wl_ticket_sla_get(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 if p_site is null or public.wl_ticket_role(p_site,auth.uid()) is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
 return (select jsonb_agg(jsonb_build_object('severity',d.severity,'ack_minutes',coalesce(s.ack_minutes,d.a),
 'resolution_minutes',coalesce(s.resolution_minutes,d.r),'configured',s.site_id is not null) order by d.a)
 from (values ('critical',5,30),('attention',15,120),('info',60,1440)) d(severity,a,r)
 left join public.operations_ticket_sla s on s.site_id=p_site and s.severity=d.severity);
end $$;
create function public.wl_ticket_sla_set(p_site uuid,p_severity text,p_ack integer,p_resolution integer,p_reason text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid; before_json jsonb;
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin']);
 select tenant_id into tid from public.sites where id=p_site for update;
 if not found or p_severity is null or p_severity not in ('info','attention','critical') or p_ack is null or p_resolution is null
  or p_ack not between 1 and 1440 or p_resolution not between p_ack and 43200
  or length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then raise exception 'Valid site, SLA and reason required' using errcode='22023'; end if;
 select to_jsonb(s) into before_json from public.operations_ticket_sla s where site_id=p_site and severity=p_severity;
 insert into public.operations_ticket_sla values(p_site,p_severity,p_ack,p_resolution)
 on conflict(site_id,severity) do update set ack_minutes=excluded.ack_minutes,resolution_minutes=excluded.resolution_minutes;
 perform public.wl_platform_write_audit(tid,'ticket_sla_set',p_reason,before_json,jsonb_build_object('site_id',p_site,'severity',p_severity,'ack_minutes',p_ack,'resolution_minutes',p_resolution));
end $$;
create function public.wl_ticket_create_manual(p_site uuid,p_kind text,p_key text,p_title text,p_severity text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid; t public.operations_tickets; sla jsonb;
begin
 if p_site is null or coalesce(public.wl_ticket_role(p_site,auth.uid()),'') not in ('platform','supervisor') then raise exception 'Ticket access denied' using errcode='42501'; end if;
 if p_kind is null or p_kind not in ('service_fault','customer_request','operational_exception')
 or p_severity is null or p_severity not in ('info','attention','critical')
 or length(btrim(coalesce(p_key,''))) not between 1 and 120 or length(btrim(coalesce(p_title,''))) not between 4 and 160
 or length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then raise exception 'Valid source, severity, title and reason required' using errcode='22023'; end if;
 select tenant_id into tid from public.sites where id=p_site for update;
 if not found then raise exception 'Ticket access denied' using errcode='42501'; end if;
 select * into t from public.operations_tickets where site_id=p_site and source_kind=p_kind and source_key=btrim(p_key);
 if found then
  if t.title<>btrim(p_title) or t.severity<>p_severity then raise exception 'Source reference already used for different work' using errcode='22023'; end if;
  return to_jsonb(t);
 end if;
 select v into sla from jsonb_array_elements(public.wl_ticket_sla_get(p_site)) v where v->>'severity'=p_severity;
 insert into public.operations_tickets(tenant_id,site_id,source_kind,source_key,title,severity,ack_due_at,resolution_due_at)
 values(tid,p_site,p_kind,btrim(p_key),btrim(p_title),p_severity,now()+make_interval(mins=>(sla->>'ack_minutes')::integer),now()+make_interval(mins=>(sla->>'resolution_minutes')::integer)) returning * into t;
 insert into public.operations_ticket_history(ticket_id,actor,action,reason,after_state)
 values(t.id,auth.uid(),'create',btrim(p_reason),to_jsonb(t));
 return to_jsonb(t);
end $$;

-- Retain a scoped reference only, never copy raw camera footage or expose it in customer status.
create table public.operations_ticket_evidence (
 ticket_id bigint not null references public.operations_tickets(id) on delete cascade,
 source_event_id bigint not null,
 event_id bigint references public.events(id) on delete set null,
 added_by uuid not null,
 note text not null,
 created_at timestamptz not null default now(),
 primary key(ticket_id,source_event_id)
);
alter table public.operations_ticket_evidence enable row level security;
revoke all on public.operations_ticket_evidence from public,anon,authenticated,service_role;
create function public.wl_ticket_evidence_add(p_ticket bigint,p_event bigint,p_note text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare t public.operations_tickets; r text;
begin
 select * into t from public.operations_tickets where id=p_ticket for update;
 r:=public.wl_ticket_role(t.site_id,auth.uid());
 if not found or r is null or (r='operator' and t.assignee is distinct from auth.uid()) then raise exception 'Ticket access denied' using errcode='42501'; end if;
 if t.state in ('closed','cancelled','verified') or length(btrim(coalesce(p_note,''))) not between 4 and 1000
 or not exists(select 1 from public.events e where e.id=p_event and e.site_id=t.site_id and e.tenant_id=t.tenant_id)
 then raise exception 'Eligible same-site evidence required' using errcode='22023'; end if;
 insert into public.operations_ticket_evidence(ticket_id,source_event_id,event_id,added_by,note)
 values(t.id,p_event,p_event,auth.uid(),btrim(p_note)) on conflict do nothing;
 return found;
end $$;
create function public.wl_ticket_evidence_list(p_ticket bigint)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare sid uuid;
begin
 select site_id into sid from public.operations_tickets where id=p_ticket;
 if sid is null or public.wl_ticket_role(sid,auth.uid()) is null then raise exception 'Ticket access denied' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('source_event_id',e.source_event_id,'available',e.event_id is not null,'note',e.note,'created_at',e.created_at) order by e.created_at)
 from public.operations_ticket_evidence e where e.ticket_id=p_ticket),'[]'::jsonb);
end $$;

-- Customer-facing text is explicitly supplied by an independent verifier after closure.
-- Internal reasons are never copied into the customer projection.
create function public.wl_ticket_publish_resolution(p_ticket bigint,p_revision integer,p_summary text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t public.operations_tickets; old_t jsonb;
begin
 select * into t from public.operations_tickets where id=p_ticket for update;
 if not found or coalesce(public.wl_ticket_role(t.site_id,auth.uid()),'') not in ('platform','supervisor') then raise exception 'Ticket access denied' using errcode='42501'; end if;
 if t.revision is distinct from p_revision then raise exception 'Stale ticket revision' using errcode='40001'; end if;
 if t.state<>'closed' or t.verified_by is distinct from auth.uid() or t.submitted_by is not distinct from auth.uid()
 or length(btrim(coalesce(p_summary,''))) not between 4 and 500 or length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then raise exception 'Closed independently verified ticket and customer-safe summary required' using errcode='22023'; end if;
 old_t:=to_jsonb(t);
 update public.operations_tickets set customer_resolution=btrim(p_summary),revision=revision+1,updated_at=now() where id=t.id returning * into t;
 insert into public.operations_ticket_history(ticket_id,actor,action,reason,before_state,after_state) values(t.id,auth.uid(),'publish_resolution',btrim(p_reason),old_t,to_jsonb(t));
 return to_jsonb(t);
end $$;
create function public.wl_ticket_clear_resolution_on_reopen()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if new.state='reopened' and old.state='closed' then new.customer_resolution:=null; end if;
 return new;
end $$;
revoke all on function public.wl_ticket_clear_resolution_on_reopen() from public,anon,authenticated,service_role;
create trigger ticket_clear_resolution_on_reopen before update of state on public.operations_tickets
for each row execute function public.wl_ticket_clear_resolution_on_reopen();
create or replace function public.wl_my_ticket_status(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_tenant uuid:=public.wl_my_tenant();
begin
 if v_tenant is null or not exists(select 1 from public.sites where id=p_site and tenant_id=v_tenant) then raise exception 'Ticket access denied' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'incident_id',t.incident_id,'source_kind',t.source_kind,
 'severity',t.severity,'state',case when t.state in ('closed','cancelled') then t.state when t.state in ('resolution_submitted','verified') then 'under_review' else 'open' end,
 'resolution',case when t.state='closed' then t.customer_resolution else null end,
 'created_at',t.created_at,'updated_at',t.updated_at) order by t.updated_at desc)
 from (select * from public.operations_tickets where site_id=p_site and tenant_id=v_tenant order by updated_at desc limit 100) t),'[]'::jsonb);
end $$;
revoke all on function public.wl_ticket_sla_get(uuid),public.wl_ticket_sla_set(uuid,text,integer,integer,text),public.wl_ticket_create_manual(uuid,text,text,text,text,text),
 public.wl_ticket_evidence_add(bigint,bigint,text),public.wl_ticket_evidence_list(bigint),public.wl_ticket_publish_resolution(bigint,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_ticket_sla_get(uuid),public.wl_ticket_sla_set(uuid,text,integer,integer,text),public.wl_ticket_create_manual(uuid,text,text,text,text,text),
 public.wl_ticket_evidence_add(bigint,bigint,text),public.wl_ticket_evidence_list(bigint),public.wl_ticket_publish_resolution(bigint,integer,text,text) to authenticated;
