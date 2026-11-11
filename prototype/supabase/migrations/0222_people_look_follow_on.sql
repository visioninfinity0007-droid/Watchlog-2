-- 0222 — People module: same-day follow-on by look (owner decision, 11 Nov 2026).
--
-- Most cameras never see a clear face, so staff seen only on those cameras were never named (Haris on
-- the entrance cameras at 9:14 pm on 10 Nov). The people worker now also finds person boxes (OpenCV Zoo
-- YOLOX, Apache-2.0) and describes each one with OpenCV Zoo's person re-identification model (Youtu
-- ReID, Apache-2.0): the person's "look", 768 numbers.
--
--   * face_sightings.look — the look of the body around a clear face (that person's look that day).
--   * face_glimpses.kind = 'body' — a person box with no clear face, kept for a day like other glimpses.
--   * The worker names a body glimpse only when it clearly looks like one person recognised by face at
--     the same site the same day, more than like anyone else recognised that day, and more than like
--     anyone seen while that person was known to be elsewhere (people_logic.name_people, unit-tested;
--     on 10 Nov evening 38 of 38 names were right by a human check, 0 guards named). It becomes a
--     sighting with basis 'body' linked to the face recognition it came from (followed_from), so every
--     page that reads named sightings (presence, attendance, late stays, reports) includes it, and
--     Check names lists all of them for the owner to confirm or reject.
--   * Visitors are never named; looks never carry over to another day and are cleared after a day.

alter table public.face_sightings add column if not exists look real[];
alter table public.face_glimpses
  add column if not exists kind text not null default 'face',
  add column if not exists look real[];
do $$ begin
  alter table public.face_sightings drop constraint if exists face_sightings_basis_check;
  alter table public.face_sightings add constraint face_sightings_basis_check
    check (basis in ('face','followed','visit','body'));
  if not exists (select 1 from pg_constraint where conname = 'face_sightings_look_check') then
    alter table public.face_sightings add constraint face_sightings_look_check
      check (look is null or cardinality(look) = 768);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'face_glimpses_kind_check') then
    alter table public.face_glimpses add constraint face_glimpses_kind_check check (kind in ('face','body'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'face_glimpses_look_check') then
    alter table public.face_glimpses add constraint face_glimpses_look_check
      check (look is null or cardinality(look) = 768);
  end if;
end $$;
create index if not exists face_glimpses_site_body_idx on public.face_glimpses (site_id, seen_at) where kind = 'body';
create index if not exists face_sightings_site_look_idx on public.face_sightings (site_id, seen_at) where look is not null;

-- 0218 save_view, plus: 'body' rows go to face_glimpses (kind 'body'); a face row may carry its look.
create or replace function public.wl_people_worker_save_view(p_snapshot_id bigint, p_faces jsonb)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare v snapshots; f jsonb; n int := 0; v_tz text; v_emb real[]; v_clothes real[]; v_box int[]; v_look real[];
begin
  select * into v from snapshots where id = p_snapshot_id;
  if v.id is null then return 0; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = v.site_id;
  for f in select * from jsonb_array_elements(coalesce(p_faces, '[]'::jsonb)) loop
    v_emb := case when jsonb_typeof(f->'embedding') = 'array' then array(select (x)::real from jsonb_array_elements_text(f->'embedding') x) end;
    v_clothes := case when jsonb_typeof(f->'clothes') = 'array' then array(select (x)::real from jsonb_array_elements_text(f->'clothes') x) end;
    v_box := case when jsonb_typeof(f->'face_box') = 'array' then array(select (x)::int from jsonb_array_elements_text(f->'face_box') x) end;
    v_look := case when jsonb_typeof(f->'look') = 'array' then array(select (x)::real from jsonb_array_elements_text(f->'look') x) end;
    if v_look is not null and cardinality(v_look) <> 768 then v_look := null; end if;
    if (f->>'status') in ('glimpse', 'body') then
      if v.camera_id is null or v_box is null then continue; end if;
      if (f->>'status') = 'body' and v_look is null then continue; end if;
      insert into face_glimpses (tenant_id, site_id, camera_id, snapshot_id, seen_at, face_box, face_px, det_score, embedding, clothes, kind, look)
      values (v.tenant_id, v.site_id, v.camera_id, v.id, v.captured_at, v_box, (f->>'face_px')::int,
              (f->>'det_score')::real, v_emb, v_clothes, case when (f->>'status') = 'body' then 'body' else 'face' end, v_look);
      n := n + 1;
      continue;
    end if;
    if (f->>'status') = 'match' or (f->>'status') = 'possible' then
      if not exists (select 1 from people where id = (f->>'person_id')::uuid and tenant_id = v.tenant_id) then continue; end if;
    end if;
    insert into face_sightings (tenant_id, site_id, camera_id, snapshot_id, seen_at, person_id, status, similarity,
                                face_box, face_px, visitor_key, embedding, clothes, det_score, look)
    values (v.tenant_id, v.site_id, v.camera_id, v.id, v.captured_at,
            case when (f->>'status') in ('match','possible') then (f->>'person_id')::uuid end,
            f->>'status', (f->>'similarity')::real, v_box, (f->>'face_px')::int, f->>'visitor_key', v_emb,
            v_clothes, (f->>'det_score')::real, v_look);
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

-- 0218 visit window, limited to face glimpses (body glimpses are named by look, not by visit).
create or replace function public.wl_people_worker_visit_window(p_camera_id uuid, p_at timestamptz, p_hours int default 3)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'named', coalesce((select jsonb_agg(jsonb_build_object(
                         'id', s.id, 'person_id', s.person_id, 't', extract(epoch from s.seen_at),
                         'face_box', s.face_box, 'clothes', s.clothes, 'snapshot_id', s.snapshot_id,
                         'embedding', s.embedding) order by s.seen_at)
                         from face_sightings s join people p on p.id = s.person_id and p.active
                        where s.camera_id = p_camera_id and s.status = 'match' and s.face_box is not null
                          and s.basis <> 'body'
                          and s.seen_at between p_at - make_interval(hours => p_hours) and p_at + make_interval(hours => p_hours)), '[]'::jsonb),
    'glimpses', coalesce((select jsonb_agg(jsonb_build_object(
                            'id', g.id, 't', extract(epoch from g.seen_at), 'face_box', g.face_box,
                            'clothes', g.clothes, 'embedding', g.embedding) order by g.seen_at)
                            from face_glimpses g
                           where g.camera_id = p_camera_id and g.kind = 'face'
                             and g.seen_at between p_at - make_interval(hours => p_hours) and p_at + make_interval(hours => p_hours)), '[]'::jsonb))
$$;

-- One site-day for look naming: anchors (face recognitions of active people, by face or confirmed by
-- the owner, with a look), visitors' looks, and open body glimpses, each with its camera.
-- p_at: any moment of that site day (the worker passes a view's capture time).
create or replace function public.wl_people_worker_look_window(p_site_id uuid, p_at timestamptz)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with b as (
    select ((p_at at time zone z)::date::text || ' 00:00')::timestamp at time zone z as a
      from (select coalesce(nullif(st.timezone, ''), 'Asia/Karachi') z from sites st where st.id = p_site_id) q
  )
  select jsonb_build_object(
    'anchors', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'person_id', s.person_id, 'snapshot_id', s.snapshot_id,
                                                             'camera_id', s.camera_id, 't', extract(epoch from s.seen_at), 'look', s.look))
                           from face_sightings s join people p on p.id = s.person_id and p.active cross join b
                          where s.site_id = p_site_id and s.status = 'match'
                            and (s.basis = 'face' or s.confirmed_at is not null) and s.look is not null
                            and s.seen_at >= b.a and s.seen_at < b.a + interval '1 day'), '[]'::jsonb),
    'visitors', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'snapshot_id', s.snapshot_id, 'camera_id', s.camera_id,
                                                              't', extract(epoch from s.seen_at), 'look', s.look))
                            from face_sightings s, b
                           where s.site_id = p_site_id and s.status = 'visitor' and s.look is not null
                             and s.seen_at >= b.a and s.seen_at < b.a + interval '1 day'), '[]'::jsonb),
    'bodies', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'snapshot_id', g.snapshot_id, 'camera_id', g.camera_id,
                                                            't', extract(epoch from g.seen_at), 'look', g.look))
                          from face_glimpses g, b
                         where g.site_id = p_site_id and g.kind = 'body' and g.look is not null
                           and g.seen_at >= b.a and g.seen_at < b.a + interval '1 day'), '[]'::jsonb))
$$;

-- 0218 save_visits, plus basis 'body': the anchor must be a face recognition (or owner-confirmed name)
-- of that person at the same site on the same site day, and the glimpse a body glimpse.
create or replace function public.wl_people_worker_save_visits(p_items jsonb)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare it jsonb; g face_glimpses; v_person uuid; v_anchor bigint; n int := 0; v_tz text;
begin
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    select * into g from face_glimpses where id = (it->>'glimpse_id')::bigint for update;
    if g.id is null then continue; end if;
    v_person := (it->>'person_id')::uuid;
    if not exists (select 1 from people where id = v_person and tenant_id = g.tenant_id and active) then continue; end if;
    if (it->>'basis') not in ('followed','visit','body') then continue; end if;
    if (g.kind = 'body') <> ((it->>'basis') = 'body') then continue; end if;
    v_anchor := nullif(it->>'anchor_id', '')::bigint;
    if (it->>'basis') = 'followed' and not exists (
         select 1 from face_sightings a where a.id = v_anchor and a.person_id = v_person
            and a.status = 'match' and a.camera_id = g.camera_id) then
      continue;
    end if;
    if (it->>'basis') = 'body' then
      select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = g.site_id;
      if not exists (
           select 1 from face_sightings a where a.id = v_anchor and a.person_id = v_person and a.status = 'match'
              and a.site_id = g.site_id and (a.basis = 'face' or a.confirmed_at is not null)
              and (a.seen_at at time zone v_tz)::date = (g.seen_at at time zone v_tz)::date) then
        continue;
      end if;
    end if;
    insert into face_sightings (tenant_id, site_id, camera_id, snapshot_id, seen_at, person_id, status, similarity,
                                face_box, face_px, embedding, clothes, det_score, basis, followed_from, look)
    values (g.tenant_id, g.site_id, g.camera_id, g.snapshot_id, g.seen_at, v_person, 'match', (it->>'similarity')::real,
            g.face_box, g.face_px, g.embedding, g.clothes, g.det_score, it->>'basis',
            case when (it->>'basis') in ('followed','body') then v_anchor end, g.look);
    delete from face_glimpses where id = g.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Owners see how each name was reached; a name given without a clear face also says which face recognition it came from.
create or replace function public.wl_people_check_row(p_sighting_id bigint)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', s.id, 'seen_at', s.seen_at, 'status', s.status, 'person_id', s.person_id,
                            'person', (select display_name from people where id = s.person_id),
                            'camera', case when s.camera_id is not null then public.wl_camera_label(s.camera_id) end,
                            'basis', s.basis,
                            'anchor_seen_at', a.seen_at,
                            'anchor_camera', case when a.camera_id is not null then public.wl_camera_label(a.camera_id) end,
                            'has_view', s.snapshot_id is not null
                                        and not exists (select 1 from cameras c where c.id = s.camera_id and coalesce(c.image_review_excluded, false)))
    from face_sightings s left join face_sightings a on a.id = s.followed_from and s.basis = 'body'
   where s.id = p_sighting_id
$$;

-- 0213 checks, plus 'body': every unconfirmed name given without a clear face that day (up to 40), so the owner can check
-- the names the cameras gave without a face.
create or replace function public.wl_my_people_checks(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_day date; v_from timestamptz;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_day := coalesce(p_date, (now() at time zone v_tz)::date);
  v_from := (v_day::text || ' 00:00')::timestamp at time zone v_tz;
  return (
    with day as (
      select s.id, s.seen_at, s.status, s.person_id, s.similarity, s.visitor_key, s.face_px, s.basis
        from face_sightings s
       where s.site_id = p_site_id and s.tenant_id = v_tenant and s.confirmed_at is null
         and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
    ), names as (
      select distinct on (person_id, date_trunc('hour', seen_at)) *
        from day where status = 'match' and basis <> 'body'
       order by person_id, date_trunc('hour', seen_at), similarity asc
    ), visitors as (
      select distinct on (visitor_key) *
        from day where status = 'visitor' and visitor_key is not null
       order by visitor_key, face_px desc nulls last
    )
    select jsonb_build_object(
      'date', v_day,
      'possible', coalesce((select jsonb_agg(public.wl_people_check_row(d.id) order by d.seen_at desc)
                              from (select * from day where status = 'possible' order by seen_at desc limit 50) d), '[]'::jsonb),
      'body', coalesce((select jsonb_agg(public.wl_people_check_row(o.id) order by o.seen_at desc)
                            from (select * from day where status = 'match' and basis = 'body' order by seen_at desc limit 40) o), '[]'::jsonb),
      'names', coalesce((select jsonb_agg(public.wl_people_check_row(n.id) order by n.seen_at desc)
                           from (select * from names order by md5(id::text) limit 12) n), '[]'::jsonb),
      'visitors', coalesce((select jsonb_agg(public.wl_people_check_row(x.id) order by x.seen_at desc)
                              from (select * from visitors order by md5(id::text) limit 12) x), '[]'::jsonb))
  );
end $$;

-- 0213 accuracy, plus how the names given without a clear face did (target: 90% right or better).
create or replace function public.wl_my_people_accuracy(p_site_id uuid, p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid := public.wl_people_manager(); st site_people_settings;
  v_names int; v_wrong int; v_pos_yes int; v_pos_no int; v_vis int; v_missed int; v_rate numeric;
  v_body int; v_body_wrong int; v_suggest text; v_gate text;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into st from site_people_settings where site_id = p_site_id;
  with checks as (
    select distinct on ((a.detail->>'sighting_id')::bigint)
           a.detail->>'was' as was, nullif(a.detail->>'was_person', '')::uuid as was_person, a.person_id as now_person, s.basis
      from people_audit a
      join face_sightings s on s.id = (a.detail->>'sighting_id')::bigint
     where a.tenant_id = v_tenant and a.action = 'confirm_sighting' and s.site_id = p_site_id
       and a.at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
     order by (a.detail->>'sighting_id')::bigint, a.at
  )
  select count(*) filter (where was = 'match' and basis <> 'body'),
         count(*) filter (where was = 'match' and basis <> 'body' and now_person is distinct from was_person),
         count(*) filter (where was = 'possible' and now_person is not distinct from was_person),
         count(*) filter (where was = 'possible' and now_person is distinct from was_person),
         count(*) filter (where was = 'visitor'),
         count(*) filter (where was = 'visitor' and now_person is not null),
         count(*) filter (where was = 'match' and basis = 'body'),
         count(*) filter (where was = 'match' and basis = 'body' and now_person is distinct from was_person)
    into v_names, v_wrong, v_pos_yes, v_pos_no, v_vis, v_missed, v_body, v_body_wrong
    from checks;
  v_rate := case when v_names > 0 then round(v_wrong::numeric / v_names, 4) end;
  v_suggest := case
    when v_wrong > 0 and v_rate >= 0.005 then 'stricter'
    when v_vis >= 10 and v_missed::numeric / v_vis >= 0.2 then 'more_photos'
    when v_pos_yes + v_pos_no >= 20 and v_pos_yes::numeric / (v_pos_yes + v_pos_no) >= 0.9
         and coalesce(st.match_threshold, 0.42) > 0.36 then 'looser'
    else 'keep' end;
  v_gate := case
    when v_names >= 200 and v_rate < 0.005 then 'passed'
    when v_wrong > 0 and v_rate >= 0.005 then 'failed'
    else 'checking' end;
  return jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 30), 365)),
    'names_checked', v_names, 'names_wrong', v_wrong, 'wrong_rate', v_rate,
    'possible_confirmed', v_pos_yes, 'possible_rejected', v_pos_no,
    'visitors_checked', v_vis, 'staff_missed', v_missed,
    'body_checked', v_body, 'body_wrong', v_body_wrong,
    'body_right_rate', case when v_body > 0 then round((v_body - v_body_wrong)::numeric / v_body, 4) end,
    'gate', v_gate, 'names_needed', greatest(0, 200 - v_names),
    'suggest', v_suggest, 'strictness', public.wl_people_strictness_name(st.match_threshold));
end $$;

-- 0221 recognition panel: faces and names by face stay as they were; names by look are counted
-- separately (they are not faces).
create or replace function public.wl_my_people_recognition(p_site_id uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_tz text; v_a timestamptz; v_b timestamptz;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'choose a period of up to 62 days' using errcode = '22023'; end if;
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_a := (p_from::text || ' 00:00')::timestamp at time zone v_tz;
  v_b := ((p_to + 1)::text || ' 00:00')::timestamp at time zone v_tz;
  return (
    with pics as (
      select camera_id, count(*) n from snapshots where site_id = p_site_id and captured_at >= v_a and captured_at < v_b group by 1
    ), allnamed as (
      select camera_id, status, person_id, seen_at, basis from face_sightings
       where site_id = p_site_id and tenant_id = v_tenant and seen_at >= v_a and seen_at < v_b
    ), faces as (
      select * from allnamed where basis <> 'body'
    ), look as (
      select * from allnamed where basis = 'body' and status = 'match'
    ), small as (
      select camera_id, count(*) n from face_glimpses where site_id = p_site_id and kind = 'face' and seen_at >= v_a and seen_at < v_b group by 1
    ), bodies as (
      select camera_id, count(*) n from face_glimpses where site_id = p_site_id and kind = 'body' and seen_at >= v_a and seen_at < v_b group by 1
    )
    select jsonb_build_object(
      'from', p_from, 'to', p_to,
      'views', coalesce((select sum(n) from pics), 0),
      'faces_clear', (select count(*) from faces),
      'faces_small', coalesce((select sum(n) from small), 0),
      'named', (select count(*) from faces where status = 'match'),
      'named_body', (select count(*) from look),
      'people_unnamed', coalesce((select sum(n) from bodies), 0),
      'unsure', (select count(*) from faces where status = 'possible'),
      'visitors', (select count(*) from faces where status = 'visitor'),
      'last_named_day', (select max((seen_at at time zone v_tz)::date) from face_sightings
                          where site_id = p_site_id and tenant_id = v_tenant and status = 'match' and seen_at < v_b),
      'cameras', coalesce((
        select jsonb_agg(jsonb_build_object('camera', c.name, 'views', coalesce(pc.n, 0),
                 'faces_clear', (select count(*) from faces f where f.camera_id = c.id),
                 'faces_small', coalesce(sm.n, 0),
                 'named', (select count(*) from faces f where f.camera_id = c.id and f.status = 'match'),
                 'named_body', (select count(*) from look o where o.camera_id = c.id))
               order by (select count(*) from allnamed f where f.camera_id = c.id) desc, c.name)
          from cameras c left join pics pc on pc.camera_id = c.id left join small sm on sm.camera_id = c.id
         where c.site_id = p_site_id and coalesce(pc.n, 0) > 0), '[]'::jsonb),
      'people', coalesce((
        select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', p.display_name, 'times', z.n,
                 'by_body', z.o, 'first_seen', z.a, 'last_seen', z.b, 'days', z.d) order by p.display_name)
          from (select person_id, count(*) n, count(*) filter (where basis = 'body') o, min(seen_at) a, max(seen_at) b,
                       count(distinct (seen_at at time zone v_tz)::date) d
                  from allnamed where status = 'match' group by 1) z
          join people p on p.id = z.person_id), '[]'::jsonb))
  );
end $$;

-- 0218 purge, plus: looks are cleared from sightings after two days (body glimpses go after a day).
create or replace function public.wl_people_purge_visitors() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a int; b int; c int; d int;
begin
  delete from visitor_face_templates where day < (now() at time zone 'Asia/Karachi')::date - 1;
  get diagnostics a = row_count;
  update face_sightings set embedding = null where status = 'visitor' and embedding is not null and seen_at < now() - interval '1 day';
  get diagnostics b = row_count;
  delete from face_glimpses where created_at < now() - interval '1 day';
  get diagnostics c = row_count;
  update face_sightings set look = null where look is not null and seen_at < now() - interval '2 days';
  get diagnostics d = row_count;
  return jsonb_build_object('visitor_templates_deleted', a, 'visitor_sightings_cleared', b, 'glimpses_deleted', c,
                            'looks_cleared', d);
end $$;

do $$
declare f text;
begin
  foreach f in array array['wl_people_worker_save_view(bigint,jsonb)','wl_people_worker_visit_window(uuid,timestamptz,int)',
                           'wl_people_worker_look_window(uuid,timestamptz)','wl_people_worker_save_visits(jsonb)',
                           'wl_people_purge_visitors()',
                           'wl_people_check_row(bigint)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    if f <> 'wl_people_check_row(bigint)' then
      execute format('grant execute on function public.%s to service_role', f);
    end if;
  end loop;
  execute 'revoke all on function public.wl_my_people_checks(uuid,date) from public, anon';
  execute 'grant execute on function public.wl_my_people_checks(uuid,date) to authenticated';
  execute 'revoke all on function public.wl_my_people_accuracy(uuid,integer) from public, anon';
  execute 'grant execute on function public.wl_my_people_accuracy(uuid,integer) to authenticated';
  execute 'revoke all on function public.wl_my_people_recognition(uuid,date,date) from public, anon';
  execute 'grant execute on function public.wl_my_people_recognition(uuid,date,date) to authenticated';
end $$;
