-- Explicit publication of exactly one approved rate-card revision.
-- Private pricing stays private. Changes/retirement automatically make the public projection unavailable.
create table public.commercial_public_rate_card (
 singleton boolean primary key default true check(singleton),
 card_id uuid not null,
 card_revision bigint not null,
 public_label text not null check(length(btrim(public_label)) between 2 and 100),
 published_at timestamptz not null default now(),
 published_by uuid references auth.users(id) on delete set null,
 foreign key(card_id,card_revision) references public.commercial_rate_card_history(card_id,revision) on delete restrict
);
alter table public.commercial_public_rate_card enable row level security;
revoke all on public.commercial_public_rate_card from public,anon,authenticated,service_role;

create function public.wl_public_pricing()
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select jsonb_build_object('available',true,'label',p.public_label,'revision',p.card_revision,
  'currency',c.currency,'base_rate_minor',c.base_rate_minor,'feature_rates',c.feature_rates,'published_at',p.published_at)
 from public.commercial_public_rate_card p join public.commercial_rate_cards c on c.id=p.card_id
 where p.singleton and c.active and c.revision=p.card_revision),jsonb_build_object('available',false))
$$;
revoke all on function public.wl_public_pricing() from public,anon,authenticated,service_role;
grant execute on function public.wl_public_pricing() to anon,authenticated;

create function public.wl_platform_public_pricing()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
 return jsonb_build_object('publication',(select to_jsonb(p)-'published_by'-'singleton' from public.commercial_public_rate_card p),
 'pricing',public.wl_public_pricing());
end $$;
revoke all on function public.wl_platform_public_pricing() from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_public_pricing() to authenticated;

-- Compare-and-swap publication state. Never silently replace another owner's decision.
create function public.wl_platform_publish_pricing(p_card uuid,p_revision bigint,p_label text,p_expected_card uuid,p_expected_revision bigint,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare old public.commercial_public_rate_card; c public.commercial_rate_cards; before_row jsonb;
begin
 perform public.wl_platform_require(array['platform_owner']);
 if length(btrim(coalesce(p_reason,''))) not between 4 and 500 then raise exception 'Publication reason required' using errcode='22023';end if;
 if (p_card is null)<>(p_revision is null) or (p_expected_card is null)<>(p_expected_revision is null) then
 raise exception 'Invalid publication revision' using errcode='22023';end if;
 lock table public.commercial_public_rate_card in share row exclusive mode;
 select * into old from public.commercial_public_rate_card where singleton;
 if old.card_id is distinct from p_expected_card or old.card_revision is distinct from p_expected_revision then
 raise exception 'Publication changed; refresh' using errcode='40001';end if;
 if old.card_id is not null then before_row:=to_jsonb(old);end if;
 if p_card is null then
  delete from public.commercial_public_rate_card where singleton;
 else
  if length(btrim(coalesce(p_label,''))) not between 2 and 100 then raise exception 'Public label required' using errcode='22023';end if;
  select * into c from public.commercial_rate_cards where id=p_card for share;
  if not found or not c.active or c.revision<>p_revision then raise exception 'Rate card changed or retired; refresh' using errcode='40001';end if;
  insert into public.commercial_public_rate_card(singleton,card_id,card_revision,public_label,published_by)
  values(true,p_card,p_revision,btrim(p_label),auth.uid())
  on conflict(singleton) do update set card_id=excluded.card_id,card_revision=excluded.card_revision,public_label=excluded.public_label,published_by=excluded.published_by,published_at=now();
 end if;
 perform public.wl_platform_write_audit(null,'public_pricing_changed',p_reason,before_row,
  (select to_jsonb(p) from public.commercial_public_rate_card p));
 return public.wl_platform_public_pricing();
end $$;
revoke all on function public.wl_platform_publish_pricing(uuid,bigint,text,uuid,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_publish_pricing(uuid,bigint,text,uuid,bigint,text) to authenticated;
