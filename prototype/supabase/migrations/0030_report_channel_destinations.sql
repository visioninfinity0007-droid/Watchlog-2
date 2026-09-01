-- =====================================================================
-- 0030 - Correct WhatsApp + Email recipient modelling
--
-- report_recipients originally allowed channel='both' but stored only one
-- destination. A phone number cannot also be an email address. Rather than
-- complicating the delivery table, 'both' is now represented by two atomic
-- recipient routes: one whatsapp row and one email row. This fits the existing
-- sender and its idempotency key exactly: one channel + one real destination.
--
-- Legacy 'both' rows could only have been created as normalized phone numbers
-- by the old wl_add_recipient() function, so they are converted to whatsapp.
-- That preserves the route that actually worked. Users can re-add a correct
-- WhatsApp + Email preference through the updated portal.
-- =====================================================================

update public.report_recipients
   set channel = 'whatsapp'
 where channel = 'both';

-- The corrected API accepts both destinations explicitly. For channel='both'
-- it creates two rows in one transaction, so the preference is all-or-nothing.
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
  v_wa text := nullif(regexp_replace(coalesce(p_whatsapp_destination, ''), '[^0-9]', '', 'g'), '');
  v_email text := nullif(lower(btrim(coalesce(p_email_destination, ''))), '');
  v_created int := 0;
  v_rows int := 0;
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
  end if;

  if p_channel in ('email', 'both') then
    if v_email is null or position('@' in v_email) <= 1
       or position('.' in split_part(v_email, '@', 2)) = 0 then
      raise exception 'valid email address expected';
    end if;
  end if;

  if p_site_id is not null
     and not exists (select 1 from sites where id = p_site_id and tenant_id = v_tenant) then
    raise exception 'that site does not belong to your account';
  end if;

  if p_channel in ('whatsapp', 'both') then
    insert into report_recipients (tenant_id, site_id, name, channel, destination)
    values (v_tenant, p_site_id, nullif(btrim(coalesce(p_name, '')), ''), 'whatsapp', v_wa)
    on conflict do nothing;
    get diagnostics v_rows = row_count;
    v_created := v_created + v_rows;
  end if;

  if p_channel in ('email', 'both') then
    insert into report_recipients (tenant_id, site_id, name, channel, destination)
    values (v_tenant, p_site_id, nullif(btrim(coalesce(p_name, '')), ''), 'email', v_email)
    on conflict do nothing;
    get diagnostics v_rows = row_count;
    v_created := v_created + v_rows;
  end if;

  return jsonb_build_object(
    'ok', true,
    'created', v_created > 0,
    'created_count', v_created,
    'note', case when v_created = 0 then 'that recipient already exists' else null end
  );
end $$;

-- Keep the original API for an older cached portal build, but make the broken
-- one-destination 'both' form fail clearly instead of sending email to a phone.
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
    raise exception 'WhatsApp + Email requires separate phone and email destinations; refresh the portal and try again';
  end if;
  return public.wl_add_recipient_v2(
    p_channel,
    case when p_channel = 'whatsapp' then p_destination else null end,
    case when p_channel = 'email' then p_destination else null end,
    p_name,
    p_site_id
  );
end $$;

revoke all on function public.wl_add_recipient_v2(text,text,text,text,uuid) from public, anon;
grant execute on function public.wl_add_recipient_v2(text,text,text,text,uuid) to authenticated;

revoke all on function public.wl_add_recipient(text,text,text,uuid) from public, anon;
grant execute on function public.wl_add_recipient(text,text,text,uuid) to authenticated;
