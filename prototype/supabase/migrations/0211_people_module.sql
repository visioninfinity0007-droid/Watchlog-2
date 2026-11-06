-- 0211 — People module: identifying people, attendance, headcount, productivity (B1 + B3).
--
-- docs/design/2026-11-06-sharper-views-and-known-people.md, Part B. A product feature for every tenant,
-- switched on per site (off by default). The owner enrols people (name, role, photos, recorded consent);
-- the people-worker service on the WatchLog server finds faces in the site's camera views, compares
-- them with THAT tenant's enrolled people only, and writes face sightings: match (named), possible
-- (owner confirms) or visitor (anonymous; the visitor's face template is kept for the day only, to
-- count unique visitors). ChatGPT is never used to identify anyone.
--
-- Tables (RLS on, no direct grants; owners/admins use the wl_* functions, the worker the
-- wl_people_worker_* functions as service_role):
--   site_people_settings  per-site switch and match thresholds
--   people                enrolled people, consent record, work-area cameras
--   person_photos         enrolment photos (deleted with the person)
--   person_face_templates face templates (128 numbers, SFace) per person
--   face_sightings        each face seen: when, where, who (or visitor), how sure
--   visitor_face_templates anonymous same-day visitor templates (purged daily)
--   people_worker_cursor  last camera view the worker read per site
--   people_audit          enrol / remove / correct / switch, who and when
-- Figures (B3), owner/admin only: wl_my_attendance, wl_my_headcount, wl_my_people_productivity.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table if not exists public.site_people_settings (
  site_id uuid primary key references public.sites(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  enabled boolean not null default false,
  match_threshold real not null default 0.42 check (match_threshold between 0.2 and 0.9),
  possible_threshold real not null default 0.33 check (possible_threshold between 0.1 and 0.9),
  min_face_px int not null default 40 check (min_face_px between 16 and 400),
  signage_confirmed boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (possible_threshold <= match_threshold)
);

create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  role text not null default 'staff' check (role in ('staff','regular_visitor')),
  employee_ref text check (employee_ref is null or length(employee_ref) <= 40),
  site_ids uuid[],                         -- null = every site of the tenant
  work_camera_ids uuid[] not null default '{}',
  consent_recorded_at timestamptz not null,
  consent_recorded_by uuid,
  consent_note text check (consent_note is null or length(consent_note) <= 300),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid
);
create index if not exists people_tenant_idx on public.people (tenant_id) where active;

create table if not exists public.person_photos (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  image bytea not null,
  bytes int not null check (bytes > 0 and bytes <= 3145728),
  content_type text not null default 'image/jpeg' check (content_type in ('image/jpeg','image/png')),
  source text not null default 'upload' check (source in ('upload','camera')),
  status text not null default 'pending' check (status in ('pending','enrolled','no_face','many_faces','too_small','failed')),
  detail text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists person_photos_pending_idx on public.person_photos (id) where status = 'pending';

create table if not exists public.person_face_templates (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  photo_id bigint references public.person_photos(id) on delete cascade,
  sighting_id bigint,
  embedding real[] not null check (cardinality(embedding) = 128),
  model text not null default 'sface_2021dec',
  created_at timestamptz not null default now()
);
create index if not exists person_face_templates_tenant_idx on public.person_face_templates (tenant_id);

create table if not exists public.face_sightings (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  camera_id uuid references public.cameras(id) on delete set null,
  snapshot_id bigint,
  seen_at timestamptz not null,
  person_id uuid references public.people(id) on delete cascade,
  status text not null check (status in ('match','possible','visitor')),
  similarity real,
  face_box int[] check (face_box is null or cardinality(face_box) = 4),
  face_px int,
  visitor_key text,
  embedding real[] check (embedding is null or cardinality(embedding) = 128),
  confirmed_by uuid,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  check (status = 'visitor' or person_id is not null)
);
create index if not exists face_sightings_site_time_idx on public.face_sightings (site_id, seen_at);
create index if not exists face_sightings_person_time_idx on public.face_sightings (person_id, seen_at) where person_id is not null;

create table if not exists public.visitor_face_templates (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  day date not null,
  visitor_key text not null,
  embedding real[] not null check (cardinality(embedding) = 128),
  created_at timestamptz not null default now()
);
create index if not exists visitor_face_templates_site_day_idx on public.visitor_face_templates (site_id, day);

create table if not exists public.people_worker_cursor (
  site_id uuid primary key references public.sites(id) on delete cascade,
  last_snapshot_id bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.people_audit (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  actor uuid,
  action text not null,
  person_id uuid,
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['site_people_settings','people','person_photos','person_face_templates',
                           'face_sightings','visitor_face_templates','people_worker_cursor','people_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_people_manager() returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_my_tenant();
begin
  if v_tenant is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if coalesce(public.wl_my_role(), '') not in ('owner','admin') then
    raise exception 'only an owner or admin can manage people' using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public.wl_people_manager() from public, anon;

-- Working minutes of a person's sightings in one day: sightings closer than p_gap minutes join.
create or replace function public.wl_people_segments(p_times timestamptz[], p_gap_minutes int default 60)
returns table(seg_start timestamptz, seg_end timestamptz)
language sql immutable as $$
  with t as (select x, lag(x) over (order by x) prev from unnest(p_times) x),
       g as (select x, sum(case when prev is null or x - prev > make_interval(mins => p_gap_minutes) then 1 else 0 end)
                         over (order by x) grp from t)
  select min(x), max(x) from g group by grp order by 1
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner / admin functions (B1)
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_people_settings(p_site_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_assert_my_site(p_site_id); s site_people_settings;
begin
  select * into s from site_people_settings where site_id = p_site_id;
  return jsonb_build_object('site_id', p_site_id, 'enabled', coalesce(s.enabled, false),
                            'signage_confirmed', coalesce(s.signage_confirmed, false),
                            'match_threshold', coalesce(s.match_threshold, 0.42),
                            'possible_threshold', coalesce(s.possible_threshold, 0.33));
end $$;

create or replace function public.wl_set_people_module(p_site_id uuid, p_enabled boolean, p_signage_confirmed boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized for this site' using errcode = '42501'; end if;
  if p_enabled and not coalesce(p_signage_confirmed, false) then
    raise exception 'confirm that people are told at the entrance before switching identification on' using errcode = '22023';
  end if;
  insert into site_people_settings (site_id, tenant_id, enabled, signage_confirmed, updated_at, updated_by)
  values (p_site_id, v_tenant, p_enabled, coalesce(p_signage_confirmed, false), now(), auth.uid())
  on conflict (site_id) do update set enabled = excluded.enabled, signage_confirmed = excluded.signage_confirmed or site_people_settings.signage_confirmed,
                                     updated_at = now(), updated_by = auth.uid();
  insert into people_audit (tenant_id, actor, action, detail) values (v_tenant, auth.uid(), case when p_enabled then 'module_on' else 'module_off' end, jsonb_build_object('site_id', p_site_id));
  return public.wl_my_people_settings(p_site_id);
end $$;

create or replace function public.wl_add_person(
  p_display_name text, p_role text default 'staff', p_employee_ref text default null,
  p_site_ids uuid[] default null, p_work_camera_ids uuid[] default '{}',
  p_consent boolean default false, p_consent_note text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_id uuid;
begin
  if not coalesce(p_consent, false) then
    raise exception 'record the person''s consent before adding them' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_site_ids, '{}')) s left join sites x on x.id = s where x.tenant_id is distinct from v_tenant)
     or exists (select 1 from unnest(coalesce(p_work_camera_ids, '{}')) c left join cameras x on x.id = c where x.tenant_id is distinct from v_tenant) then
    raise exception 'site or camera not in your account' using errcode = '42501';
  end if;
  insert into people (tenant_id, display_name, role, employee_ref, site_ids, work_camera_ids,
                      consent_recorded_at, consent_recorded_by, consent_note, created_by)
  values (v_tenant, btrim(p_display_name), coalesce(p_role, 'staff'), nullif(btrim(coalesce(p_employee_ref, '')), ''),
          p_site_ids, coalesce(p_work_camera_ids, '{}'), now(), auth.uid(), p_consent_note, auth.uid())
  returning id into v_id;
  insert into people_audit (tenant_id, actor, action, person_id) values (v_tenant, auth.uid(), 'enrol', v_id);
  return v_id;
end $$;

create or replace function public.wl_update_person(
  p_person_id uuid, p_display_name text default null, p_role text default null, p_employee_ref text default null,
  p_site_ids uuid[] default null, p_work_camera_ids uuid[] default null, p_active boolean default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  if exists (select 1 from unnest(coalesce(p_work_camera_ids, '{}')) c left join cameras x on x.id = c where x.tenant_id is distinct from v_tenant) then
    raise exception 'camera not in your account' using errcode = '42501';
  end if;
  update people set display_name = coalesce(nullif(btrim(p_display_name), ''), display_name),
                    role = coalesce(p_role, role), employee_ref = coalesce(p_employee_ref, employee_ref),
                    site_ids = coalesce(p_site_ids, site_ids), work_camera_ids = coalesce(p_work_camera_ids, work_camera_ids),
                    active = coalesce(p_active, active)
   where id = p_person_id and tenant_id = v_tenant;
  if not found then raise exception 'person not found' using errcode = '42704'; end if;
  insert into people_audit (tenant_id, actor, action, person_id) values (v_tenant, auth.uid(), 'update', p_person_id);
end $$;

create or replace function public.wl_add_person_photo(p_person_id uuid, p_image_b64 text, p_content_type text default 'image/jpeg')
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_img bytea; v_id bigint;
begin
  if not exists (select 1 from people where id = p_person_id and tenant_id = v_tenant) then
    raise exception 'person not found' using errcode = '42704';
  end if;
  v_img := decode(p_image_b64, 'base64');
  if length(v_img) = 0 or length(v_img) > 3145728 then raise exception 'photo must be under 3 MB' using errcode = '22023'; end if;
  if not (substring(v_img from 1 for 2) = '\xffd8'::bytea or substring(v_img from 1 for 4) = '\x89504e47'::bytea) then
    raise exception 'photo must be a JPEG or PNG' using errcode = '22023';
  end if;
  insert into person_photos (tenant_id, person_id, image, bytes, content_type)
  values (v_tenant, p_person_id, v_img, length(v_img), case when substring(v_img from 1 for 2) = '\xffd8'::bytea then 'image/jpeg' else 'image/png' end)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.wl_remove_person(p_person_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  delete from people where id = p_person_id and tenant_id = v_tenant;   -- photos, templates, sightings cascade
  if not found then raise exception 'person not found' using errcode = '42704'; end if;
  insert into people_audit (tenant_id, actor, action, person_id) values (v_tenant, auth.uid(), 'remove', p_person_id);
end $$;

create or replace function public.wl_my_people(p_site_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager();
begin
  if p_site_id is not null and public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'name', p.display_name, 'role', p.role, 'employee_ref', p.employee_ref, 'active', p.active,
             'site_ids', p.site_ids, 'work_camera_ids', p.work_camera_ids, 'consent_recorded_at', p.consent_recorded_at,
             'photos', (select count(*) from person_photos f where f.person_id = p.id),
             'photos_enrolled', (select count(*) from person_photos f where f.person_id = p.id and f.status = 'enrolled'),
             'photos_problem', (select count(*) from person_photos f where f.person_id = p.id and f.status in ('no_face','many_faces','too_small','failed')),
             'templates', (select count(*) from person_face_templates t where t.person_id = p.id),
             'last_seen', (select max(s.seen_at) from face_sightings s where s.person_id = p.id and s.status = 'match'
                            and (p_site_id is null or s.site_id = p_site_id)))
           order by p.display_name)
      from people p
     where p.tenant_id = v_tenant and (p_site_id is null or p.site_ids is null or p_site_id = any(p.site_ids))), '[]'::jsonb);
end $$;

create or replace function public.wl_my_face_sightings(p_site_id uuid, p_date date default null, p_status text default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'seen_at', s.seen_at, 'status', s.status, 'similarity', round(s.similarity::numeric, 2),
                                        'person_id', s.person_id, 'person', p.display_name,
                                        'camera', case when s.camera_id is not null then public.wl_camera_label(s.camera_id) end,
                                        'snapshot_id', s.snapshot_id, 'face_box', s.face_box, 'confirmed', s.confirmed_at is not null)
                     order by s.seen_at desc)
      from face_sightings s left join people p on p.id = s.person_id
     where s.site_id = p_site_id and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
       and (p_status is null or s.status = p_status)), '[]'::jsonb);
end $$;

-- Owner confirms or corrects a sighting. p_person_id null = "not on the list" (visitor).
-- A confirmed match adds the sighting's face template to the person (better recognition next time).
create or replace function public.wl_confirm_face_sighting(p_sighting_id bigint, p_person_id uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); s face_sightings;
begin
  select * into s from face_sightings where id = p_sighting_id and tenant_id = v_tenant for update;
  if s.id is null then raise exception 'sighting not found' using errcode = '42704'; end if;
  if p_person_id is not null and not exists (select 1 from people where id = p_person_id and tenant_id = v_tenant) then
    raise exception 'person not found' using errcode = '42704';
  end if;
  update face_sightings
     set person_id = p_person_id, status = case when p_person_id is null then 'visitor' else 'match' end,
         confirmed_by = auth.uid(), confirmed_at = now()
   where id = s.id;
  if p_person_id is not null and s.embedding is not null then
    insert into person_face_templates (tenant_id, person_id, sighting_id, embedding) values (v_tenant, p_person_id, s.id, s.embedding);
  end if;
  insert into people_audit (tenant_id, actor, action, person_id, detail)
  values (v_tenant, auth.uid(), 'confirm_sighting', p_person_id, jsonb_build_object('sighting_id', s.id, 'was', s.status, 'was_person', s.person_id));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Figures (B3): attendance, headcount, productivity. Owner / admin only.
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_attendance(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz;
        v_open time; v_close time; v_working boolean;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(s.timezone, ''), 'Asia/Karachi'), b.open_time, b.close_time,
         extract(isodow from coalesce(p_date, (now() at time zone coalesce(nullif(s.timezone, ''), 'Asia/Karachi'))::date))::int
           = any(coalesce(b.working_days, '{1,2,3,4,5}'))
    into v_tz, v_open, v_close, v_working
    from sites s left join site_business_context b on b.site_id = s.id where s.id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  return jsonb_build_object(
    'date', v_day, 'working_day', v_working,
    'open', to_char(v_open, 'HH24:MI'), 'close', to_char(v_close, 'HH24:MI'),
    'people', coalesce((
      select jsonb_agg(row order by row->>'name') from (
        select jsonb_build_object(
                 'person_id', p.id, 'name', p.display_name, 'role', p.role,
                 'present', x.first_seen is not null,
                 'arrived', to_char(x.first_seen at time zone v_tz, 'HH24:MI'),
                 'left', to_char(x.last_seen at time zone v_tz, 'HH24:MI'),
                 'minutes_on_site', x.minutes,
                 'late', v_working and v_open is not null and x.first_seen is not null
                         and (x.first_seen at time zone v_tz)::time > v_open + interval '15 minutes',
                 'left_early', v_working and v_close is not null and x.last_seen is not null
                         and (v_day < (now() at time zone v_tz)::date)
                         and (x.last_seen at time zone v_tz)::time < v_close - interval '15 minutes') row
          from people p
          left join lateral (
            select min(s.seen_at) first_seen, max(s.seen_at) last_seen,
                   (select coalesce(sum(round(extract(epoch from (g.seg_end - g.seg_start)) / 60))::int, 0)
                      from public.wl_people_segments(array_agg(s.seen_at)) g) minutes
              from face_sightings s
             where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
               and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day') x on true
         where p.tenant_id = v_tenant and p.active and p.role = 'staff'
           and (p.site_ids is null or p_site_id = any(p.site_ids))) q), '[]'::jsonb));
end $$;

create or replace function public.wl_my_headcount(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  return jsonb_build_object(
    'date', v_day,
    'staff_today', (select count(distinct s.person_id) from face_sightings s join people p on p.id = s.person_id
                     where s.site_id = p_site_id and s.status = 'match' and p.role = 'staff'
                       and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'visitors_today', (select count(distinct s.visitor_key) from face_sightings s
                        where s.site_id = p_site_id and s.status = 'visitor' and s.visitor_key is not null
                          and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day')
                      + (select count(distinct s.person_id) from face_sightings s join people p on p.id = s.person_id
                          where s.site_id = p_site_id and s.status = 'match' and p.role = 'regular_visitor'
                            and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'),
    'staff_on_site_now', (select count(*) from (
                            select s.person_id from face_sightings s join people p on p.id = s.person_id
                             where s.site_id = p_site_id and s.status = 'match' and p.role = 'staff'
                               and s.seen_at > now() - interval '60 minutes' group by 1) z),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object('hour', h, 'staff', staff, 'visitors', visitors) order by h)
        from (select extract(hour from s.seen_at at time zone v_tz)::int h,
                     count(distinct s.person_id) filter (where s.status = 'match') staff,
                     count(distinct s.visitor_key) filter (where s.status = 'visitor') visitors
                from face_sightings s
               where s.site_id = p_site_id and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
               group by 1) z), '[]'::jsonb));
end $$;

-- Productivity per person over a period: days present, hours on site, hours seen in their work area
-- (quarter-hours with a sighting at one of their work-area cameras), longest working-hours gap away
-- from the work area, after-hours minutes.
create or replace function public.wl_my_people_productivity(p_site_id uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_open time; v_close time; v_days int[];
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'choose a period of up to 62 days' using errcode = '22023'; end if;
  select coalesce(nullif(s.timezone, ''), 'Asia/Karachi'), b.open_time, b.close_time, coalesce(b.working_days, '{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_days from sites s left join site_business_context b on b.site_id = s.id where s.id = p_site_id;
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'working_days', (select count(*) from generate_series(p_from, p_to, interval '1 day') d where extract(isodow from d)::int = any(v_days)),
    'people', coalesce((
      select jsonb_agg(row order by row->>'name') from (
        select jsonb_build_object(
          'person_id', p.id, 'name', p.display_name,
          'days_present', (select count(distinct (s.seen_at at time zone v_tz)::date) from face_sightings s
                            where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
                              and (s.seen_at at time zone v_tz)::date between p_from and p_to),
          'hours_on_site', round((select coalesce(sum(extract(epoch from (g.seg_end - g.seg_start))), 0) / 3600.0
                                    from (select (s.seen_at at time zone v_tz)::date d, array_agg(s.seen_at) ts
                                            from face_sightings s
                                           where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
                                             and (s.seen_at at time zone v_tz)::date between p_from and p_to group by 1) days
                                    cross join lateral public.wl_people_segments(days.ts) g)::numeric, 1),
          'hours_in_work_area', round((select count(distinct date_trunc('hour', s.seen_at) + floor(extract(minute from s.seen_at) / 15) * interval '15 minutes') * 0.25
                                         from face_sightings s
                                        where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
                                          and s.camera_id = any(p.work_camera_ids)
                                          and (s.seen_at at time zone v_tz)::date between p_from and p_to)::numeric, 2),
          'work_area_set', cardinality(p.work_camera_ids) > 0,
          'after_hours_minutes', (select coalesce(sum(round(extract(epoch from (g.seg_end - g.seg_start)) / 60))::int, 0)
                                    from (select (s.seen_at at time zone v_tz)::date d, array_agg(s.seen_at) ts
                                            from face_sightings s
                                           where s.person_id = p.id and s.site_id = p_site_id and s.status = 'match'
                                             and (s.seen_at at time zone v_tz)::date between p_from and p_to
                                             and (v_open is null or not (extract(isodow from s.seen_at at time zone v_tz)::int = any(v_days)
                                                  and (s.seen_at at time zone v_tz)::time between v_open and v_close))
                                           group by 1) days
                                    cross join lateral public.wl_people_segments(days.ts) g)) row
          from people p
         where p.tenant_id = v_tenant and p.active and p.role = 'staff'
           and (p.site_ids is null or p_site_id = any(p.site_ids))) q), '[]'::jsonb));
end $$;

do $$
declare f text;
begin
  foreach f in array array['wl_my_people_settings(uuid)','wl_set_people_module(uuid,boolean,boolean)',
                           'wl_add_person(text,text,text,uuid[],uuid[],boolean,text)',
                           'wl_update_person(uuid,text,text,text,uuid[],uuid[],boolean)',
                           'wl_add_person_photo(uuid,text,text)','wl_remove_person(uuid)','wl_my_people(uuid)',
                           'wl_my_face_sightings(uuid,date,text)','wl_confirm_face_sighting(bigint,uuid)',
                           'wl_my_attendance(uuid,date)','wl_my_headcount(uuid,date)','wl_my_people_productivity(uuid,date,date)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- people-worker functions (service_role only)
-- ---------------------------------------------------------------------------------------------
-- Work for one pass: enrolment photos waiting, and new camera views from sites with the module on.
create or replace function public.wl_people_worker_jobs(p_photo_limit int default 10, p_view_limit int default 40)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'photos', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'tenant_id', f.tenant_id, 'person_id', f.person_id,
                                                            'image_b64', encode(f.image, 'base64')) order by f.id)
                          from (select * from person_photos where status = 'pending' order by id limit p_photo_limit) f), '[]'::jsonb),
    'views', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'tenant_id', v.tenant_id, 'site_id', v.site_id,
                                                           'camera_id', v.camera_id, 'captured_at', v.captured_at,
                                                           'image_b64', encode(v.image, 'base64'),
                                                           'match_threshold', v.match_threshold, 'possible_threshold', v.possible_threshold,
                                                           'min_face_px', v.min_face_px) order by v.id)
                         from (select sn.id, sn.tenant_id, sn.site_id, sn.camera_id, sn.captured_at, sn.image,
                                      st.match_threshold, st.possible_threshold, st.min_face_px
                                 from site_people_settings st
                                 join snapshots sn on sn.site_id = st.site_id
                                 left join people_worker_cursor cu on cu.site_id = st.site_id
                                where st.enabled and sn.id > coalesce(cu.last_snapshot_id, 0)
                                  and sn.captured_at > now() - interval '1 day'
                                order by sn.id limit p_view_limit) v), '[]'::jsonb))
$$;

create or replace function public.wl_people_worker_templates(p_tenant_id uuid, p_site_id uuid default null)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'people', coalesce((select jsonb_agg(jsonb_build_object('person_id', t.person_id, 'embedding', t.embedding))
                          from person_face_templates t join people p on p.id = t.person_id
                         where t.tenant_id = p_tenant_id and p.active
                           and (p_site_id is null or p.site_ids is null or p_site_id = any(p.site_ids))), '[]'::jsonb),
    'visitors', coalesce((select jsonb_agg(jsonb_build_object('visitor_key', v.visitor_key, 'embedding', v.embedding))
                            from visitor_face_templates v
                           where v.tenant_id = p_tenant_id and v.site_id = p_site_id
                             and v.day = (now() at time zone coalesce((select nullif(timezone, '') from sites where id = p_site_id), 'Asia/Karachi'))::date), '[]'::jsonb))
$$;

create or replace function public.wl_people_worker_save_photo(p_photo_id bigint, p_status text, p_detail text default null, p_embedding real[] default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare f person_photos;
begin
  select * into f from person_photos where id = p_photo_id for update;
  if f.id is null then return; end if;
  update person_photos set status = p_status, detail = left(p_detail, 200), processed_at = now() where id = f.id;
  if p_status = 'enrolled' and p_embedding is not null then
    insert into person_face_templates (tenant_id, person_id, photo_id, embedding) values (f.tenant_id, f.person_id, f.id, p_embedding);
  end if;
end $$;

-- One camera view's faces. p_faces: [{status, person_id?, similarity, face_box, face_px, visitor_key?, embedding,
-- new_visitor?}]. Advances the site's cursor to p_snapshot_id.
create or replace function public.wl_people_worker_save_view(p_snapshot_id bigint, p_faces jsonb)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare v snapshots; f jsonb; n int := 0; v_tz text; v_emb real[];
begin
  select * into v from snapshots where id = p_snapshot_id;
  if v.id is null then return 0; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = v.site_id;
  for f in select * from jsonb_array_elements(coalesce(p_faces, '[]'::jsonb)) loop
    v_emb := case when jsonb_typeof(f->'embedding') = 'array' then array(select (x)::real from jsonb_array_elements_text(f->'embedding') x) end;
    if (f->>'status') = 'match' or (f->>'status') = 'possible' then
      if not exists (select 1 from people where id = (f->>'person_id')::uuid and tenant_id = v.tenant_id) then continue; end if;
    end if;
    insert into face_sightings (tenant_id, site_id, camera_id, snapshot_id, seen_at, person_id, status, similarity,
                                face_box, face_px, visitor_key, embedding)
    values (v.tenant_id, v.site_id, v.camera_id, v.id, v.captured_at,
            case when (f->>'status') in ('match','possible') then (f->>'person_id')::uuid end,
            f->>'status', (f->>'similarity')::real,
            case when jsonb_typeof(f->'face_box') = 'array' then array(select (x)::int from jsonb_array_elements_text(f->'face_box') x) end,
            (f->>'face_px')::int, f->>'visitor_key', v_emb);
    if (f->>'status') = 'visitor' and coalesce((f->>'new_visitor')::boolean, false) and v_emb is not null then
      insert into visitor_face_templates (tenant_id, site_id, day, visitor_key, embedding)
      values (v.tenant_id, v.site_id, (v.captured_at at time zone v_tz)::date, f->>'visitor_key', v_emb);
    end if;
    n := n + 1;
  end loop;
  insert into people_worker_cursor (site_id, last_snapshot_id, updated_at) values (v.site_id, v.id, now())
  on conflict (site_id) do update set last_snapshot_id = greatest(people_worker_cursor.last_snapshot_id, excluded.last_snapshot_id), updated_at = now();
  return n;
end $$;

-- Daily: anonymous visitor face templates live for their day only; visitor sightings keep no face data.
create or replace function public.wl_people_purge_visitors() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a int; b int;
begin
  delete from visitor_face_templates where day < (now() at time zone 'Asia/Karachi')::date - 1;
  get diagnostics a = row_count;
  update face_sightings set embedding = null where status = 'visitor' and embedding is not null and seen_at < now() - interval '1 day';
  get diagnostics b = row_count;
  return jsonb_build_object('visitor_templates_deleted', a, 'visitor_sightings_cleared', b);
end $$;

do $$
declare f text;
begin
  foreach f in array array['wl_people_worker_jobs(int,int)','wl_people_worker_templates(uuid,uuid)',
                           'wl_people_worker_save_photo(bigint,text,text,real[])','wl_people_worker_save_view(bigint,jsonb)',
                           'wl_people_purge_visitors()','wl_people_segments(timestamptz[],int)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('watchlog-people-purge-visitors', '17 * * * *', 'select public.wl_people_purge_visitors()');
  end if;
end $$;
