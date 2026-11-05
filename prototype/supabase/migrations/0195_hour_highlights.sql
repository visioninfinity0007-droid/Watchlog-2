-- 0195 — Owners see the hourly highlights: what was seen in each area and what to check.
--
-- Phase 3 (one standard analytics set for every tenant) item 4. The hourly review already writes, for
-- every reviewed hour, a short summary, what was seen per camera and the items needing attention, but
-- owners only saw the room counts (0181) and the daily report. Now:
--   * wl_my_hour_highlights(site, date default today) returns each reviewed hour of the site's local day,
--     latest first: the summary, what was seen in each area and the items to check. Areas carry the
--     camera's current name; items from recorder inputs that are not monitored cameras, or from cameras
--     excluded from review for privacy, are left out; text that fails the owner wording check is not shown.
--   * wl_review_save_hour refuses owner-visible text (summary, what was seen, items to check, camera
--     notes) that fails wl_review_owner_text_ok, like the daily report (0193).
--   * Saved hourly text says view instead of picture or image (on 5 Nov 2026: 198 uses in 3 days).

-- Reviewer: save one hour, with owner wording enforced.
create or replace function public.wl_review_save_hour(p_site_id uuid, p_hour_start timestamptz, p_summary text,
                                                       p_review jsonb, p_stills_reviewed bigint[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start); v_id bigint;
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
                 where not wl_review_owner_text_ok(a->>'reason')) then
    raise exception 'owner text must use recorder terms: say camera view, recording or footage, never picture, image, photo, stills or snapshot, and never mention how the review is done'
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
do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_save_hour(uuid, timestamptz, text, jsonb, bigint[]) to watchlog_reviewer;
  end if;
end $$;

-- Owner view: the reviewed hours of one local day (default today), latest first.
create or replace function public.wl_my_hour_highlights(p_site_id uuid, p_date date default null)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_tenant uuid := public.wl_my_tenant();
  v_site public.sites;
  v_tz text;
  v_date date;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then
    raise exception 'not authorized for this site' using errcode='42501';
  end if;
  v_tz := coalesce(nullif(v_site.timezone,''),'Asia/Karachi');
  v_date := coalesce(p_date,(now() at time zone v_tz)::date);

  return jsonb_build_object(
    'date', v_date,
    'timezone', v_tz,
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object(
               'hour', extract(hour from r.hour_start at time zone v_tz)::int,
               'summary', case when public.wl_review_owner_text_ok(r.summary) then r.summary end,
               'seen', coalesce((
                 select jsonb_agg(jsonb_build_object('area', i.area, 'time', i.at, 'note', i.note) order by i.at, i.area)
                   from public.wl_hour_highlight_items(p_site_id, v_tz, r.review->'observations', 'note') i), '[]'::jsonb),
               'to_check', coalesce((
                 select jsonb_agg(jsonb_build_object('area', i.area, 'time', i.at, 'note', i.note, 'severity', i.severity)
                                  order by case i.severity when 'high' then 0 when 'medium' then 1 else 2 end, i.at)
                   from public.wl_hour_highlight_items(p_site_id, v_tz, r.review->'attention', 'reason') i), '[]'::jsonb))
             order by r.hour_start desc)
        from public.chatgpt_hourly_reviews r
       where r.site_id=p_site_id and (r.hour_start at time zone v_tz)::date=v_date), '[]'::jsonb));
end
$function$;

-- The owner-visible items of one hourly review list (what was seen, or items to check): the area by the
-- camera's current name; nothing from inputs that are not monitored cameras or from privacy-excluded
-- cameras; nothing that fails the owner wording check.
create or replace function public.wl_hour_highlight_items(p_site_id uuid, p_tz text, p_items jsonb, p_text_key text)
returns table (area text, at text, note text, severity text)
language sql
stable security definer
set search_path = public
as $function$
  select coalesce(c.name, nullif(btrim(regexp_replace(x->>'camera', '\s*\(ch[^)]*\)\s*$', '')), ''), 'Camera') area,
         case when (x->>'time') ~ '^\d{4}-\d{2}-\d{2}T'
              then to_char(((x->>'time')::timestamptz) at time zone p_tz, 'HH24:MI')
              else nullif(left(x->>'time', 5), '') end at,
         x->>p_text_key note,
         case when x->>'severity' in ('low','medium','high') then x->>'severity' end severity
    from jsonb_array_elements(case when jsonb_typeof(p_items)='array' then p_items else '[]'::jsonb end) x
    left join lateral (
      select cam.name, cam.is_configured, cam.image_review_excluded
        from public.cameras cam
       where cam.site_id=p_site_id and coalesce(cam.is_canonical,true)
         and cam.channel = substring(x->>'camera' from '\(ch\s*(\d+)\)\s*$')
       limit 1) c on true
   where coalesce(x->>p_text_key,'') <> ''
     and public.wl_review_owner_text_ok(x->>p_text_key)
     and (c.name is null or (c.is_configured and not coalesce(c.image_review_excluded,false)))
$function$;
revoke all on function public.wl_hour_highlight_items(uuid,text,jsonb,text) from public, anon, authenticated;
revoke all on function public.wl_my_hour_highlights(uuid,date) from public, anon;
grant execute on function public.wl_my_hour_highlights(uuid,date) to authenticated;

-- Data: saved hourly text says view, not picture or image.
create or replace function pg_temp.wl_0195_view(t text) returns text language sql immutable as $$
  select regexp_replace(regexp_replace(t, '\m(?:picture|image)(s?)\M', 'view\1', 'g'), '\m(?:Picture|Image)(s?)\M', 'View\1', 'g')
$$;

update public.chatgpt_hourly_reviews r
   set summary = pg_temp.wl_0195_view(r.summary),
       review = r.review
         || case when r.review ? 'quality_notes' then jsonb_build_object('quality_notes', pg_temp.wl_0195_view(r.review->>'quality_notes')) else '{}'::jsonb end
         || case when jsonb_typeof(r.review->'observations')='array' then jsonb_build_object('observations', coalesce((
              select jsonb_agg(case when jsonb_typeof(o)='object' and o ? 'note'
                                    then o || jsonb_build_object('note', pg_temp.wl_0195_view(o->>'note')) else o end order by n)
                from jsonb_array_elements(r.review->'observations') with ordinality e(o, n)), '[]'::jsonb)) else '{}'::jsonb end
         || case when jsonb_typeof(r.review->'attention')='array' then jsonb_build_object('attention', coalesce((
              select jsonb_agg(case when jsonb_typeof(a)='object' and a ? 'reason'
                                    then a || jsonb_build_object('reason', pg_temp.wl_0195_view(a->>'reason')) else a end order by n)
                from jsonb_array_elements(r.review->'attention') with ordinality e(a, n)), '[]'::jsonb)) else '{}'::jsonb end
 where concat_ws(' ', r.summary, r.review->>'quality_notes', r.review->'observations', r.review->'attention') ~* '\m(picture|image)s?\M';
