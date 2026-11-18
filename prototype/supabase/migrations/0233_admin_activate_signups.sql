-- 0233 — Admin: activate new accounts whose confirmation email never arrived (18 Nov 2026).
--
-- WatchLog's self-hosted sign-in service has no mail server, so sign-up confirmation emails are never sent
-- and new accounts (e.g. Eden College, 17 Nov) cannot sign in ("Email not confirmed"). Platform owners and
-- admins now see these sign-ups in Admin > Customers and activate them; every activation is audited.

create or replace function public.wl_platform_pending_signups()
returns jsonb language plpgsql stable security definer set search_path = public, auth, pg_temp as $$
begin
  if public.wl_platform_role() is null then raise exception 'not authorized' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', u.id, 'email', u.email, 'signed_up_at', u.created_at,
             'last_confirmation_request_at', u.confirmation_sent_at,
             'company', nullif(coalesce(u.raw_user_meta_data->>'company', u.raw_user_meta_data->>'company_name', ''), ''),
             'name', nullif(coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''), ''))
           order by u.created_at desc)
      from auth.users u
     where u.email_confirmed_at is null and u.deleted_at is null and coalesce(u.is_anonymous, false) = false
       and (u.banned_until is null or u.banned_until < now()) and u.email is not null), '[]'::jsonb);
end $$;
revoke all on function public.wl_platform_pending_signups() from public, anon;
grant execute on function public.wl_platform_pending_signups() to authenticated;

create or replace function public.wl_platform_activate_user(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_email text; v_role text := public.wl_platform_role();
begin
  if coalesce(v_role, '') not in ('platform_owner', 'platform_admin') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update auth.users set email_confirmed_at = now(), updated_at = now()
   where id = p_user_id and email_confirmed_at is null and deleted_at is null
  returning email into v_email;
  if v_email is null then
    raise exception 'This account is already active or no longer exists' using errcode = '22023';
  end if;
  insert into platform_admin_audit (actor_user_id, actor_role, tenant_id, action, reason, before_json, after_json)
  values (auth.uid(), v_role, null, 'activate_user', 'Confirmation email not received; activated by admin',
          jsonb_build_object('user_id', p_user_id, 'email', v_email, 'email_confirmed', false),
          jsonb_build_object('user_id', p_user_id, 'email', v_email, 'email_confirmed', true));
  return jsonb_build_object('ok', true, 'email', v_email);
end $$;
revoke all on function public.wl_platform_activate_user(uuid) from public, anon;
grant execute on function public.wl_platform_activate_user(uuid) to authenticated;
