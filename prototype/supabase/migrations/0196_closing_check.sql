-- 0196 — Closing check: 30 minutes after closing, are doors shut, lights off and nobody inside?
--
-- General analytics (every business, every site), approved 6 Nov 2026. WatchLog chooses the camera
-- views; the review (ChatGPT through the review connector) judges them:
--   * wl_closing_check_at(site, date): the check time of one local business date - closing time + 30
--     minutes, on a working day (overnight sites close the next morning). Null without hours or on a
--     day the site does not work.
--   * wl_review_closing_frames(site, hour): when that hour holds a closing check, the first camera view
--     at or after the check time from every monitored camera (not switched-off inputs, not cameras
--     excluded from review for privacy). The hourly review answers it in its save.
--   * wl_review_save_hour accepts review.closing_check {summary, cameras: [{camera, doors, lights,
--     people, note}]}: doors closed|open|none|not_visible, lights off|on|not_visible, people a count or
--     null; its owner text passes the wording check like the rest of the hour.
--   * wl_my_closing_check(site, date default latest) for owners and wl_review_closing_check(site, date)
--     for the daily compile: status all_clear | attention | unclear | not_checked | later | no_check,
--     each camera by its current name, problems first.

-- The check time of one local business date.
create or replace function public.wl_closing_check_at(p_site_id uuid, p_date date)
returns timestamptz language sql stable security definer set search_path = public as $$
  select ((p_date + case when coalesce(bc.overnight, false) or (bc.open_time is not null and bc.close_time <= bc.open_time)
                         then 1 else 0 end) + bc.close_time + interval '30 minutes')
           at time zone coalesce(nullif(s.timezone, ''), 'Asia/Karachi')
    from public.sites s join public.site_business_context bc on bc.site_id = s.id
   where s.id = p_site_id and bc.close_time is not null and p_date is not null
     and (bc.working_days is null or cardinality(bc.working_days) = 0
          or extract(isodow from p_date)::int = any(bc.working_days))
$$;
revoke all on function public.wl_closing_check_at(uuid, date) from public, anon, authenticated;

-- Reviewer: the views to judge when this hour holds a closing check.
create or replace function public.wl_review_closing_frames(p_site_id uuid, p_hour_start timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start);
        v_tz text; v_date date; v_at timestamptz; v_frames jsonb; v_cams int;
begin
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  for v_date in select x.d from (values ((v_from at time zone v_tz)::date), ((v_from at time zone v_tz)::date - 1)) x(d) loop
    v_at := wl_closing_check_at(p_site_id, v_date);
    exit when v_at >= v_from and v_at < v_from + interval '1 hour';
    v_at := null;
  end loop;
  if v_at is null then
    return jsonb_build_object('due', false);
  end if;
  select count(*) into v_cams from cameras c
   where c.site_id = p_site_id and c.is_configured and not coalesce(c.image_review_excluded, false)
     and coalesce(c.is_canonical, true);
  select coalesce(jsonb_agg(jsonb_build_object('camera', c.name || ' (ch ' || c.channel || ')', 'channel', c.channel,
                                               'event_id', f.event_id, 'captured_at', f.captured_at)
                            order by length(c.channel), c.channel), '[]'::jsonb)
    into v_frames
    from cameras c
    cross join lateral (select n.event_id, n.captured_at from snapshots n
                         where n.camera_id = c.id and n.captured_at >= v_at and n.captured_at < v_at + interval '20 minutes'
                         order by n.captured_at limit 1) f
   where c.site_id = p_site_id and c.is_configured and not coalesce(c.image_review_excluded, false)
     and coalesce(c.is_canonical, true);
  return jsonb_build_object(
    'due', true, 'business_date', v_date, 'check_at', v_at, 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'),
    'frames', v_frames, 'cameras_without_view', greatest(v_cams - jsonb_array_length(v_frames), 0),
    'instruction', 'Closing check: open every frame with get_stills and, for each camera, say whether doors or shutters '
                   || 'are closed, open or not visible (none when the view has no door), whether lights are off, on or not '
                   || 'visible, and how many people are inside (null when it cannot be told). Save it in save_hour_review '
                   || 'closing_check with a one-sentence summary. Anyone inside or a door left open after closing is also '
                   || 'an attention item.');
end $$;
revoke all on function public.wl_review_closing_frames(uuid, timestamptz) from public, anon, authenticated;

-- Reviewer: save one hour, with owner wording enforced (0195) and the closing check validated.
create or replace function public.wl_review_save_hour(p_site_id uuid, p_hour_start timestamptz, p_summary text,
                                                       p_review jsonb, p_stills_reviewed bigint[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start); v_id bigint;
        v_cc jsonb := p_review->'closing_check';
begin
  if v_from > now() then raise exception 'hour has not started yet' using errcode = '22023'; end if;
  -- 0195: everything here can be shown to the owner.
  if not wl_review_owner_text_ok(p_summary)
     or not wl_review_owner_text_ok(p_review->>'quality_notes')
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_review->'observations')='array'
                                                        then p_review->'observations' else '[]'::jsonb end) o
                 where not wl_review_owner_text_ok(o->>'note'))
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_review->'attention')='array'
                                                        then p_review->'attention' else '[]'::jsonb end) a
                 where not wl_review_owner_text_ok(a->>'reason'))
     -- 0196: the closing check is owner text too.
     or (jsonb_typeof(v_cc) = 'object' and (
           not wl_review_owner_text_ok(v_cc->>'summary')
           or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(v_cc->'cameras')='array'
                                                              then v_cc->'cameras' else '[]'::jsonb end) k
                       where not wl_review_owner_text_ok(k->>'note')))) then
    raise exception 'owner text must use recorder terms: say camera view, recording or footage, never picture, image, photo, stills or snapshot, and never mention how the review is done'
      using errcode = '22023';
  end if;
  if v_cc is not null and jsonb_typeof(v_cc) <> 'null' and (
       jsonb_typeof(v_cc) <> 'object' or jsonb_typeof(v_cc->'cameras') <> 'array'
       or exists (select 1 from jsonb_array_elements(v_cc->'cameras') k
                   where jsonb_typeof(k) <> 'object' or coalesce(k->>'camera', '') = ''
                      or coalesce(k->>'doors', '') not in ('closed', 'open', 'none', 'not_visible')
                      or coalesce(k->>'lights', '') not in ('off', 'on', 'not_visible')
                      or (k ? 'people' and jsonb_typeof(k->'people') not in ('number', 'null'))
                      or (jsonb_typeof(k->'people') = 'number' and (k->>'people')::numeric < 0))) then
    raise exception 'closing_check must be {summary, cameras: [{camera, doors: closed|open|none|not_visible, lights: off|on|not_visible, people: count or null, note}]}'
      using errcode = '22023';
  end if;
  insert into chatgpt_hourly_reviews (tenant_id, site_id, hour_start, summary, review, stills_reviewed)
  values (v_tenant, p_site_id, v_from, p_summary, coalesce(p_review, '{}'::jsonb), coalesce(p_stills_reviewed, '{}'))
  on conflict (site_id, hour_start) do update
    set summary = excluded.summary, review = excluded.review, stills_reviewed = excluded.stills_reviewed, updated_at = now()
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'site_id', p_site_id, 'hour_start', v_from);
end $$;
revoke all on function public.wl_review_save_hour(uuid, timestamptz, text, jsonb, bigint[]) from public, anon, authenticated;

-- The closing check of one local business date, as the owner reads it.
create or replace function public.wl_closing_check_result(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tz text; v_at timestamptz; v_cc jsonb; v_cams jsonb; v_issues int; v_seen int;
begin
  select coalesce(nullif(timezone, ''), 'Asia/Karachi') into v_tz from sites where id = p_site_id;
  v_at := wl_closing_check_at(p_site_id, p_date);
  if v_at is null then
    return jsonb_build_object('date', p_date, 'status', 'no_check');
  end if;
  if v_at > now() then
    return jsonb_build_object('date', p_date, 'status', 'later', 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'));
  end if;
  select r.review->'closing_check' into v_cc from chatgpt_hourly_reviews r
   where r.site_id = p_site_id and r.hour_start = date_trunc('hour', v_at) and jsonb_typeof(r.review->'closing_check') = 'object';
  if v_cc is null then
    return jsonb_build_object('date', p_date, 'status', 'not_checked', 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'));
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('area', x.area, 'doors', x.doors, 'lights', x.lights, 'people', x.people,
                                               'note', x.note, 'problem', x.problem)
                            order by x.problem desc, x.area), '[]'::jsonb),
         count(*) filter (where x.problem),
         count(*) filter (where x.doors <> 'not_visible' or x.lights <> 'not_visible' or x.people is not null)
    into v_cams, v_issues, v_seen
    from (
      select coalesce(c.name, nullif(btrim(regexp_replace(k->>'camera', '\s*\(ch[^)]*\)\s*$', '')), ''), 'Camera') area,
             k->>'doors' doors, k->>'lights' lights,
             case when jsonb_typeof(k->'people') = 'number' then (k->>'people')::numeric::int end people,
             case when wl_review_owner_text_ok(k->>'note') then nullif(k->>'note', '') end note,
             (k->>'doors' = 'open' or k->>'lights' = 'on'
              or coalesce(case when jsonb_typeof(k->'people') = 'number' then (k->>'people')::numeric end, 0) > 0) problem
        from jsonb_array_elements(case when jsonb_typeof(v_cc->'cameras') = 'array' then v_cc->'cameras' else '[]'::jsonb end) k
        left join lateral (
          select cam.name, cam.is_configured, cam.image_review_excluded from cameras cam
           where cam.site_id = p_site_id and coalesce(cam.is_canonical, true)
             and cam.channel = substring(k->>'camera' from '\(ch\s*(\d+)\)\s*$')
           limit 1) c on true
       where jsonb_typeof(k) = 'object'
         and (c.name is null or (c.is_configured and not coalesce(c.image_review_excluded, false)))
    ) x;
  return jsonb_build_object(
    'date', p_date, 'check_at_local', to_char(v_at at time zone v_tz, 'HH24:MI'),
    'status', case when v_issues > 0 then 'attention' when v_seen = 0 then 'unclear' else 'all_clear' end,
    'summary', case when wl_review_owner_text_ok(v_cc->>'summary') then nullif(v_cc->>'summary', '') end,
    'problems', v_issues, 'cameras', v_cams);
end $$;
revoke all on function public.wl_closing_check_result(uuid, date) from public, anon, authenticated;

-- Owner view: one date, or (no date) the latest closing check that has come due.
create or replace function public.wl_my_closing_check(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := public.wl_my_tenant(); v_site public.sites; v_tz text; v_date date; v_at timestamptz; i int;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select * into v_site from public.sites where id = p_site_id and tenant_id = v_tenant;
  if v_site.id is null then
    raise exception 'not authorized for this site' using errcode = '42501';
  end if;
  v_tz := coalesce(nullif(v_site.timezone, ''), 'Asia/Karachi');
  v_date := p_date;
  if v_date is null then
    for i in 0..7 loop
      v_at := wl_closing_check_at(p_site_id, (now() at time zone v_tz)::date - i);
      if v_at is not null and v_at <= now() then
        v_date := (now() at time zone v_tz)::date - i;
        exit;
      end if;
    end loop;
    v_date := coalesce(v_date, (now() at time zone v_tz)::date);
  end if;
  return wl_closing_check_result(p_site_id, v_date);
end $$;
revoke all on function public.wl_my_closing_check(uuid, date) from public, anon;
grant execute on function public.wl_my_closing_check(uuid, date) to authenticated;

-- Reviewer: the same result for the daily compile.
create or replace function public.wl_review_closing_check(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id);
begin
  return wl_closing_check_result(p_site_id, p_date);
end $$;
revoke all on function public.wl_review_closing_check(uuid, date) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'watchlog_reviewer') then
    grant execute on function public.wl_review_save_hour(uuid, timestamptz, text, jsonb, bigint[]) to watchlog_reviewer;
    grant execute on function public.wl_review_closing_frames(uuid, timestamptz) to watchlog_reviewer;
    grant execute on function public.wl_review_closing_check(uuid, date) to watchlog_reviewer;
  end if;
end $$;
