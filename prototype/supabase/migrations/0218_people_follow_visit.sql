-- 0218 — People module: follow the visit.
--
-- Ceiling cameras rarely give a clear face; most faces are 20–40 px and turned. One clear (or
-- owner-confirmed) face can now name the rest of that stay, and several small faces together can
-- name a stay when their averaged face matches one enrolled person. The decisions are made in the
-- people worker (people_logic.name_visits, unit-tested); this migration stores and serves its data:
--
--   * face_glimpses — small/turned faces the worker saw but never names one by one. Worker-only
--     (no client access). A glimpse is deleted when it is named, and unnamed glimpses are deleted
--     after a day (they belong to people nobody named: kept no longer than visitors' face data).
--   * face_sightings.basis — how a name was reached: 'face' (the face alone, as before),
--     'followed' (continues a named sighting on the same camera: same place, same clothes, close in
--     time) or 'visit' (the averaged face of a whole stay). followed_from points to the sighting it
--     continued. clothes is a colour signature of the clothing below the face (worker-computed).
--   * Owners see the basis in their sightings and in "Check names", so followed names are checked
--     like any other name (the 0213 accuracy gate counts them).

alter table public.face_sightings
  add column if not exists basis text not null default 'face',
  add column if not exists followed_from bigint references public.face_sightings(id) on delete set null,
  add column if not exists clothes real[],
  add column if not exists det_score real;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'face_sightings_basis_check') then
    alter table public.face_sightings add constraint face_sightings_basis_check
      check (basis in ('face','followed','visit'));   -- kept when an owner later corrects the name
  end if;
  if not exists (select 1 from pg_constraint where conname = 'face_sightings_clothes_check') then
    alter table public.face_sightings add constraint face_sightings_clothes_check
      check (clothes is null or cardinality(clothes) = 72);
  end if;
end $$;
create index if not exists face_sightings_camera_time_idx on public.face_sightings (camera_id, seen_at) where status = 'match';

create table if not exists public.face_glimpses (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  camera_id uuid not null references public.cameras(id) on delete cascade,
  snapshot_id bigint,
  seen_at timestamptz not null,
  face_box int[] not null check (cardinality(face_box) = 4),
  face_px int,
  det_score real,
  embedding real[] check (embedding is null or cardinality(embedding) = 128),
  clothes real[] check (clothes is null or cardinality(clothes) = 72),
  created_at timestamptz not null default now()
);
create index if not exists face_glimpses_camera_time_idx on public.face_glimpses (camera_id, seen_at);
create index if not exists face_glimpses_created_idx on public.face_glimpses (created_at);
alter table public.face_glimpses enable row level security;
revoke all on table public.face_glimpses from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Worker functions (service_role only)
-- ---------------------------------------------------------------------------------------------
-- 0211 save_view, plus: rows with status 'glimpse' go to face_glimpses; clothes and det_score kept.
create or replace function public.wl_people_worker_save_view(p_snapshot_id bigint, p_faces jsonb)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare v snapshots; f jsonb; n int := 0; v_tz text; v_emb real[]; v_clothes real[]; v_box int[];
begin
  select * into v from snapshots where id = p_snapshot_id;
  if v.id is null then return 0; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = v.site_id;
  for f in select * from jsonb_array_elements(coalesce(p_faces, '[]'::jsonb)) loop
    v_emb := case when jsonb_typeof(f->'embedding') = 'array' then array(select (x)::real from jsonb_array_elements_text(f->'embedding') x) end;
    v_clothes := case when jsonb_typeof(f->'clothes') = 'array' then array(select (x)::real from jsonb_array_elements_text(f->'clothes') x) end;
    v_box := case when jsonb_typeof(f->'face_box') = 'array' then array(select (x)::int from jsonb_array_elements_text(f->'face_box') x) end;
    if (f->>'status') = 'glimpse' then
      if v.camera_id is null or v_box is null then continue; end if;
      insert into face_glimpses (tenant_id, site_id, camera_id, snapshot_id, seen_at, face_box, face_px, det_score, embedding, clothes)
      values (v.tenant_id, v.site_id, v.camera_id, v.id, v.captured_at, v_box, (f->>'face_px')::int,
              (f->>'det_score')::real, v_emb, v_clothes);
      n := n + 1;
      continue;
    end if;
    if (f->>'status') = 'match' or (f->>'status') = 'possible' then
      if not exists (select 1 from people where id = (f->>'person_id')::uuid and tenant_id = v.tenant_id) then continue; end if;
    end if;
    insert into face_sightings (tenant_id, site_id, camera_id, snapshot_id, seen_at, person_id, status, similarity,
                                face_box, face_px, visitor_key, embedding, clothes, det_score)
    values (v.tenant_id, v.site_id, v.camera_id, v.id, v.captured_at,
            case when (f->>'status') in ('match','possible') then (f->>'person_id')::uuid end,
            f->>'status', (f->>'similarity')::real, v_box, (f->>'face_px')::int, f->>'visitor_key', v_emb,
            v_clothes, (f->>'det_score')::real);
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

-- Everything the worker needs to decide visits on one camera around one moment: named sightings
-- and open glimpses within p_hours either side.
create or replace function public.wl_people_worker_visit_window(p_camera_id uuid, p_at timestamptz, p_hours int default 3)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'named', coalesce((select jsonb_agg(jsonb_build_object(
                         'id', s.id, 'person_id', s.person_id, 't', extract(epoch from s.seen_at),
                         'face_box', s.face_box, 'clothes', s.clothes, 'snapshot_id', s.snapshot_id,
                         'embedding', s.embedding) order by s.seen_at)
                         from face_sightings s join people p on p.id = s.person_id and p.active
                        where s.camera_id = p_camera_id and s.status = 'match' and s.face_box is not null
                          and s.seen_at between p_at - make_interval(hours => p_hours) and p_at + make_interval(hours => p_hours)), '[]'::jsonb),
    'glimpses', coalesce((select jsonb_agg(jsonb_build_object(
                            'id', g.id, 't', extract(epoch from g.seen_at), 'face_box', g.face_box,
                            'clothes', g.clothes, 'embedding', g.embedding) order by g.seen_at)
                            from face_glimpses g
                           where g.camera_id = p_camera_id
                             and g.seen_at between p_at - make_interval(hours => p_hours) and p_at + make_interval(hours => p_hours)), '[]'::jsonb))
$$;

-- A camera view for the worker, to work out the clothes of a named sighting saved without them.
create or replace function public.wl_people_worker_view_image(p_snapshot_id bigint)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select encode(image, 'base64') from snapshots where id = p_snapshot_id and image is not null
$$;

create or replace function public.wl_people_worker_set_clothes(p_sighting_id bigint, p_clothes real[])
returns void language sql security definer set search_path = public, pg_temp as $$
  update face_sightings set clothes = p_clothes
   where id = p_sighting_id and clothes is null and cardinality(p_clothes) = 72
$$;

-- Name glimpses: p_items = [{glimpse_id, person_id, basis ('followed'|'visit'), anchor_id, similarity}].
-- Each becomes a named sighting and the glimpse is deleted. A person must belong to the glimpse's
-- tenant and be active; a followed anchor must be a named sighting of that person on that camera.
create or replace function public.wl_people_worker_save_visits(p_items jsonb)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare it jsonb; g face_glimpses; v_person uuid; v_anchor bigint; n int := 0;
begin
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    select * into g from face_glimpses where id = (it->>'glimpse_id')::bigint for update;
    if g.id is null then continue; end if;
    v_person := (it->>'person_id')::uuid;
    if not exists (select 1 from people where id = v_person and tenant_id = g.tenant_id and active) then continue; end if;
    if (it->>'basis') not in ('followed','visit') then continue; end if;
    v_anchor := nullif(it->>'anchor_id', '')::bigint;
    if (it->>'basis') = 'followed' and not exists (
         select 1 from face_sightings a where a.id = v_anchor and a.person_id = v_person
            and a.status = 'match' and a.camera_id = g.camera_id) then
      continue;
    end if;
    insert into face_sightings (tenant_id, site_id, camera_id, snapshot_id, seen_at, person_id, status, similarity,
                                face_box, face_px, embedding, clothes, det_score, basis, followed_from)
    values (g.tenant_id, g.site_id, g.camera_id, g.snapshot_id, g.seen_at, v_person, 'match', (it->>'similarity')::real,
            g.face_box, g.face_px, g.embedding, g.clothes, g.det_score, it->>'basis',
            case when (it->>'basis') = 'followed' then v_anchor end);
    delete from face_glimpses where id = g.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- 0211 purge, plus: unnamed glimpses are deleted after a day.
create or replace function public.wl_people_purge_visitors() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a int; b int; c int;
begin
  delete from visitor_face_templates where day < (now() at time zone 'Asia/Karachi')::date - 1;
  get diagnostics a = row_count;
  update face_sightings set embedding = null where status = 'visitor' and embedding is not null and seen_at < now() - interval '1 day';
  get diagnostics b = row_count;
  delete from face_glimpses where created_at < now() - interval '1 day';
  get diagnostics c = row_count;
  return jsonb_build_object('visitor_templates_deleted', a, 'visitor_sightings_cleared', b, 'glimpses_deleted', c);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Owners see how each name was reached
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_people_check_row(p_sighting_id bigint)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', s.id, 'seen_at', s.seen_at, 'status', s.status, 'person_id', s.person_id,
                            'person', (select display_name from people where id = s.person_id),
                            'camera', case when s.camera_id is not null then public.wl_camera_label(s.camera_id) end,
                            'basis', s.basis,
                            'has_view', s.snapshot_id is not null
                                        and not exists (select 1 from cameras c where c.id = s.camera_id and coalesce(c.image_review_excluded, false)))
    from face_sightings s where s.id = p_sighting_id
$$;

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
                                        'snapshot_id', s.snapshot_id, 'face_box', s.face_box, 'confirmed', s.confirmed_at is not null,
                                        'basis', s.basis)
                     order by s.seen_at desc)
      from face_sightings s left join people p on p.id = s.person_id
     where s.site_id = p_site_id and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
       and (p_status is null or s.status = p_status)), '[]'::jsonb);
end $$;

do $$
declare f text;
begin
  foreach f in array array['wl_people_worker_save_view(bigint,jsonb)','wl_people_worker_visit_window(uuid,timestamptz,int)',
                           'wl_people_worker_view_image(bigint)','wl_people_worker_set_clothes(bigint,real[])',
                           'wl_people_worker_save_visits(jsonb)','wl_people_purge_visitors()','wl_people_check_row(bigint)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    if f <> 'wl_people_check_row(bigint)' then
      execute format('grant execute on function public.%s to service_role', f);
    end if;
  end loop;
  execute 'revoke all on function public.wl_my_face_sightings(uuid,date,text) from public, anon';
  execute 'grant execute on function public.wl_my_face_sightings(uuid,date,text) to authenticated';
end $$;
