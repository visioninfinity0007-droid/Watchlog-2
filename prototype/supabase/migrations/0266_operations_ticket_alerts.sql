-- WL-24/WL-27: internal ticket alerts, separate from native NVR alarm ingestion.
-- No device delivery or external message is claimed by this database queue.
create table public.operations_ticket_alerts (
  id bigint generated always as identity primary key,
  ticket_id bigint not null references public.operations_tickets(id) on delete cascade,
  recipient uuid not null references auth.users(id) on delete cascade,
  kind text not null check(kind in ('assigned','urgent_created','resolution_submitted','ack_overdue','resolution_overdue','manual_escalation')),
  source_revision integer not null check(source_revision>=0),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique(ticket_id,recipient,kind,source_revision)
);
create index operations_ticket_alerts_recipient_idx on public.operations_ticket_alerts(recipient,created_at desc);
create index operations_ticket_alerts_kind_idx on public.operations_ticket_alerts(ticket_id,kind);
alter table public.operations_ticket_alerts enable row level security;
revoke all on public.operations_ticket_alerts from public,anon,authenticated,service_role;

-- Use site supervisors first; platform owners are the fallback when no supervisor is assigned.
create function public.wl_ticket_supervisors(p_site uuid)
returns setof uuid language sql stable security definer set search_path=public,pg_temp as $$
  select user_id from public.operations_ticket_staff where site_id=p_site and role='supervisor'
  union
  select user_id from public.platform_admins where role='platform_owner'
    and not exists(select 1 from public.operations_ticket_staff where site_id=p_site and role='supervisor')
$$;
revoke all on function public.wl_ticket_supervisors(uuid) from public,anon,authenticated,service_role;

create function public.wl_ticket_notify_transition()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_kind text;
begin
  if tg_op='INSERT' then
    if new.severity='critical' then v_kind:='urgent_created'; end if;
  elsif new.revision is distinct from old.revision then
    if new.state='assigned' and new.assignee is not null then
      insert into public.operations_ticket_alerts(ticket_id,recipient,kind,source_revision)
      values(new.id,new.assignee,'assigned',new.revision) on conflict do nothing;
    elsif new.state='resolution_submitted' then v_kind:='resolution_submitted';
    elsif new.state='escalated' then v_kind:='manual_escalation';
    end if;
  end if;
  if v_kind is not null then
    insert into public.operations_ticket_alerts(ticket_id,recipient,kind,source_revision)
    select new.id,who,v_kind,new.revision from public.wl_ticket_supervisors(new.site_id) who
    where v_kind<>'resolution_submitted' or who is distinct from new.submitted_by
    on conflict do nothing;
    -- A sole site supervisor who submitted the resolution cannot verify it.
    if v_kind='resolution_submitted' and not found then
      insert into public.operations_ticket_alerts(ticket_id,recipient,kind,source_revision)
      select new.id,user_id,v_kind,new.revision from public.platform_admins
      where role='platform_owner' and user_id is distinct from new.submitted_by on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.wl_ticket_notify_transition() from public,anon,authenticated,service_role;
create trigger operations_ticket_alerts_transition
after insert or update of revision on public.operations_tickets
for each row execute function public.wl_ticket_notify_transition();

-- SLA scanning is bounded and idempotent. Alerting must not silently close or
-- interrupt the human workflow. Original SLA deadlines remain visible after reassignment.
create function public.wl_ticket_scan_sla(p_limit integer default 100)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare t public.operations_tickets; k text; total integer:=0; inserted integer;
begin
  for t in
    select x.* from public.operations_tickets x
    where x.state not in ('closed','cancelled')
      and exists(select 1 from public.wl_ticket_supervisors(x.site_id))
      and ((x.acknowledged_at is null and x.ack_due_at<=now()
          and exists(select 1 from public.wl_ticket_supervisors(x.site_id) who where not exists(select 1 from public.operations_ticket_alerts a where a.ticket_id=x.id and a.kind='ack_overdue' and a.recipient=who)))
        or (x.resolution_due_at<=now()
          and exists(select 1 from public.wl_ticket_supervisors(x.site_id) who where not exists(select 1 from public.operations_ticket_alerts a where a.ticket_id=x.id and a.kind='resolution_overdue' and a.recipient=who))))
    order by least(x.ack_due_at,x.resolution_due_at),x.id
    limit least(greatest(coalesce(p_limit,100),1),500) for update of x skip locked
  loop
    foreach k in array array['ack_overdue','resolution_overdue'] loop
      if (k='ack_overdue' and (t.acknowledged_at is not null or t.ack_due_at>now()))
         or (k='resolution_overdue' and t.resolution_due_at>now()) then continue; end if;
      insert into public.operations_ticket_alerts(ticket_id,recipient,kind,source_revision)
      select t.id,who,k,0 from public.wl_ticket_supervisors(t.site_id) who on conflict do nothing;
      get diagnostics inserted=row_count;
      total:=total+inserted;
    end loop;
  end loop;
  return total;
end $$;
revoke all on function public.wl_ticket_scan_sla(integer) from public,anon,authenticated,service_role;
grant execute on function public.wl_ticket_scan_sla(integer) to service_role;

-- The recipient alone can read or acknowledge their own internal alerts,
-- and scope is checked again at read time (including staff revocation).
create function public.wl_my_ticket_alerts(p_limit integer default 100)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id desc),'[]'::jsonb)
  from (select a.id,a.ticket_id,t.site_id,t.severity,a.kind,a.created_at,a.read_at
    from public.operations_ticket_alerts a join public.operations_tickets t on t.id=a.ticket_id
    where a.recipient=auth.uid() and public.wl_ticket_role(t.site_id,auth.uid()) is not null
      and (a.kind<>'assigned' or (t.state='assigned' and t.assignee=auth.uid() and a.source_revision=t.revision))
      and (a.kind<>'ack_overdue' or t.acknowledged_at is null)
      and (a.kind<>'resolution_submitted' or t.state='resolution_submitted')
      and t.state not in ('closed','cancelled')
    order by a.created_at desc,a.id desc limit least(greatest(coalesce(p_limit,100),1),200)) q
$$;
create function public.wl_my_ticket_alert_read(p_alert bigint)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update public.operations_ticket_alerts a set read_at=coalesce(a.read_at,now())
  from public.operations_tickets t where t.id=a.ticket_id and a.id=p_alert
    and a.recipient=auth.uid() and public.wl_ticket_role(t.site_id,auth.uid()) is not null;
  return found;
end $$;
revoke all on function public.wl_my_ticket_alerts(integer),public.wl_my_ticket_alert_read(bigint) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_ticket_alerts(integer),public.wl_my_ticket_alert_read(bigint) to authenticated;

-- Supabase production supplies pg_cron; disposable PostgreSQL rehearses the RPC directly.
do $$
begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('watchlog-ticket-sla-scan','* * * * *','select public.wl_ticket_scan_sla(100);');
  end if;
end $$;
