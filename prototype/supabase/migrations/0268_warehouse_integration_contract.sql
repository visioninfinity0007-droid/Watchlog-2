-- WL-30: scoped warehouse integration persistence, lease and normalized source contract.
-- 0265-0267 belong to the earlier ticket release; keep this migration after that release.
-- No live provider or Z30 protocol is enabled by this migration.

create table public.warehouse_integrations (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 provider_ref text not null check(provider_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'),
 enabled boolean not null default false,
 cursor text,
 state text not null default 'not_run' check(state in ('not_run','ok','retry','blocked','invalid_contract')),
 failures integer not null default 0 check(failures between 0 and 1000000),
 last_attempt timestamptz,
 last_success timestamptz,
 retry_at timestamptz,
 lease_token uuid,
 lease_until timestamptz,
 created_at timestamptz not null default now(),
 unique(id,tenant_id,site_id),
 unique(tenant_id,site_id,provider_ref),
 check((lease_token is null) = (lease_until is null))
);
create table public.warehouse_source_records (
 integration_id uuid not null,
 tenant_id uuid not null,
 site_id uuid not null,
 source_id text not null,
 revision integer not null check(revision > 0),
 kind text not null check(kind in ('stock_movement','goods_received','dispatch','loading_schedule','inventory_adjustment','transaction','order_status','exception')),
 occurred_at timestamptz not null,
 received_at timestamptz not null default now(),
 payload jsonb not null,
 primary key(integration_id,source_id,revision),
 foreign key(integration_id,tenant_id,site_id) references public.warehouse_integrations(id,tenant_id,site_id) on delete cascade
);
create index warehouse_records_scope_time_idx on public.warehouse_source_records(tenant_id,site_id,integration_id,occurred_at);
create table public.warehouse_checkpoints (
 integration_id uuid not null references public.warehouse_integrations(id) on delete cascade,
 cursor text not null,
 primary key(integration_id,cursor)
);

alter table public.warehouse_integrations enable row level security;
alter table public.warehouse_source_records enable row level security;
alter table public.warehouse_checkpoints enable row level security;
revoke all on public.warehouse_integrations,public.warehouse_source_records,public.warehouse_checkpoints from public,anon,authenticated,service_role;

create function public.wl_warehouse_token(p text)
returns boolean language sql immutable set search_path=public,pg_temp as $$
 select coalesce(p ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$',false);
$$;
revoke all on function public.wl_warehouse_token(text) from public,anon,authenticated,service_role;

-- Admin configuration contains a provider identifier only, not an endpoint or credential.
-- A provider change is a different integration. Resetting a blocked run does not reset history.
create function public.wl_platform_warehouse_configure(p_site uuid,p_provider text,p_enabled boolean,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid; i public.warehouse_integrations; old_value jsonb;
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin']);
 if not public.wl_warehouse_token(p_provider) or p_enabled is null
 or length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then
  raise exception 'Invalid integration configuration' using errcode='22023';
 end if;
 select tenant_id into tid from public.sites where id=p_site for update;
 if not found then raise exception 'Unknown site' using errcode='22023'; end if;
 select * into i from public.warehouse_integrations where tenant_id=tid and site_id=p_site and provider_ref=p_provider for update;
 if found then
  old_value:=jsonb_build_object('id',i.id,'enabled',i.enabled,'provider_ref',i.provider_ref,'state',i.state);
  update public.warehouse_integrations set enabled=p_enabled,state='not_run',failures=0,retry_at=null,lease_token=null,lease_until=null
    where id=i.id returning * into i;
 else
  insert into public.warehouse_integrations(tenant_id,site_id,provider_ref,enabled) values(tid,p_site,p_provider,p_enabled) returning * into i;
 end if;
 perform public.wl_platform_write_audit(tid,'warehouse_integration_configure',p_reason,old_value,
   jsonb_build_object('id',i.id,'site_id',i.site_id,'provider_ref',i.provider_ref,'enabled',i.enabled));
 return jsonb_build_object('id',i.id,'tenant_id',tid,'site_id',p_site,'enabled',i.enabled);
end $$;

-- Trusted server worker only. Explicit provider and exact integration identity;
-- never use browser or customer credentials to call this RPC.
create function public.wl_warehouse_claim(p_integration uuid,p_provider text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.warehouse_integrations; t timestamptz:=clock_timestamp();
begin
 select w.* into i from public.warehouse_integrations w
 join public.sites s on s.id=w.site_id and s.tenant_id=w.tenant_id
 join public.tenants n on n.id=w.tenant_id and n.account_status='active'
 where w.id=p_integration and w.provider_ref=p_provider for update of w;
 if not found or not i.enabled or i.state in ('blocked','invalid_contract')
 or (i.retry_at is not null and i.retry_at>t)
 or (i.lease_until is not null and i.lease_until>t) then
  return null;
 end if;
 update public.warehouse_integrations set lease_token=gen_random_uuid(),lease_until=t+interval '2 minutes',last_attempt=t
 where id=i.id returning * into i;
 return jsonb_build_object('integration_id',i.id,'tenant_id',i.tenant_id,'site_id',i.site_id,
 'provider_ref',i.provider_ref,'cursor',i.cursor,'lease_token',i.lease_token,'lease_until',i.lease_until,'limit',200);
end $$;

-- Transactional page write: validate every field, insert immutable source revisions,
-- and advance the checkpoint only after the entire batch succeeds.
create function public.wl_warehouse_commit(p_integration uuid,p_tenant uuid,p_site uuid,p_lease uuid,
 p_cursor text,p_next_cursor text,p_has_more boolean,p_records jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.warehouse_integrations; r jsonb; canon jsonb; prior jsonb; existing_kind text;
 src text; rev integer; kind text; stamp timestamptz; qty text; u text; zone text; st text;
 inserted integer:=0; t timestamptz:=clock_timestamp();
begin
 select w.* into i from public.warehouse_integrations w
 join public.sites s on s.id=w.site_id and s.tenant_id=w.tenant_id
 join public.tenants n on n.id=w.tenant_id and n.account_status='active'
 where w.id=p_integration and w.tenant_id=p_tenant and w.site_id=p_site for update of w;
 if not found or not i.enabled or p_lease is null or i.lease_token is distinct from p_lease
 or i.lease_until<=t or i.cursor is distinct from p_cursor then
  raise exception 'Warehouse scope, lease or checkpoint not authorized' using errcode='42501';
 end if;
 if p_has_more is null or jsonb_typeof(p_records) is distinct from 'array'
 or (p_next_cursor is not null and not public.wl_warehouse_token(p_next_cursor))
 or (p_cursor is not null and p_next_cursor is null) then
  raise exception 'Invalid warehouse page' using errcode='22023';
 end if;
 if jsonb_array_length(p_records)>200
 or ((jsonb_array_length(p_records)>0 or p_has_more) and (p_next_cursor is null or p_next_cursor is not distinct from p_cursor)) then
  raise exception 'Invalid warehouse page bound or cursor' using errcode='22023';
 end if;
 if p_next_cursor is not null and p_next_cursor is distinct from p_cursor then
  if exists(select 1 from public.warehouse_checkpoints where integration_id=i.id and cursor=p_next_cursor) then
   raise exception 'Warehouse checkpoint cycle' using errcode='22023';
  end if;
  insert into public.warehouse_checkpoints values(i.id,p_next_cursor);
 end if;
 for r in select value from jsonb_array_elements(p_records) loop
  if jsonb_typeof(r) is distinct from 'object' then raise exception 'Invalid warehouse record' using errcode='22023'; end if;
  if exists(select 1 from jsonb_object_keys(r) k where k not in ('source_id','revision','kind','occurred_at','state','zone_ref','quantity','unit'))
    or jsonb_typeof(r->'source_id') is distinct from 'string'
    or jsonb_typeof(r->'kind') is distinct from 'string'
    or jsonb_typeof(r->'revision') is distinct from 'number'
    or jsonb_typeof(r->'occurred_at') is distinct from 'string'
    or jsonb_typeof(r->'state') is distinct from 'string'
    or coalesce(jsonb_typeof(r->'zone_ref'),'null') not in ('null','string')
    or coalesce(jsonb_typeof(r->'quantity'),'null') not in ('null','string')
    or coalesce(jsonb_typeof(r->'unit'),'null') not in ('null','string') then
    raise exception 'Invalid warehouse record fields' using errcode='22023';
  end if;
  src:=r->>'source_id';kind:=r->>'kind';st:=r->>'state';zone:=r->>'zone_ref';qty:=r->>'quantity';u:=r->>'unit';
  if not public.wl_warehouse_token(src) or not public.wl_warehouse_token(st)
    or (zone is not null and not public.wl_warehouse_token(zone))
    or kind not in ('stock_movement','goods_received','dispatch','loading_schedule','inventory_adjustment','transaction','order_status','exception')
    or (r->>'revision') !~ '^[1-9][0-9]{0,9}$'
    or (r->>'occurred_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    or ((qty is null) <> (u is null))
    or (qty is not null and (qty !~ '^-?[0-9]{1,12}(\.[0-9]{1,6})?$' or not public.wl_warehouse_token(u))) then
    raise exception 'Invalid warehouse normalized record' using errcode='22023';
  end if;
  rev:=(r->>'revision')::integer; stamp:=(r->>'occurred_at')::timestamptz;
  if qty is not null then qty:=trim_scale(qty::numeric)::text; end if;
  canon:=jsonb_build_object('source_id',src,'revision',rev,'kind',kind,
     'occurred_at',to_char(stamp at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')||'+00:00',
     'state',st,'zone_ref',zone,'quantity',qty,'unit',u);
  select payload into prior from public.warehouse_source_records where integration_id=i.id and source_id=src and revision=rev;
  if found then
   if prior<>canon then raise exception 'Conflicting warehouse source revision' using errcode='22023';end if;
   continue;
  end if;
  select q.kind into existing_kind from public.warehouse_source_records q where q.integration_id=i.id and q.source_id=src order by q.revision desc limit 1;
  if found and existing_kind<>kind then raise exception 'Warehouse source kind changed' using errcode='22023';end if;
  insert into public.warehouse_source_records(integration_id,tenant_id,site_id,source_id,revision,kind,occurred_at,payload)
   values(i.id,i.tenant_id,i.site_id,src,rev,kind,stamp,canon);
  inserted:=inserted+1;
 end loop;
 update public.warehouse_integrations set cursor=p_next_cursor,state='ok',failures=0,retry_at=null,last_success=t,
 lease_token=null,lease_until=null where id=i.id;
 return jsonb_build_object('ok',true,'inserted',inserted,'has_more',p_has_more,'cursor',p_next_cursor);
end $$;

create function public.wl_warehouse_fail(p_integration uuid,p_lease uuid,p_category text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.warehouse_integrations;t timestamptz:=clock_timestamp();
begin
 if p_category is null or p_category not in ('retry','blocked','invalid_contract') then raise exception 'Invalid failure category' using errcode='22023';end if;
 select w.* into i from public.warehouse_integrations w join public.sites s on s.id=w.site_id and s.tenant_id=w.tenant_id
 join public.tenants n on n.id=w.tenant_id and n.account_status='active'
 where w.id=p_integration for update of w;
 if not found or not i.enabled or p_lease is null or i.lease_token is distinct from p_lease or i.lease_until<=t then return false;end if;
 update public.warehouse_integrations set state=p_category,failures=least(failures+1,1000000),
 retry_at=case when p_category='retry' then t+make_interval(secs=>least(900,15*(2^least(i.failures,6)))::integer) else null end,
 lease_token=null,lease_until=null where id=i.id;
 return true;
end $$;

-- Customer-visible integration health only. Never expose checkpoints, source identifiers,
-- lease tokens, credentials, or pretend that a successful poll proves complete source history.
create function public.wl_my_warehouse_health(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.wl_my_tenant();
begin
 if tid is null or not exists(select 1 from public.sites where id=p_site and tenant_id=tid) then raise exception 'Warehouse access denied' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'enabled',w.enabled,'state',w.state,'last_success',w.last_success,
 'source_window_completeness','unknown') order by w.created_at) from public.warehouse_integrations w where w.site_id=p_site and w.tenant_id=tid),'[]'::jsonb);
end $$;

revoke all on function public.wl_platform_warehouse_configure(uuid,text,boolean,text),public.wl_warehouse_claim(uuid,text),
 public.wl_warehouse_commit(uuid,uuid,uuid,uuid,text,text,boolean,jsonb),public.wl_warehouse_fail(uuid,uuid,text),
 public.wl_my_warehouse_health(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_warehouse_configure(uuid,text,boolean,text),public.wl_my_warehouse_health(uuid) to authenticated;
grant execute on function public.wl_warehouse_claim(uuid,text),public.wl_warehouse_commit(uuid,uuid,uuid,uuid,text,text,boolean,jsonb),
 public.wl_warehouse_fail(uuid,uuid,text) to service_role;
