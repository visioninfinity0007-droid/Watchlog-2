-- 0213 — People module accuracy gate (B6).
--
-- docs/design/2026-11-06-sharper-views-and-known-people.md, Part B, "Accuracy gate": measure correct
-- names, wrong names and missed people per site, and tune each site's matching from the owner's checks.
--
--   * The people worker no longer reads camera views from cameras the owner excluded from review
--     (cameras.image_review_excluded), the same rule every other camera-view feature follows.
--   * wl_my_face_view: the camera view of one sighting, with its face box, so the owner can see who
--     they are confirming (owner/admin; nothing for excluded cameras or views no longer kept).
--   * wl_my_people_checks: a day's sightings for the owner to check: every unsure one, plus a small
--     sample of named matches (one per person per hour) and of visitors (one per visitor, best face).
--   * wl_my_people_accuracy: from the owner's checks (people_audit 'confirm_sighting'): names checked,
--     wrong names, unsure sightings confirmed / rejected, visitors checked, staff missed; the gate
--     (at least 200 checked names, fewer than 1 wrong in 200) and a suggested strictness.
--   * wl_set_people_strictness: owner/admin; standard / stricter / strictest / looser, bounded, logged.
--   * wl_confirm_face_sighting: a check that only agrees with a named match no longer adds a face
--     template every time; at most 30 templates per person come from checks.

-- ---------------------------------------------------------------------------------------------
-- Worker: skip cameras excluded from review
-- ---------------------------------------------------------------------------------------------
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
                                 left join cameras c on c.id = sn.camera_id
                                where st.enabled and sn.id > coalesce(cu.last_snapshot_id, 0)
                                  and sn.captured_at > now() - interval '1 day'
                                  and not coalesce(c.image_review_excluded, false)
                                order by sn.id limit p_view_limit) v), '[]'::jsonb))
$$;

-- ---------------------------------------------------------------------------------------------
-- The camera view of one sighting (owner / admin)
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_face_view(p_sighting_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); s face_sightings; v snapshots;
begin
  select * into s from face_sightings where id = p_sighting_id and tenant_id = v_tenant;
  if s.id is null or s.snapshot_id is null then return null; end if;
  if exists (select 1 from cameras c where c.id = s.camera_id and coalesce(c.image_review_excluded, false)) then return null; end if;
  select * into v from snapshots where id = s.snapshot_id and tenant_id = v_tenant;
  if v.id is null or v.image is null then return null; end if;
  return jsonb_build_object('sighting_id', s.id, 'seen_at', s.seen_at, 'face_box', s.face_box,
                            'content_type', coalesce(v.content_type, 'image/jpeg'), 'image_b64', encode(v.image, 'base64'));
end $$;

-- ---------------------------------------------------------------------------------------------
-- A day's sightings to check (owner / admin)
-- ---------------------------------------------------------------------------------------------
-- One row of a check list. Internal helper (not callable by clients).
create or replace function public.wl_people_check_row(p_sighting_id bigint)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', s.id, 'seen_at', s.seen_at, 'status', s.status, 'person_id', s.person_id,
                            'person', (select display_name from people where id = s.person_id),
                            'camera', case when s.camera_id is not null then public.wl_camera_label(s.camera_id) end,
                            'has_view', s.snapshot_id is not null
                                        and not exists (select 1 from cameras c where c.id = s.camera_id and coalesce(c.image_review_excluded, false)))
    from face_sightings s where s.id = p_sighting_id
$$;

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
      select s.id, s.seen_at, s.status, s.person_id, s.similarity, s.visitor_key, s.face_px
        from face_sightings s
       where s.site_id = p_site_id and s.tenant_id = v_tenant and s.confirmed_at is null
         and s.seen_at >= v_from and s.seen_at < v_from + interval '1 day'
    ), names as (
      select distinct on (person_id, date_trunc('hour', seen_at)) *
        from day where status = 'match'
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
      'names', coalesce((select jsonb_agg(public.wl_people_check_row(n.id) order by n.seen_at desc)
                           from (select * from names order by md5(id::text) limit 12) n), '[]'::jsonb),
      'visitors', coalesce((select jsonb_agg(public.wl_people_check_row(x.id) order by x.seen_at desc)
                              from (select * from visitors order by md5(id::text) limit 12) x), '[]'::jsonb))
  );
end $$;

-- ---------------------------------------------------------------------------------------------
-- Accuracy from the owner's checks (owner / admin)
-- ---------------------------------------------------------------------------------------------
create or replace function public.wl_my_people_accuracy(p_site_id uuid, p_days int default 30)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid := public.wl_people_manager(); st site_people_settings;
  v_names int; v_wrong int; v_pos_yes int; v_pos_no int; v_vis int; v_missed int; v_rate numeric;
  v_suggest text; v_gate text;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into st from site_people_settings where site_id = p_site_id;
  with checks as (
    select distinct on ((a.detail->>'sighting_id')::bigint)
           a.detail->>'was' as was, nullif(a.detail->>'was_person', '')::uuid as was_person, a.person_id as now_person
      from people_audit a
      join face_sightings s on s.id = (a.detail->>'sighting_id')::bigint
     where a.tenant_id = v_tenant and a.action = 'confirm_sighting' and s.site_id = p_site_id
       and a.at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
     order by (a.detail->>'sighting_id')::bigint, a.at
  )
  select count(*) filter (where was = 'match'),
         count(*) filter (where was = 'match' and now_person is distinct from was_person),
         count(*) filter (where was = 'possible' and now_person is not distinct from was_person),
         count(*) filter (where was = 'possible' and now_person is distinct from was_person),
         count(*) filter (where was = 'visitor'),
         count(*) filter (where was = 'visitor' and now_person is not null)
    into v_names, v_wrong, v_pos_yes, v_pos_no, v_vis, v_missed
    from checks;
  v_rate := case when v_names > 0 then round(v_wrong::numeric / v_names, 4) end;
  -- What to change, most important first: wrong names, then missed staff, then too many unsure ones.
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
    'gate', v_gate, 'names_needed', greatest(0, 200 - v_names),
    'suggest', v_suggest, 'strictness', public.wl_people_strictness_name(st.match_threshold));
end $$;

-- Strictness levels: owner words for the match / possible thresholds.
create or replace function public.wl_people_strictness_name(p_match real)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case when p_match is null then 'standard'
              when p_match >= 0.50 then 'strictest'
              when p_match >= 0.46 then 'stricter'
              when p_match >= 0.41 then 'standard'
              else 'looser' end
$$;

create or replace function public.wl_set_people_strictness(p_site_id uuid, p_level text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); v_match real; v_possible real; v_was real;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select case p_level when 'looser' then 0.38 when 'standard' then 0.42 when 'stricter' then 0.47 when 'strictest' then 0.52 end,
         case p_level when 'looser' then 0.30 when 'standard' then 0.33 when 'stricter' then 0.36 when 'strictest' then 0.40 end
    into v_match, v_possible;
  if v_match is null then raise exception 'choose looser, standard, stricter or strictest' using errcode = '22023'; end if;
  select match_threshold into v_was from site_people_settings where site_id = p_site_id;
  insert into site_people_settings (site_id, tenant_id, match_threshold, possible_threshold, updated_at, updated_by)
  values (p_site_id, v_tenant, v_match, v_possible, now(), auth.uid())
  on conflict (site_id) do update set match_threshold = excluded.match_threshold, possible_threshold = excluded.possible_threshold,
                                      updated_at = now(), updated_by = auth.uid();
  insert into people_audit (tenant_id, actor, action, detail)
  values (v_tenant, auth.uid(), 'set_strictness', jsonb_build_object('site_id', p_site_id, 'level', p_level, 'was_match', v_was, 'match', v_match));
  return public.wl_my_people_settings(p_site_id) || jsonb_build_object('strictness', p_level);
end $$;

-- The settings now say the strictness in owner words too.
create or replace function public.wl_my_people_settings(p_site_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := public.wl_people_manager(); s site_people_settings;
begin
  if public.wl_assert_my_site(p_site_id) <> v_tenant then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into s from site_people_settings where site_id = p_site_id;
  return jsonb_build_object('site_id', p_site_id, 'enabled', coalesce(s.enabled, false),
                            'signage_confirmed', coalesce(s.signage_confirmed, false),
                            'match_threshold', coalesce(s.match_threshold, 0.42),
                            'possible_threshold', coalesce(s.possible_threshold, 0.33),
                            'strictness', public.wl_people_strictness_name(s.match_threshold));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Confirm / correct: a check that only agrees with a named match adds no template; at most 30
-- templates per person come from checks.
-- ---------------------------------------------------------------------------------------------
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
  if p_person_id is not null and s.embedding is not null
     and not (s.status = 'match' and s.person_id = p_person_id)
     and (select count(*) from person_face_templates where person_id = p_person_id and sighting_id is not null) < 30 then
    insert into person_face_templates (tenant_id, person_id, sighting_id, embedding) values (v_tenant, p_person_id, s.id, s.embedding);
  end if;
  -- A name that was wrong: the template that came from a check on this sighting, if any, goes.
  if s.status = 'match' and s.person_id is distinct from p_person_id then
    delete from person_face_templates where sighting_id = s.id and person_id = s.person_id;
  end if;
  insert into people_audit (tenant_id, actor, action, person_id, detail)
  values (v_tenant, auth.uid(), 'confirm_sighting', p_person_id, jsonb_build_object('sighting_id', s.id, 'was', s.status, 'was_person', s.person_id));
end $$;

do $$
declare f text;
begin
  foreach f in array array['wl_my_face_view(bigint)','wl_my_people_checks(uuid,date)','wl_my_people_accuracy(uuid,int)',
                           'wl_set_people_strictness(uuid,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['wl_people_check_row(bigint)','wl_people_strictness_name(real)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;
