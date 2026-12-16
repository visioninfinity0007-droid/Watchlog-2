-- Site-scoped monthly service proposals. No payment, invoice, subscription or entitlement write.
-- Amounts are PKR paisa and explicitly provided by a platform owner; no seeded commercial rates.
create table public.site_service_quotes (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 request_id uuid not null,
 base_rate_minor bigint not null check(base_rate_minor between 0 and 100000000),
 camera_ids uuid[] not null,
 camera_labels jsonb not null,
 features jsonb not null,
 monthly_minor bigint not null check(monthly_minor between 0 and 100000000000),
 currency text not null default 'PKR' check(currency='PKR'),
 expires_at timestamptz not null,
 created_at timestamptz not null default now(),
 offered_by uuid references auth.users(id) on delete set null,
 state text not null default 'offered' check(state in ('offered','accepted','withdrawn')),
 resolved_at timestamptz,
 resolved_by uuid references auth.users(id) on delete set null,
 unique(site_id,request_id)
);
create index site_service_quotes_scope_idx on public.site_service_quotes(site_id,created_at desc,id);
alter table public.site_service_quotes enable row level security;
revoke all on public.site_service_quotes from public,anon,authenticated,service_role;

-- Private canonicalization validates every selected camera and every priced feature.
create function public.wl_quote_validate(p_tenant uuid,p_site uuid,p_cameras uuid[],p_features jsonb,p_base bigint)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare f jsonb; cid uuid; k text; rate bigint; normalized jsonb:='[]'; amount bigint; keys text[]:='{}';
begin
 if p_cameras is null or array_ndims(p_cameras) is distinct from 1 or cardinality(p_cameras) not between 1 and 300
 or array_position(p_cameras,null) is not null or (select count(distinct x) from unnest(p_cameras) x)<>cardinality(p_cameras)
 or p_base is null or p_base not between 0 and 100000000
 or p_features is null or jsonb_typeof(p_features)<>'array' or jsonb_array_length(p_features)>1200 then
 raise exception 'Invalid quote scope or amount' using errcode='22023';end if;
 if (select count(*) from public.cameras c where c.id=any(p_cameras) and c.site_id=p_site and c.tenant_id=p_tenant and coalesce(c.is_canonical,true))<>cardinality(p_cameras) then
 raise exception 'Camera unavailable' using errcode='42501';end if;
 amount:=p_base*cardinality(p_cameras);
 for f in select value from jsonb_array_elements(p_features) loop
  if jsonb_typeof(f)<>'object' or jsonb_typeof(f->'camera_id') is distinct from 'string' or jsonb_typeof(f->'feature_key') is distinct from 'string'
   or jsonb_typeof(f->'rate_minor') is distinct from 'number' or (f->>'rate_minor') !~ '^[0-9]{1,9}$'
   or (f->>'camera_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
   raise exception 'Invalid feature price line' using errcode='22023';end if;
  cid:=(f->>'camera_id')::uuid;k:=f->>'feature_key';rate:=(f->>'rate_minor')::bigint;
  if not cid=any(p_cameras) or not public.wl_analytics_valid_key(k) or rate>100000000 or (cid::text||':'||k)=any(keys) then
   raise exception 'Invalid or duplicate feature line' using errcode='22023';end if;
  keys:=array_append(keys,cid::text||':'||k);
  amount:=amount+rate;
  if amount>100000000000 then raise exception 'Quote total exceeds supported range' using errcode='22023';end if;
  normalized:=normalized||jsonb_build_array(jsonb_build_object('camera_id',cid,'feature_key',k,'rate_minor',rate));
 end loop;
 if amount>100000000000 then raise exception 'Quote total exceeds supported range' using errcode='22023';end if;
 return jsonb_build_object('monthly_minor',amount,'features',coalesce((select jsonb_agg(x order by x->>'camera_id',x->>'feature_key') from jsonb_array_elements(normalized) x),'[]'::jsonb));
end $$;
revoke all on function public.wl_quote_validate(uuid,uuid,uuid[],jsonb,bigint) from public,anon,authenticated,service_role;

create function public.wl_quote_projection(q public.site_service_quotes)
returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('id',q.id,'site_id',q.site_id,'base_rate_minor',q.base_rate_minor,'camera_ids',q.camera_ids,
 'camera_labels',q.camera_labels,'features',q.features,'monthly_minor',q.monthly_minor,'currency',q.currency,'created_at',q.created_at,'expires_at',q.expires_at,
 'state',case when q.state='offered' and q.expires_at<=now() then 'expired' else q.state end,'resolved_at',q.resolved_at)
$$;
revoke all on function public.wl_quote_projection(public.site_service_quotes) from public,anon,authenticated,service_role;

create function public.wl_platform_offer_site_quote(p_tenant uuid,p_site uuid,p_request uuid,p_cameras uuid[],p_features jsonb,p_base bigint,p_expires timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare q public.site_service_quotes; checked jsonb; ids uuid[];
begin
 perform public.wl_platform_require(array['platform_owner']);
 perform 1 from public.sites where id=p_site and tenant_id=p_tenant for update;
 if not found then raise exception 'Site unavailable' using errcode='42501';end if;
 if p_request is null or p_expires is null or not isfinite(p_expires) or length(btrim(coalesce(p_reason,''))) not between 4 and 500 then
 raise exception 'Quote approval reference and expiry required' using errcode='22023';end if;
 checked:=public.wl_quote_validate(p_tenant,p_site,p_cameras,p_features,p_base);
 select array_agg(x order by x) into ids from unnest(p_cameras) x;
 select * into q from public.site_service_quotes where site_id=p_site and request_id=p_request;
 if found then
  if q.camera_ids<>ids or q.features<>checked->'features' or q.base_rate_minor<>p_base or q.expires_at<>p_expires then
   raise exception 'Quote reference already used' using errcode='23505';end if;
  return public.wl_quote_projection(q);
 end if;
 if p_expires<=now() or p_expires>now()+interval '90 days' then raise exception 'Expiry must be within 90 days' using errcode='22023';end if;
 insert into public.site_service_quotes(tenant_id,site_id,request_id,base_rate_minor,camera_ids,camera_labels,features,monthly_minor,expires_at,offered_by)
 values(p_tenant,p_site,p_request,p_base,ids,(select jsonb_object_agg(c.id::text,coalesce(nullif(c.name,''),c.channel::text,c.id::text)) from public.cameras c where c.id=any(ids)),checked->'features',(checked->>'monthly_minor')::bigint,p_expires,auth.uid()) returning * into q;
 perform public.wl_platform_write_audit(p_tenant,'site_quote_offered',p_reason,null,public.wl_quote_projection(q));
 return public.wl_quote_projection(q);
end $$;
revoke all on function public.wl_platform_offer_site_quote(uuid,uuid,uuid,uuid[],jsonb,bigint,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_offer_site_quote(uuid,uuid,uuid,uuid[],jsonb,bigint,timestamptz,text) to authenticated;

create function public.wl_platform_site_quotes(p_tenant uuid,p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
 if not exists(select 1 from public.sites where id=p_site and tenant_id=p_tenant) then raise exception 'Site unavailable' using errcode='42501';end if;
 return jsonb_build_object('tenant_id',p_tenant,'site_id',p_site,'quotes',coalesce((select jsonb_agg(v order by created_at desc,id)
 from (select public.wl_quote_projection(q) v,q.created_at,q.id from public.site_service_quotes q where tenant_id=p_tenant and site_id=p_site order by created_at desc,id limit 100) q),'[]'::jsonb));
end $$;
revoke all on function public.wl_platform_site_quotes(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_site_quotes(uuid,uuid) to authenticated;

create function public.wl_my_site_quotes(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_assert_my_site(p_site);
begin
 if not exists(select 1 from public.memberships where tenant_id=t and user_id=auth.uid() and role in ('owner','admin')) then
 raise exception 'Quote access denied' using errcode='42501';end if;
 return jsonb_build_object('site_id',p_site,'quotes',coalesce((select jsonb_agg(v order by created_at desc,id)
 from (select public.wl_quote_projection(q) v,q.created_at,q.id from public.site_service_quotes q where tenant_id=t and site_id=p_site order by created_at desc,id limit 100) q),'[]'::jsonb));
end $$;
revoke all on function public.wl_my_site_quotes(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_site_quotes(uuid) to authenticated;

-- Acknowledging the commercial proposal is not a payment, signature or activation.
create function public.wl_my_accept_site_quote(p_site uuid,p_quote uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_assert_my_site(p_site); q public.site_service_quotes;
begin
 if not exists(select 1 from public.memberships where tenant_id=t and user_id=auth.uid() and role='owner') then
 raise exception 'Customer owner required' using errcode='42501';end if;
 perform 1 from public.sites where id=p_site and tenant_id=t for update;
 select * into q from public.site_service_quotes where id=p_quote and site_id=p_site and tenant_id=t;
 if not found then raise exception 'Quote unavailable' using errcode='42501';end if;
 if q.state='accepted' then return public.wl_quote_projection(q);end if;
 if q.state<>'offered' or q.expires_at<=now() then raise exception 'Quote is no longer available' using errcode='55000';end if;
 perform public.wl_quote_validate(t,p_site,q.camera_ids,q.features,q.base_rate_minor);
 update public.site_service_quotes set state='accepted',resolved_at=now(),resolved_by=auth.uid() where id=q.id returning * into q;
 return public.wl_quote_projection(q);
end $$;
revoke all on function public.wl_my_accept_site_quote(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_accept_site_quote(uuid,uuid) to authenticated;

create function public.wl_platform_withdraw_site_quote(p_tenant uuid,p_site uuid,p_quote uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare q public.site_service_quotes; before_row jsonb;
begin
 perform public.wl_platform_require(array['platform_owner']);
 perform 1 from public.sites where id=p_site and tenant_id=p_tenant for update;
 if not found then raise exception 'Site unavailable' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 4 and 500 then raise exception 'Reason required' using errcode='22023';end if;
 select * into q from public.site_service_quotes where id=p_quote and site_id=p_site and tenant_id=p_tenant;
 if not found then raise exception 'Quote unavailable' using errcode='42501';end if;
 if q.state='withdrawn' then return public.wl_quote_projection(q);end if;
 if q.state<>'offered' then raise exception 'Accepted proposals cannot be withdrawn here' using errcode='55000';end if;
 before_row:=public.wl_quote_projection(q);
 update public.site_service_quotes set state='withdrawn',resolved_at=now(),resolved_by=auth.uid() where id=q.id returning * into q;
 perform public.wl_platform_write_audit(p_tenant,'site_quote_withdrawn',p_reason,before_row,public.wl_quote_projection(q));
 return public.wl_quote_projection(q);
end $$;
revoke all on function public.wl_platform_withdraw_site_quote(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_withdraw_site_quote(uuid,uuid,uuid,text) to authenticated;
