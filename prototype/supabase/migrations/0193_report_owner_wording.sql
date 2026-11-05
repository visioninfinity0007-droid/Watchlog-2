-- 0193 — The daily report uses recorder terms only, like every other owner-visible text.
--
-- Event reviews (0184) already refuse owner text that says picture, image, stills, snapshot or names
-- how WatchLog works (wl_review_owner_text_ok). The daily compile did not, and the 3–4 Nov 2026
-- reports told owners about "black camera pictures". Now:
--   * wl_review_publish_day (5 arguments; the 6-argument version calls it) refuses a summary, highlight
--     or action item title/body that fails wl_review_owner_text_ok, naming the words to use instead.
--   * Compiled reports from 1 Nov 2026 on: "picture(s)" becomes "view(s)" in the summary, highlights and
--     action item titles and bodies. Action item ids stay unchanged so owner feedback stays linked.
--     On 5 Nov 2026 this made every such report pass the check.

create or replace function public.wl_review_publish_day(p_site_id uuid, p_date date, p_summary text,
                                                         p_highlights jsonb, p_action_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_report jsonb; v_id uuid; v_rev int;
begin
  if p_summary is null or length(p_summary) not between 1 and 3000 then raise exception 'summary must be 1-3000 characters' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_highlights, '[]')) <> 'array' or jsonb_array_length(coalesce(p_highlights, '[]')) > 10 then
    raise exception 'highlights must be an array of at most 10 items' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_action_items, '[]')) <> 'array' or jsonb_array_length(coalesce(p_action_items, '[]')) > 10 then
    raise exception 'action_items must be an array of at most 10 items' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_action_items, '[]')) a
             where coalesce(a->>'id', '') !~ '^[a-z0-9][a-z0-9_-]{2,63}$' or coalesce(a->>'title', '') = '' or coalesce(a->>'body', '') = '') then
    raise exception 'each action item needs a stable lowercase id, a title and a body' using errcode = '22023'; end if;
  -- 0193: owner wording.
  if not wl_review_owner_text_ok(p_summary)
     or exists (select 1 from jsonb_array_elements(coalesce(p_highlights, '[]')) h
                 where not wl_review_owner_text_ok(case when jsonb_typeof(h)='string' then h #>> '{}' else h::text end))
     or exists (select 1 from jsonb_array_elements(coalesce(p_action_items, '[]')) a
                 where not wl_review_owner_text_ok(a->>'title') or not wl_review_owner_text_ok(a->>'body')) then
    raise exception 'owner text must use recorder terms: say camera view, recording or footage, never picture, image, photo, stills or snapshot, and never mention how the review is done'
      using errcode = '22023';
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_report := wl_generate_daily_report(p_site_id, p_date, false);
  v_id := (v_report->>'report_id')::uuid;
  update report_snapshots
     set payload = payload
           || jsonb_build_object('ai_summary', p_summary, 'highlights', coalesce(p_highlights, '[]'), 'action_items', coalesce(p_action_items, '[]'))
           || jsonb_build_object('review_audit', coalesce(payload->'review_audit', '{}'::jsonb)
                || jsonb_build_object('daily_compile', jsonb_build_object('source', 'chatgpt_daily_compile', 'published_at', now()))),
         revision = revision + 1
   where id = v_id and site_id = p_site_id
  returning revision into v_rev;
  return jsonb_build_object('ok', true, 'report_id', v_id, 'revision', v_rev, 'business_date', p_date);
end $$;
revoke all on function public.wl_review_publish_day(uuid, date, text, jsonb, jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_publish_day(uuid, date, text, jsonb, jsonb) to watchlog_reviewer;
  end if;
end $$;

-- Data: compiled reports from 1 Nov 2026 say view, not picture.
create or replace function pg_temp.wl_0193_view(t text) returns text language sql immutable as $$
  select regexp_replace(regexp_replace(t, '\mpicture(s?)\M', 'view\1', 'g'), '\mPicture(s?)\M', 'View\1', 'g')
$$;

update public.report_snapshots s
   set payload = s.payload
         || jsonb_build_object('ai_summary', pg_temp.wl_0193_view(s.payload->>'ai_summary'))
         || case when jsonb_typeof(s.payload->'highlights')='array' then jsonb_build_object('highlights', coalesce((
              select jsonb_agg(case when jsonb_typeof(h)='string' then to_jsonb(pg_temp.wl_0193_view(h #>> '{}')) else h end order by o)
                from jsonb_array_elements(s.payload->'highlights') with ordinality x(h, o)), '[]'::jsonb)) else '{}'::jsonb end
         || case when jsonb_typeof(s.payload->'action_items')='array' then jsonb_build_object('action_items', coalesce((
              select jsonb_agg(case when jsonb_typeof(a)='object'
                                    then a || jsonb_build_object('title', pg_temp.wl_0193_view(a->>'title'),
                                                                 'body', pg_temp.wl_0193_view(a->>'body'))
                                    else a end order by o)
                from jsonb_array_elements(s.payload->'action_items') with ordinality x(a, o)), '[]'::jsonb)) else '{}'::jsonb end
 where s.report_date >= date '2026-11-01'
   and s.payload->'review_audit' ? 'daily_compile'
   and s.payload->>'ai_summary' is not null
   and concat_ws(' ', s.payload->>'ai_summary', s.payload->'highlights', s.payload->'action_items') ~* '\mpictures?\M';
