-- =====================================================================
-- 0030 - Separate destinations for WhatsApp + Email report delivery
--
-- The original report_recipients model allowed channel='both' but had only
-- one destination column. A phone number cannot also be an email address.
-- This migration makes the contract literal: a 'both' recipient owns one
-- WhatsApp destination and one email destination, and the reporter sends each
-- channel to the correct address.
--
-- Existing 'both' rows could only have been created as normalized phone
-- numbers by wl_add_recipient(), so they are converted to 'whatsapp'. That
-- preserves the channel that actually worked rather than pretending an email
-- address existed. The customer can then re-add the recipient as 'both' with
-- both destinations through the corrected portal form.
-- =====================================================================

alter table public.report_recipients
  add column if not exists whatsapp_destination text,
  add column if not exists email_destination text;

-- Backfill the two unambiguous legacy shapes.
update public.report_recipients
   set whatsapp_destination = destination
 where channel = 'whatsapp' and whatsapp_destination is null;

update public.report_recipients
   set email_destination = lower(destination)
 where channel = 'email' and email_destination is null;

-- Legacy 'both' was phone-only in practice: the old RPC stripped all
-- non-digits for both, then tried to use that same number as an email.
update public.report_recipients
   set channel = 'whatsapp',
       whatsapp_destination = destination,
       email_destination = null
 where channel = 'both';

-- Replace the old uniqueness rule with one that understands the two channel
-- destinations. Empty strings are normalized to null by the RPC below.
drop index if exists public.report_recipients_unique;
create unique index if not exists report_recipients_delivery_unique
  on public.report_recipients (
    tenant_id,
    coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid),
    channel,
    coalesce(whatsapp_destination, ''),
    coalesce(email_destination, '')
  );

alter table public.report_recipients
  drop constraint if exists report_recipients_destinations_valid;
alter table public.report_recipients
  add constraint report_recipients_destinations_valid check (
    (channel = 'whatsapp' and whatsapp_destination is not null and email_destination is null)
    or
    (channel = 'email' and email_destination is not null and whatsapp_destination is null)
    or
    (channel = 'both' and whatsapp_destination is not null and email_destination is not null)
  );

-- New API used by the portal. It accepts the destinations explicitly so the
-- browser can never smuggle one value into both delivery channels.
create or replace function public.wl_add_recipient_v2(
  p_channel text,
  p_whatsapp_destination text default null,
  p_email_destination text default null,
  p_name text default null,
  p_site_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid := wl_my_tenant();
  v_id uuid;
  v_wa text := nullif(regexp_replace(coalesce(p_whatsapp_destination, ''), '[^0-9]', '', 'g'), '');
  v_email text := nullif(lower(btrim(coalesce(p_email_destination, ''))), '');
  v_display text;
begin
  if v_tenant is null then
    raise exception 'not a member of any tenant';
  end if;
  if p_channel not in ('whatsapp', 'email', 'both') then
    raise exception 'channel must be whatsapp, email or both';
  end if;

  if p_channel in ('whatsapp', 'both') then
    if v_wa is null or length(v_wa) < 10 then
      raise exception 'WhatsApp number must be in international form, digits only, e.g. 923001234567';
    end if;
  else
    v_wa := null;
  end if;

  if p_channel in ('email', 'both') then
    if v_email is null or position('@' in v_email) <= 1
       or position('.' in split_part(v_email, '@', 2)) = 0 then
      raise exception 'valid email address expected';
    end if;
  else
    v_email := null;
  end if;

  if p_site_id is not null
     and not exists (select 1 from sites where id = p_site_id and tenant_id = v_tenant) then
    raise exception 'that site does not belong to your account';
  end if;

  v_display := case p_channel
    when 'whatsapp' then v_wa
    when 'email' then v_email
    else v_wa || ' / ' || v_email
  end;

  insert into report_recipients (
    tenant_id, site_id, name, channel, destination,
    whatsapp_destination, email_destination
  ) values (
    v_tenant, p_site_id, nullif(btrim(coalesce(p_name, '')), ''), p_channel,
    v_display, v_wa, v_email
  )
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('ok', true, 'created', false,
                              'note', 'that recipient already exists');
  end if;
  return jsonb_build_object('ok', true, 'created', true, 'id', v_id);
end $$;

-- Keep the original API for older portal builds, but stop accepting the
-- impossible one-destination 'both' shape.
create or replace function public.wl_add_recipient(
  p_destination text,
  p_channel text default 'whatsapp',
  p_name text default null,
  p_site_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_channel = 'both' then
    raise exception 'WhatsApp + Email requires separate phone and email destinations; update the portal and try again';
  end if;
  return public.wl_add_recipient_v2(
    p_channel,
    case when p_channel = 'whatsapp' then p_destination else null end,
    case when p_channel = 'email' then p_destination else null end,
    p_name,
    p_site_id
  );
end $$;

create or replace function public.wl_recipients()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare v_tenant uuid := wl_my_tenant();
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'name', r.name,
      'channel', r.channel,
      'destination', r.destination,
      'whatsapp_destination', r.whatsapp_destination,
      'email_destination', r.email_destination,
      'enabled', r.enabled,
      'site', s.name,
      'site_id', r.site_id
    ) order by r.created_at)
    from report_recipients r
    left join sites s on s.id = r.site_id
    where r.tenant_id = v_tenant
  ), '[]'::jsonb);
end $$;

revoke all on function public.wl_add_recipient_v2(text,text,text,text,uuid) from public, anon;
grant execute on function public.wl_add_recipient_v2(text,text,text,text,uuid) to authenticated;

-- Reassert the existing surface grants after CREATE OR REPLACE.
revoke all on function public.wl_add_recipient(text,text,text,uuid) from public, anon;
grant execute on function public.wl_add_recipient(text,text,text,uuid) to authenticated;
revoke all on function public.wl_recipients() from public, anon;
grant execute on function public.wl_recipients() to authenticated;
