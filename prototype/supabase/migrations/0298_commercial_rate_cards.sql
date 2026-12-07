-- Centrally managed, revisioned commercial rates. No default rates, public publication, charges or grants.
create table public.commercial_rate_cards (
 id uuid primary key default gen_random_uuid(),
 revision bigint not null check(revision>0),
 name text not null check(length(btrim(name)) between 2 and 100),
 active boolean not null,
 base_rate_minor bigint not null check(base_rate_minor between 0 and 100000000),
 feature_rates jsonb not null,
 currency text not null default 'PKR' check(currency='PKR'),
 updated_at timestamptz not null default now(),
 updated_by uuid references auth.users(id) on delete set null
);
create table public.commercial_rate_card_history (
 card_id uuid not null references public.commercial_rate_cards(id) on delete restrict,
 revision bigint not null,
 definition jsonb not null,
 reason text not null check(length(btrim(reason)) between 4 and 500),
 recorded_at timestamptz not null default now(),
 recorded_by uuid references auth.users(id) on delete set null,
 primary key(card_id,revision)
);
create table public.site_quote_rate_sources (
 quote_id uuid primary key references public.site_service_quotes(id) on delete cascade,
 card_id uuid not null,
 card_revision bigint not null,
 foreign key(card_id,card_revision) references public.commercial_rate_card_history(card_id,revision) on delete restrict
);
alter table public.commercial_rate_cards enable row level security;
alter table public.commercial_rate_card_history enable row level security;
alter table public.site_quote_rate_sources enable row level security;
revoke all on public.commercial_rate_cards,public.commercial_rate_card_history,public.site_quote_rate_sources from public,anon,authenticated,service_role;

create function public.wl_platform_save_rate_card(p_card uuid,p_expected_revision bigint,p_name text,p_active boolean,p_base bigint,p_rates jsonb,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.commercial_rate_cards; old jsonb; k text; v jsonb;
begin
 perform public.wl_platform_require(array['platform_owner']);
 if p_expected_revision is null or p_expected_revision<0 or p_active is null or p_base is null or p_base not between 0 and 100000000
 or length(btrim(coalesce(p_name,''))) not between 2 and 100 or length(btrim(coalesce(p_reason,''))) not between 4 and 500
 or p_rates is null or jsonb_typeof(p_rates)<>'object' then raise exception 'Invalid rate card' using errcode='22023';end if;
 for k,v in select key,value from jsonb_each(p_rates) loop
  if not public.wl_analytics_valid_key(k) or jsonb_typeof(v)<>'number' or v::text !~ '^[0-9]{1,9}$' or (v::text)::bigint>100000000 then
   raise exception 'Invalid feature rate' using errcode='22023';end if;
 end loop;
 if p_card is null then
  if p_expected_revision<>0 then raise exception 'Invalid new revision' using errcode='40001';end if;
  insert into public.commercial_rate_cards(revision,name,active,base_rate_minor,feature_rates,updated_by)
  values(1,btrim(p_name),p_active,p_base,p_rates,auth.uid()) returning * into c;
 else
  select * into c from public.commercial_rate_cards where id=p_card for update;
  if not found then raise exception 'Rate card unavailable' using errcode='42501';end if;
  if c.revision<>p_expected_revision then raise exception 'Rate card changed; refresh' using errcode='40001';end if;
  old:=to_jsonb(c);
  update public.commercial_rate_cards set revision=revision+1,name=btrim(p_name),active=p_active,base_rate_minor=p_base,
   feature_rates=p_rates,updated_at=now(),updated_by=auth.uid() where id=p_card returning * into c;
 end if;
 insert into public.commercial_rate_card_history(card_id,revision,definition,reason,recorded_by)
 values(c.id,c.revision,to_jsonb(c),btrim(p_reason),auth.uid());
 perform public.wl_platform_write_audit(null,'commercial_rate_card_changed',p_reason,old,to_jsonb(c));
 return to_jsonb(c)-'updated_by';
end $$;
revoke all on function public.wl_platform_save_rate_card(uuid,bigint,text,boolean,bigint,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_save_rate_card(uuid,bigint,text,boolean,bigint,jsonb,text) to authenticated;

create function public.wl_platform_rate_cards()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
 return jsonb_build_object('cards',coalesce((select jsonb_agg(to_jsonb(c)-'updated_by' order by c.name,c.id) from public.commercial_rate_cards c),'[]'::jsonb));
end $$;
revoke all on function public.wl_platform_rate_cards() from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_rate_cards() to authenticated;

-- Caller selects cameras and feature keys only; server determines prices from the exact revision.
create function public.wl_platform_offer_rate_card_quote(p_tenant uuid,p_site uuid,p_request uuid,p_card uuid,p_revision bigint,p_cameras uuid[],p_selection jsonb,p_expires timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.commercial_rate_cards; d jsonb; item jsonb; priced jsonb:='[]'; k text; q jsonb; qid uuid; existing public.site_service_quotes; src public.site_quote_rate_sources;
begin
 perform public.wl_platform_require(array['platform_owner']);
 perform 1 from public.sites where id=p_site and tenant_id=p_tenant for update;
 if not found then raise exception 'Site unavailable' using errcode='42501';end if;
 if p_selection is null or jsonb_typeof(p_selection)<>'array' or jsonb_array_length(p_selection)>1200
 or p_request is null or p_card is null or p_revision is null then raise exception 'Invalid rate selection' using errcode='22023';end if;
 select * into existing from public.site_service_quotes where site_id=p_site and request_id=p_request;
 if found then
  select * into src from public.site_quote_rate_sources where quote_id=existing.id;
  if not found or src.card_id<>p_card or src.card_revision<>p_revision then raise exception 'Quote reference already used' using errcode='23505';end if;
  select definition into d from public.commercial_rate_card_history where card_id=p_card and revision=p_revision;
 else
  select * into c from public.commercial_rate_cards where id=p_card for share;
  if not found or not c.active or c.revision<>p_revision then raise exception 'Rate card unavailable or changed; refresh' using errcode='40001';end if;
  d:=to_jsonb(c);
 end if;
 for item in select value from jsonb_array_elements(p_selection) loop
  if jsonb_typeof(item)<>'object' or jsonb_typeof(item->'camera_id') is distinct from 'string'
   or jsonb_typeof(item->'feature_key') is distinct from 'string' or item ? 'rate_minor' then
   raise exception 'Select features without caller-supplied rates' using errcode='22023';end if;
  k:=item->>'feature_key';
  if not (d->'feature_rates' ? k) then raise exception 'Feature has no approved rate on this card' using errcode='22023';end if;
  priced:=priced||jsonb_build_array(jsonb_build_object('camera_id',item->>'camera_id','feature_key',k,'rate_minor',d->'feature_rates'->k));
 end loop;
 q:=public.wl_platform_offer_site_quote(p_tenant,p_site,p_request,p_cameras,priced,(d->>'base_rate_minor')::bigint,p_expires,p_reason);
 qid:=(q->>'id')::uuid;
 insert into public.site_quote_rate_sources(quote_id,card_id,card_revision) values(qid,p_card,p_revision) on conflict(quote_id) do nothing;
 return q||jsonb_build_object('rate_card_id',p_card,'rate_card_revision',p_revision);
end $$;
revoke all on function public.wl_platform_offer_rate_card_quote(uuid,uuid,uuid,uuid,bigint,uuid[],jsonb,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_offer_rate_card_quote(uuid,uuid,uuid,uuid,bigint,uuid[],jsonb,timestamptz,text) to authenticated;

create or replace function public.wl_quote_projection(q public.site_service_quotes)
returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('id',q.id,'site_id',q.site_id,'base_rate_minor',q.base_rate_minor,'camera_ids',q.camera_ids,
 'camera_labels',q.camera_labels,'features',q.features,'monthly_minor',q.monthly_minor,'currency',q.currency,'created_at',q.created_at,'expires_at',q.expires_at,
 'state',case when q.state='offered' and q.expires_at<=now() then 'expired' else q.state end,'resolved_at',q.resolved_at,
 'fulfillment',(select public.wl_quote_fulfillment_projection(f) from public.site_quote_fulfillments f where f.quote_id=q.id),
 'rate_card_id',(select s.card_id from public.site_quote_rate_sources s where s.quote_id=q.id),
 'rate_card_revision',(select s.card_revision from public.site_quote_rate_sources s where s.quote_id=q.id))
$$;
