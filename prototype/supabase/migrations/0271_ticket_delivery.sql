-- WL-27: opt-in staff ticket delivery. No provider credentials, outbound HTTP,
-- customer subscription, or automatic sender is installed by this migration.
create table public.ticket_delivery_preferences(
 user_id uuid primary key references auth.users(id) on delete cascade,
 enabled boolean not null default false,
 minimum_severity text not null default 'attention' check(minimum_severity in ('info','attention','critical')),
 quiet_start time, quiet_end time, timezone text not null default 'UTC',
 urgent_override boolean not null default false,
 updated_at timestamptz not null default now(),
 check((quiet_start is null)=(quiet_end is null)),
 check(quiet_start is null or quiet_start<>quiet_end)
);
-- Opaque provider-side device reference. Trusted registration service must verify
-- ownership and consent; never accept a browser-supplied endpoint or token here.
create table public.ticket_delivery_devices(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 provider text not null check(provider ~ '^[a-z][a-z0-9_-]{0,39}$'),
 device_ref text not null check(device_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
 enabled boolean not null default true,
 registered_at timestamptz not null default now(),
 invalidated_at timestamptz,
 unique(provider,device_ref)
);
create table public.ticket_delivery_jobs(
 id bigint generated always as identity primary key,
 alert_id bigint not null references public.operations_ticket_alerts(id) on delete cascade,
 device_id uuid not null references public.ticket_delivery_devices(id) on delete cascade,
 state text not null default 'queued' check(state in ('queued','leased','retry','provider_accepted','failed','invalid_device','suppressed','unconfirmed')),
 attempts integer not null default 0 check(attempts between 0 and 5),
 available_at timestamptz not null default now(),
 lease_token uuid, lease_until timestamptz, prepared_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(alert_id,device_id), check((lease_token is null)=(lease_until is null))
);
create index ticket_delivery_pending_idx on public.ticket_delivery_jobs(state,available_at,id);
create table public.ticket_delivery_history(
 id bigint generated always as identity primary key,
 job_id bigint not null references public.ticket_delivery_jobs(id) on delete cascade,
 state text not null, attempt int not null, recorded_at timestamptz not null default now()
);
alter table public.ticket_delivery_preferences enable row level security;
alter table public.ticket_delivery_devices enable row level security;
alter table public.ticket_delivery_jobs enable row level security;
alter table public.ticket_delivery_history enable row level security;
revoke all on public.ticket_delivery_preferences,public.ticket_delivery_devices,public.ticket_delivery_jobs,public.ticket_delivery_history from public,anon,authenticated,service_role;

create function public.wl_ticket_delivery_current(p_alert bigint,p_device uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from public.operations_ticket_alerts a
 join public.operations_tickets t on t.id=a.ticket_id
 join public.ticket_delivery_devices d on d.id=p_device and d.user_id=a.recipient
 join public.ticket_delivery_preferences p on p.user_id=a.recipient
 where a.id=p_alert and d.enabled and p.enabled and d.invalidated_at is null
 and a.read_at is null and a.created_at>=now()-interval '24 hours'
 and a.created_at>=p.updated_at
 and public.wl_ticket_role(t.site_id,a.recipient) is not null
 and t.state not in ('closed','cancelled')
 and (a.kind<>'assigned' or (t.state='assigned' and t.assignee=a.recipient and a.source_revision=t.revision))
 and (a.kind<>'urgent_created' or t.acknowledged_at is null)
 and (a.kind<>'ack_overdue' or t.acknowledged_at is null)
 and (a.kind<>'resolution_submitted' or t.state='resolution_submitted')
 and (a.kind<>'manual_escalation' or (t.state='escalated' and a.source_revision=t.revision))
 and (case t.severity when 'critical' then 3 when 'attention' then 2 else 1 end)>=
 (case p.minimum_severity when 'critical' then 3 when 'attention' then 2 else 1 end));
$$;
create function public.wl_ticket_delivery_quiet(p_user uuid,p_severity text)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select quiet_start is not null and not (p_severity='critical' and urgent_override)
 and case when quiet_start<quiet_end then (now() at time zone timezone)::time>=quiet_start and (now() at time zone timezone)::time<quiet_end
 else (now() at time zone timezone)::time>=quiet_start or (now() at time zone timezone)::time<quiet_end end
 from public.ticket_delivery_preferences where user_id=p_user),false);
$$;
revoke all on function public.wl_ticket_delivery_current(bigint,uuid),public.wl_ticket_delivery_quiet(uuid,text) from public,anon,authenticated,service_role;

create function public.wl_my_ticket_delivery_preferences(p_enabled boolean,p_minimum text,p_quiet_start time,p_quiet_end time,p_timezone text,p_urgent_override boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare u uuid:=auth.uid(); p public.ticket_delivery_preferences;
begin
 if u is null or not (exists(select 1 from public.operations_ticket_staff where user_id=u)
 or exists(select 1 from public.platform_admins where user_id=u and role in ('platform_owner','platform_admin'))) then
 raise exception 'Ticket staff access required' using errcode='42501';end if;
 if p_enabled is null or p_minimum is null or p_minimum not in ('info','attention','critical')
 or p_urgent_override is null or (p_quiet_start is null)<>(p_quiet_end is null)
 or p_quiet_start=p_quiet_end or p_timezone is null or not exists(select 1 from pg_timezone_names where name=p_timezone) then
 raise exception 'Invalid delivery preferences' using errcode='22023';end if;
 insert into public.ticket_delivery_preferences(user_id,enabled,minimum_severity,quiet_start,quiet_end,timezone,urgent_override)
 values(u,p_enabled,p_minimum,p_quiet_start,p_quiet_end,p_timezone,p_urgent_override)
 on conflict(user_id) do update set enabled=excluded.enabled,minimum_severity=excluded.minimum_severity,quiet_start=excluded.quiet_start,
 quiet_end=excluded.quiet_end,timezone=excluded.timezone,urgent_override=excluded.urgent_override,updated_at=now()
 returning * into p;
 return to_jsonb(p)-'user_id';
end $$;

-- Explicit trusted enrollment only. A provider reference is never transferable.
create function public.wl_ticket_delivery_register(p_user uuid,p_provider text,p_device_ref text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.ticket_delivery_devices;
begin
 if p_user is null or not (exists(select 1 from public.operations_ticket_staff where user_id=p_user)
 or exists(select 1 from public.platform_admins where user_id=p_user and role in ('platform_owner','platform_admin'))) then
 raise exception 'Ticket staff access required' using errcode='42501';end if;
 if p_provider is null or p_provider !~ '^[a-z][a-z0-9_-]{0,39}$'
 or p_device_ref is null or p_device_ref !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$' then
 raise exception 'Invalid device reference' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,2701));
 select * into d from public.ticket_delivery_devices where provider=p_provider and device_ref=p_device_ref for update;
 if found then
  if d.user_id<>p_user or not d.enabled or d.invalidated_at is not null then raise exception 'Device registration unavailable' using errcode='42501';end if;
  return d.id;
 end if;
 if (select count(*) from public.ticket_delivery_devices where user_id=p_user and enabled)>=5 then
 raise exception 'Device limit reached' using errcode='22023';end if;
 insert into public.ticket_delivery_devices(user_id,provider,device_ref) values(p_user,p_provider,p_device_ref) returning * into d;
 return d.id;
end $$;
create function public.wl_my_ticket_delivery_revoke(p_device uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 update public.ticket_delivery_devices set enabled=false where id=p_device and user_id=auth.uid() and enabled;
 return found;
end $$;

-- Pull only recent alerts for explicitly enrolled devices. Bounded seed and claim;
-- no backfill on opt-in or registration, no sender is scheduled here.
create function public.wl_ticket_delivery_claim(p_provider text,p_limit int default 20)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.ticket_delivery_jobs; device_lock uuid; result jsonb:='[]'; lim int:=least(greatest(coalesce(p_limit,20),1),50);
begin
 -- Expired send leases may already have reached a provider. Do not blindly resend.
 for j in select x.* from public.ticket_delivery_jobs x join public.ticket_delivery_devices d on d.id=x.device_id
 where d.provider=p_provider and x.state='leased' and x.lease_until<=now() order by x.id limit lim for update of x skip locked loop
  update public.ticket_delivery_jobs set state='unconfirmed',lease_token=null,lease_until=null,updated_at=now() where id=j.id;
  insert into public.ticket_delivery_history(job_id,state,attempt) values(j.id,'unconfirmed',j.attempts);
 end loop;
 insert into public.ticket_delivery_jobs(alert_id,device_id)
 select a.id,d.id from public.operations_ticket_alerts a join public.ticket_delivery_devices d on d.user_id=a.recipient
 join public.ticket_delivery_preferences p on p.user_id=a.recipient
 join public.operations_tickets t on t.id=a.ticket_id
 where d.provider=p_provider and a.created_at>=d.registered_at and a.created_at>=p.updated_at
 and a.created_at>=now()-interval '24 hours' and public.wl_ticket_delivery_current(a.id,d.id)
 and not exists(select 1 from public.ticket_delivery_jobs x where x.alert_id=a.id and x.device_id=d.id)
 order by case t.severity when 'critical' then 0 when 'attention' then 1 else 2 end,a.created_at,a.id limit lim
 on conflict do nothing;
 for j in select x.* from public.ticket_delivery_jobs x join public.ticket_delivery_devices d on d.id=x.device_id
 join public.operations_ticket_alerts a on a.id=x.alert_id join public.operations_tickets t on t.id=a.ticket_id
 where d.provider=p_provider and x.state in ('queued','retry') and x.available_at<=now()
 and (not public.wl_ticket_delivery_current(x.alert_id,x.device_id) or not public.wl_ticket_delivery_quiet(d.user_id,t.severity))
 order by case t.severity when 'critical' then 0 when 'attention' then 1 else 2 end,x.available_at,x.id limit lim for update of x skip locked loop
  if not public.wl_ticket_delivery_current(j.alert_id,j.device_id) then
   update public.ticket_delivery_jobs set state='suppressed',updated_at=now() where id=j.id;
   insert into public.ticket_delivery_history(job_id,state,attempt) values(j.id,'suppressed',j.attempts);
   continue;
  end if;
  -- Serialize dispatch on this device; bound notification rate even when many
  -- distinct ticket revisions arrive together. Other devices remain independent.
  select id into device_lock from public.ticket_delivery_devices where id=j.device_id for update skip locked;
  if not found then continue;end if;
  if exists(select 1 from public.ticket_delivery_jobs x where x.device_id=j.device_id and x.id<>j.id
     and (x.state='leased' or (x.state in ('provider_accepted','unconfirmed') and x.updated_at>now()-interval '60 seconds'))) then continue;end if;
  update public.ticket_delivery_jobs set state='leased',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '90 seconds',prepared_at=null,updated_at=now()
  where id=j.id returning * into j;
  insert into public.ticket_delivery_history(job_id,state,attempt) values(j.id,'leased',j.attempts);
  result:=result||jsonb_build_array(jsonb_build_object('job_id',j.id::text,'lease_token',j.lease_token,'lease_until',j.lease_until));
 end loop;
 return result;
end $$;

-- Recheck immediately before handing an opaque registered device reference to a
-- trusted sender. Generic lock-screen message; no tenant, ticket details or evidence.
create function public.wl_ticket_delivery_prepare(p_job bigint,p_lease uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.ticket_delivery_jobs; d public.ticket_delivery_devices; t public.operations_tickets;
begin
 select * into j from public.ticket_delivery_jobs where id=p_job for update;
 if not found or j.state<>'leased' or j.lease_token is distinct from p_lease or p_lease is null or j.lease_until<=now() or j.prepared_at is not null then return null;end if;
 select * into d from public.ticket_delivery_devices where id=j.device_id;
 select x.* into t from public.operations_ticket_alerts a join public.operations_tickets x on x.id=a.ticket_id where a.id=j.alert_id;
 if not public.wl_ticket_delivery_current(j.alert_id,j.device_id) then
  update public.ticket_delivery_jobs set state='suppressed',lease_token=null,lease_until=null,updated_at=now() where id=j.id;
  insert into public.ticket_delivery_history(job_id,state,attempt) values(j.id,'suppressed',j.attempts);return null;
 end if;
 if public.wl_ticket_delivery_quiet(d.user_id,t.severity) then
  update public.ticket_delivery_jobs set state='retry',attempts=attempts-1,available_at=now()+interval '5 minutes',lease_token=null,lease_until=null,updated_at=now() where id=j.id;
  insert into public.ticket_delivery_history(job_id,state,attempt) values(j.id,'retry',j.attempts);return null;
 end if;
 update public.ticket_delivery_jobs set prepared_at=now() where id=j.id;
 return jsonb_build_object('job_id',j.id::text,'provider',d.provider,'device_ref',d.device_ref,'idempotency_key','watchlog-ticket-'||j.id,
 'title','WatchLog update','body','Open WatchLog to review your notifications.','path','/admin/tickets/?site='||t.site_id||'&ticket='||t.id);
end $$;

create function public.wl_ticket_delivery_finish(p_job bigint,p_lease uuid,p_outcome text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.ticket_delivery_jobs; final_state text;
begin
 if p_outcome is null or p_outcome not in ('provider_accepted','retry','failed','invalid_device','unconfirmed') then
 raise exception 'Invalid delivery outcome' using errcode='22023';end if;
 select * into j from public.ticket_delivery_jobs where id=p_job for update;
 if not found or j.state<>'leased' or p_lease is null or j.lease_token is distinct from p_lease or j.lease_until<=now() or j.prepared_at is null then return false;end if;
 final_state:=case when p_outcome='retry' and j.attempts>=5 then 'failed' else p_outcome end;
 if final_state='invalid_device' then update public.ticket_delivery_devices set enabled=false,invalidated_at=now() where id=j.device_id;end if;
 update public.ticket_delivery_jobs set state=final_state,available_at=case when final_state='retry' then now()+make_interval(secs=>least(900,30*(2^least(j.attempts-1,5)))::int) else available_at end,
 lease_token=null,lease_until=null,updated_at=now() where id=j.id;
 insert into public.ticket_delivery_history(job_id,state,attempt) values(j.id,final_state,j.attempts);
 return true;
end $$;
create function public.wl_my_ticket_delivery_status()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare u uuid:=auth.uid();
begin
 if u is null then raise exception 'Access denied' using errcode='42501';end if;
 return jsonb_build_object('preferences',coalesce((select to_jsonb(p)-'user_id' from public.ticket_delivery_preferences p where p.user_id=u),
 jsonb_build_object('enabled',false,'minimum_severity','attention','quiet_start',null,'quiet_end',null,'timezone','UTC','urgent_override',false)),
 'devices',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'provider',d.provider,'enabled',d.enabled,'registered_at',d.registered_at,'invalidated_at',d.invalidated_at)) from public.ticket_delivery_devices d where d.user_id=u),'[]'::jsonb),
 'history',coalesce((select jsonb_agg(to_jsonb(q) order by q.updated_at desc,q.id desc) from
 (select j.id,j.state,j.attempts,j.updated_at,a.ticket_id from public.ticket_delivery_jobs j
 join public.operations_ticket_alerts a on a.id=j.alert_id join public.operations_tickets t on t.id=a.ticket_id
 where a.recipient=u and public.wl_ticket_role(t.site_id,u) is not null order by j.updated_at desc,j.id desc limit 100)q),'[]'::jsonb));
end $$;
revoke all on function public.wl_my_ticket_delivery_preferences(boolean,text,time,time,text,boolean),public.wl_my_ticket_delivery_revoke(uuid),public.wl_my_ticket_delivery_status(),
 public.wl_ticket_delivery_register(uuid,text,text),public.wl_ticket_delivery_claim(text,int),public.wl_ticket_delivery_prepare(bigint,uuid),public.wl_ticket_delivery_finish(bigint,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_ticket_delivery_preferences(boolean,text,time,time,text,boolean),public.wl_my_ticket_delivery_revoke(uuid),public.wl_my_ticket_delivery_status() to authenticated;
grant execute on function public.wl_ticket_delivery_register(uuid,text,text),public.wl_ticket_delivery_claim(text,int),public.wl_ticket_delivery_prepare(bigint,uuid),public.wl_ticket_delivery_finish(bigint,uuid,text) to service_role;
