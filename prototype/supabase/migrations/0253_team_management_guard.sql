-- 0253: serialize tenant team mutations; protect owner invitations and last-owner invariant.
-- Keep authenticated RPC signatures. Explicitly close anonymous execution (live schema drift).

create or replace function public.wl_invite_member(
  p_email text, p_role text default 'viewer')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_require_role(array['owner', 'admin']);
  v_email  text := lower(btrim(p_email));
  v_token  text;
  v_id     uuid;
begin
  -- Serialize team changes for this tenant and recheck the actor after waiting.
  perform 1 from public.tenants where id=v_tenant for update;
  if not found or public.wl_require_role(array['owner', 'admin']) is distinct from v_tenant then
    raise exception 'team access changed' using errcode='42501';
  end if;
  if v_email is null or position('@' in v_email) = 0 then
    raise exception 'that is not an email address';
  end if;
  if p_role is null or p_role not in ('owner', 'admin', 'viewer') then
    raise exception 'role must be owner, admin or viewer';
  end if;
  -- Only an owner can mint another owner. An admin promoting someone to
  -- owner would be a privilege escalation with extra steps.
  if p_role = 'owner' and wl_my_role() <> 'owner' then
    raise exception 'only an owner can invite another owner';
  end if;

  if exists (select 1 from memberships m join auth.users u on u.id = m.user_id
              where m.tenant_id = v_tenant and lower(u.email) = v_email) then
    return jsonb_build_object('ok', false, 'note', 'that person is already on the team');
  end if;

  if public.wl_my_role() <> 'owner' and exists (
    select 1 from public.invitations where tenant_id=v_tenant and lower(email)=v_email and accepted_at is null and role='owner'
  ) then raise exception 'only an owner can replace an owner invitation' using errcode='42501'; end if;

  delete from invitations
   where tenant_id = v_tenant and lower(email) = v_email and accepted_at is null;

  insert into invitations (tenant_id, email, role, invited_by)
  values (v_tenant, v_email, p_role, auth.uid())
  returning id, token into v_id, v_token;

  return jsonb_build_object('ok', true, 'id', v_id, 'email', v_email,
                            'role', p_role, 'token', v_token,
                            'expires_in_days', 7);
end $$;

create or replace function public.wl_revoke_invite(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_require_role(array['owner', 'admin']);
  v_hit int;
begin
  -- Serialize team changes for this tenant and recheck the actor after waiting.
  perform 1 from public.tenants where id=v_tenant for update;
  if not found or public.wl_require_role(array['owner', 'admin']) is distinct from v_tenant then
    raise exception 'team access changed' using errcode='42501';
  end if;
  if public.wl_my_role() <> 'owner' and exists (
    select 1 from public.invitations where tenant_id=v_tenant and id=p_id and accepted_at is null and role='owner'
  ) then raise exception 'only an owner can revoke an owner invitation' using errcode='42501'; end if;
  delete from invitations
   where id = p_id and tenant_id = v_tenant and accepted_at is null;
  get diagnostics v_hit = row_count;
  return jsonb_build_object('ok', v_hit > 0);
end $$;

create or replace function public.wl_accept_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv   invitations%rowtype;
  v_email text;
begin
  if auth.uid() is null then
    raise exception 'sign in first, then open the invitation link';
  end if;

  select * into v_inv from invitations
   where token = btrim(p_token) and accepted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'note',
      'that invitation is not valid, or it has already been used');
  end if;
  -- Recheck after acquiring the same tenant lock as creation/revocation.
  perform 1 from public.tenants where id=v_inv.tenant_id for update;
  select * into v_inv from public.invitations where id=v_inv.id and token=btrim(p_token) and accepted_at is null for update;
  if not found then return jsonb_build_object('ok',false,'note','that invitation is no longer valid'); end if;
  if v_inv.expires_at < now() then
    return jsonb_build_object('ok', false, 'note',
      'that invitation has expired; ask for a new one');
  end if;

  -- The token is not sufficient on its own. Whoever accepts must already
  -- be signed in as the address that was invited, so a leaked link
  -- cannot be redeemed by a stranger.
  select lower(email) into v_email from auth.users where id = auth.uid();
  if v_email is distinct from lower(v_inv.email) then
    return jsonb_build_object('ok', false, 'note',
      'this invitation was sent to a different email address');
  end if;

  if exists (select 1 from memberships where user_id = auth.uid()) then
    return jsonb_build_object('ok', false, 'note',
      'this account already belongs to a team');
  end if;

  insert into memberships (user_id, tenant_id, role)
  values (auth.uid(), v_inv.tenant_id, v_inv.role);

  update invitations
     set accepted_at = now(), accepted_by = auth.uid()
   where id = v_inv.id;

  return jsonb_build_object('ok', true, 'tenant_id', v_inv.tenant_id,
                            'role', v_inv.role);
end $$;

create or replace function public.wl_set_member_role(
  p_user_id uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_require_role(array['owner']);
  v_owners int;
begin
  -- Serialize team changes for this tenant and recheck the actor after waiting.
  perform 1 from public.tenants where id=v_tenant for update;
  if not found or public.wl_require_role(array['owner']) is distinct from v_tenant then
    raise exception 'team access changed' using errcode='42501';
  end if;
  if p_role is null or p_role not in ('owner', 'admin', 'viewer') then
    raise exception 'role must be owner, admin or viewer';
  end if;
  -- Never leave an account with nobody who can administer it.
  if not exists(select 1 from public.memberships where tenant_id=v_tenant and user_id=p_user_id) then return jsonb_build_object('ok',false); end if;
  if p_role <> 'owner' and exists(select 1 from public.memberships where tenant_id=v_tenant and user_id=p_user_id and role='owner') then
    select count(*) into v_owners from memberships
     where tenant_id = v_tenant and role = 'owner' and user_id <> p_user_id;
    if v_owners = 0 then
      raise exception 'that is the last owner; promote someone else first';
    end if;
  end if;
  update memberships set role = p_role
   where tenant_id = v_tenant and user_id = p_user_id;
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.wl_remove_member(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_require_role(array['owner', 'admin']);
  v_role   text;
  v_owners int;
begin
  -- Serialize team changes for this tenant and recheck the actor after waiting.
  perform 1 from public.tenants where id=v_tenant for update;
  if not found or public.wl_require_role(array['owner', 'admin']) is distinct from v_tenant then
    raise exception 'team access changed' using errcode='42501';
  end if;
  select role into v_role from memberships
   where tenant_id = v_tenant and user_id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'note', 'not a member');
  end if;
  if p_user_id = auth.uid() then
    raise exception 'you cannot remove yourself';
  end if;
  if v_role = 'owner' then
    if wl_my_role() <> 'owner' then
      raise exception 'only an owner can remove another owner';
    end if;
    select count(*) into v_owners from memberships
     where tenant_id = v_tenant and role = 'owner' and user_id <> p_user_id;
    if v_owners = 0 then
      raise exception 'that is the last owner';
    end if;
  end if;
  delete from memberships where tenant_id = v_tenant and user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

-- These authenticated customer endpoints must not inherit anonymous execution.
REVOKE EXECUTE ON FUNCTION public.wl_invite_member(text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wl_invite_member(text,text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.wl_revoke_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wl_revoke_invite(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.wl_accept_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wl_accept_invite(text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.wl_set_member_role(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wl_set_member_role(uuid,text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.wl_remove_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wl_remove_member(uuid) TO authenticated;
