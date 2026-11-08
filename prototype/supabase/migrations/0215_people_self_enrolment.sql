-- 0215 — People module: staff add themselves through an invite link (client request, 8 Nov 2026).
--
-- An owner or admin creates an invite link for a site (People page). They send it to their staff
-- (WhatsApp, email). Each person opens it on their phone, enters their name (and optionally employee
-- ID and phone), adds face photos and gives their consent by ticking the consent statement and
-- typing their name. The submission lands in THAT tenant's people list as "waiting for approval":
-- inactive, so nobody is recognised until the owner approves. Their photos are checked for a clear
-- face meanwhile, so the owner sees which photos work before approving. Rejecting deletes the person
-- with their photos and face data.
--
-- The link is the only key: 64 hex characters from two random UUIDs (244 random bits), expires
-- (1-60 days), can be revoked, and is limited (30 submissions per 10 minutes, 300 in all). The two
-- public functions (anon) are wl_people_invite_info and wl_people_invite_submit; everything else is
-- owner/admin.

create table if not exists public.people_invites (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  token text not null unique check (token ~ '^[0-9a-f]{64}$'),
  role text not null default 'staff' check (role in ('staff','regular_visitor')),
  label text check (label is null or length(label) <= 80),
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists people_invites_site_idx on public.people_invites (site_id, created_at desc);
alter table public.people_invites enable row level security;
revoke all on table public.people_invites from public, anon, authenticated;

alter table public.people add column if not exists enrol_status text not null default 'approved'
  check (enrol_status in ('approved','pending'));
alter table public.people add column if not exists invite_id uuid references public.people_invites(id) on delete set null;
alter table public.people add column if not exists phone text check (phone is null or length(phone) <= 30);
create index if not exists people_pending_idx on public.people (tenant_id) where enrol_status = 'pending';

-- ---------------------------------------------------------------------------------------------
-- Owner / admin: invite links
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_create_people_invite(p_site_id uuid, p_role text default 'staff',
                                                          p_days int default 14, p_label text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_row people_invites;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  if not exists (select 1 from site_people_settings where site_id = p_site_id and enabled) then
    raise exception 'turn on people recognition for this site first' using errcode = '22023';
  end if;
  if coalesce(p_role, 'staff') not in ('staff','regular_visitor') then raise exception 'choose staff or regular visitor' using errcode = '22023'; end if;
  insert into people_invites (tenant_id, site_id, token, role, label, created_by, expires_at)
  values (v_tenant, p_site_id, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
          coalesce(p_role, 'staff'), nullif(left(btrim(coalesce(p_label, '')), 80), ''), auth.uid(),
          now() + make_interval(days => greatest(1, least(coalesce(p_days, 14), 60))))
  returning * into v_row;
  insert into people_audit (tenant_id, actor, action, detail)
  values (v_tenant, auth.uid(), 'create_invite', jsonb_build_object('invite_id', v_row.id, 'site_id', p_site_id, 'role', v_row.role));
  return jsonb_build_object('id', v_row.id, 'token', v_row.token, 'role', v_row.role, 'label', v_row.label, 'expires_at', v_row.expires_at);
end $$;

create or replace function public.wl_my_people_invites(p_site_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'token', i.token, 'role', i.role, 'label', i.label, 'created_at', i.created_at,
             'expires_at', i.expires_at, 'revoked', i.revoked_at is not null,
             'active', i.revoked_at is null and i.expires_at > now(),
             'submitted', (select count(*) from people p where p.invite_id = i.id),
             'waiting', (select count(*) from people p where p.invite_id = i.id and p.enrol_status = 'pending'))
           order by i.created_at desc)
      from people_invites i where i.site_id = p_site_id and i.tenant_id = v_tenant
       and (i.revoked_at is null or i.revoked_at > now() - interval '7 days')
       and i.expires_at > now() - interval '7 days'), '[]'::jsonb);
end $$;

create or replace function public.wl_revoke_people_invite(p_invite_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  update people_invites set revoked_at = now() where id = p_invite_id and tenant_id = v_tenant and revoked_at is null;
  if not found then raise exception 'invite not found' using errcode = '42704'; end if;
  insert into people_audit (tenant_id, actor, action, detail) values (v_tenant, auth.uid(), 'revoke_invite', jsonb_build_object('invite_id', p_invite_id));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Public (anyone with the link)
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_people_invite_info(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare i people_invites;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('valid', false, 'reason', 'unknown'); end if;
  select * into i from people_invites where token = p_token;
  if i.id is null then return jsonb_build_object('valid', false, 'reason', 'unknown'); end if;
  if i.revoked_at is not null then return jsonb_build_object('valid', false, 'reason', 'revoked'); end if;
  if i.expires_at <= now() then return jsonb_build_object('valid', false, 'reason', 'expired'); end if;
  if not exists (select 1 from site_people_settings where site_id = i.site_id and enabled) then
    return jsonb_build_object('valid', false, 'reason', 'closed');
  end if;
  return jsonb_build_object('valid', true, 'company', (select name from tenants where id = i.tenant_id),
                            'site', (select name from sites where id = i.site_id), 'role', i.role, 'expires_at', i.expires_at);
end $$;

create or replace function public.wl_people_invite_submit(
  p_token text, p_name text, p_photos text[], p_consent boolean, p_signed_name text,
  p_employee_ref text default null, p_phone text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare i people_invites; v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'); v_id uuid; v_img bytea; v_b64 text; v_type text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception 'this link is not valid' using errcode = '22023'; end if;
  select * into i from people_invites where token = p_token for update;
  if i.id is null or i.revoked_at is not null or i.expires_at <= now()
     or not exists (select 1 from site_people_settings where site_id = i.site_id and enabled) then
    raise exception 'this link is no longer open; ask for a new one' using errcode = '22023';
  end if;
  if length(v_name) < 2 or length(v_name) > 80 then raise exception 'enter your full name' using errcode = '22023'; end if;
  if not coalesce(p_consent, false) then raise exception 'tick the consent statement to continue' using errcode = '22023'; end if;
  if lower(regexp_replace(btrim(coalesce(p_signed_name, '')), '\s+', ' ', 'g')) <> lower(regexp_replace(v_name, '\s+', ' ', 'g')) then
    raise exception 'type your full name exactly as above to sign' using errcode = '22023';
  end if;
  if p_photos is null or cardinality(p_photos) < 1 then raise exception 'add at least one photo of your face' using errcode = '22023'; end if;
  if cardinality(p_photos) > 5 then raise exception 'add at most 5 photos' using errcode = '22023'; end if;
  if (select count(*) from people where invite_id = i.id and created_at > now() - interval '10 minutes') >= 30
     or (select count(*) from people where invite_id = i.id) >= 300 then
    raise exception 'too many submissions on this link; try again later' using errcode = '22023';
  end if;
  if exists (select 1 from people where invite_id = i.id and enrol_status = 'pending' and lower(display_name) = lower(v_name)) then
    raise exception 'your details were already sent and are waiting for approval' using errcode = '22023';
  end if;

  insert into people (tenant_id, display_name, role, employee_ref, phone, site_ids, work_camera_ids,
                      consent_recorded_at, consent_recorded_by, consent_note, active, enrol_status, invite_id, created_by)
  values (i.tenant_id, v_name, i.role, nullif(left(btrim(coalesce(p_employee_ref, '')), 40), ''),
          nullif(left(btrim(coalesce(p_phone, '')), 30), ''), array[i.site_id], '{}',
          now(), null, left('Consent given by the person on the invite link, signed "' || v_name || '"', 300),
          false, 'pending', i.id, null)
  returning id into v_id;

  foreach v_b64 in array p_photos loop
    begin
      v_img := decode(regexp_replace(coalesce(v_b64, ''), '^data:[^,]*,', ''), 'base64');
    exception when others then
      raise exception 'a photo could not be read; choose another' using errcode = '22023';
    end;
    v_type := case when substring(v_img from 1 for 3) = '\xffd8ff'::bytea then 'image/jpeg'
                   when substring(v_img from 1 for 8) = '\x89504e470d0a1a0a'::bytea then 'image/png' end;
    if v_type is null then raise exception 'photos must be JPEG or PNG' using errcode = '22023'; end if;
    if length(v_img) > 3145728 then raise exception 'a photo is larger than 3 MB' using errcode = '22023'; end if;
    insert into person_photos (tenant_id, person_id, image, bytes, content_type, source)
    values (i.tenant_id, v_id, v_img, length(v_img), v_type, 'upload');
  end loop;

  insert into people_audit (tenant_id, actor, action, person_id, detail)
  values (i.tenant_id, null, 'self_enrol', v_id, jsonb_build_object('invite_id', i.id, 'photos', cardinality(p_photos)));
  return jsonb_build_object('ok', true, 'name', v_name, 'company', (select name from tenants where id = i.tenant_id));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Owner / admin: review what staff sent
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_person_photos(p_person_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  if not exists (select 1 from people where id = p_person_id and tenant_id = v_tenant) then
    raise exception 'person not found' using errcode = '42704';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'status', f.status, 'content_type', f.content_type,
                                                       'image_b64', encode(f.image, 'base64')) order by f.id)
                     from (select * from person_photos where person_id = p_person_id order by id limit 8) f), '[]'::jsonb);
end $$;

create or replace function public.wl_review_self_enrolment(p_person_id uuid, p_approve boolean, p_work_camera_ids uuid[] default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); p people;
begin
  select * into p from people where id = p_person_id and tenant_id = v_tenant and enrol_status = 'pending' for update;
  if p.id is null then raise exception 'nothing waiting for approval' using errcode = '42704'; end if;
  if exists (select 1 from unnest(coalesce(p_work_camera_ids, '{}')) c left join cameras x on x.id = c where x.tenant_id is distinct from v_tenant) then
    raise exception 'camera not in your account' using errcode = '42501';
  end if;
  if coalesce(p_approve, false) then
    update people set active = true, enrol_status = 'approved', work_camera_ids = coalesce(p_work_camera_ids, work_camera_ids)
     where id = p.id;
    insert into people_audit (tenant_id, actor, action, person_id) values (v_tenant, auth.uid(), 'approve_self_enrol', p.id);
  else
    insert into people_audit (tenant_id, actor, action, person_id, detail)
    values (v_tenant, auth.uid(), 'reject_self_enrol', p.id, jsonb_build_object('name', p.display_name));
    delete from people where id = p.id;
  end if;
end $$;

-- The people list says who is waiting for approval, and how they were added.
create or replace function public.wl_my_people(p_site_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  if p_site_id is not null and public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'name', p.display_name, 'role', p.role, 'employee_ref', p.employee_ref, 'active', p.active,
             'enrol_status', p.enrol_status, 'self_enrolled', p.invite_id is not null, 'phone', p.phone,
             'site_ids', p.site_ids, 'work_camera_ids', p.work_camera_ids, 'consent_recorded_at', p.consent_recorded_at,
             'created_at', p.created_at,
             'photos', (select count(*) from person_photos f where f.person_id = p.id),
             'photos_enrolled', (select count(*) from person_photos f where f.person_id = p.id and f.status = 'enrolled'),
             'photos_problem', (select count(*) from person_photos f where f.person_id = p.id and f.status in ('no_face','many_faces','too_small','failed')),
             'photos_checking', (select count(*) from person_photos f where f.person_id = p.id and f.status = 'pending'),
             'templates', (select count(*) from person_face_templates t where t.person_id = p.id),
             'last_seen', (select max(s.seen_at) from face_sightings s where s.person_id = p.id and s.status = 'match'
                            and (p_site_id is null or s.site_id = p_site_id)))
           order by p.display_name)
      from people p
     where p.tenant_id = v_tenant and (p_site_id is null or p.site_ids is null or p_site_id = any(p.site_ids))), '[]'::jsonb);
end $$;

do $$
declare f text;
begin
  foreach f in array array['wl_create_people_invite(uuid,text,int,text)','wl_my_people_invites(uuid)','wl_revoke_people_invite(uuid)',
                           'wl_my_person_photos(uuid)','wl_review_self_enrolment(uuid,boolean,uuid[])'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['wl_people_invite_info(text)','wl_people_invite_submit(text,text,text[],boolean,text,text,text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
