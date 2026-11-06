-- 0203 — Saved reports and hourly text say what is true now, in the owner's words.
--
-- Audit 6 Nov 2026: saved text from before the camera fixes still told owners things that are no longer
-- true or are internal: "the recorder-labelled area mapping is still unconfirmed", "the views labelled
-- reception", "the configured 7:00 PM closing time", report actions to "restore black camera views" on
-- Channel 5, 7 and 8 (recorder inputs that are switched off, not cameras), and "Armory (ch 6)" for the
-- Armory Room. Data only, by generic rules:
--   * clauses/sentences about camera mapping or attribution being unconfirmed are removed;
--   * "views labelled X" -> "views of X"; "recorder-labelled " and "the configured " are dropped;
--   * sentences, highlights and action items about switched-off inputs (a site's cameras that are not
--     configured, named "Channel N") are removed;
--   * "Armory (ch 6)" -> the camera's current name.
-- Hourly reviews: summary, quality notes, observation notes and attention reasons (an attention item left
-- empty or about the mapping is dropped). Reports: AI summary, highlights and action items.

create or replace function pg_temp.wl_0203_clean(t text) returns text language plpgsql immutable as $$
declare v text := t;
begin
  if v is null then return null; end if;
  -- trailing clauses after ";", "," or "and" about unconfirmed mapping (keeps the rest of the sentence)
  v := regexp_replace(v, '(;|,|\mand\M)\s*[^.;,]*\m(mapping|attribution|physical (area|camera)|labell?ed physical)\M[^.;]*\m(unconfirmed|not (yet )?confirmed|provisional)\M[^.;]*', '', 'gi');
  -- whole sentences that are only about it
  v := regexp_replace(v, '(^|(?<=[.!?])\s+)[^.!?]*\m(mapping|attribution|camera-area|area assignment|physical (area|camera))\M[^.!?]*\m(unconfirmed|not (yet )?confirmed|provisional|not established)\M[^.!?]*[.!?]', '\1', 'gi');
  -- sentences about switched-off inputs named Channel N
  v := regexp_replace(v, '(^|(?<=[.!?])\s+)[^.!?]*\mChannel ?[578]\M[^.!?]*[.!?]', '\1', 'gi');
  v := regexp_replace(v, '[^.;]*\mChannel ?[578]\M[^.;]*;\s*', '', 'gi');
  v := regexp_replace(v, '\m(views?) labell?ed\M', '\1 of', 'gi');
  v := regexp_replace(v, '\mrecorder-labell?ed\s+', '', 'gi');
  v := regexp_replace(v, '\mconfigured\s+(?=\S)', '', 'gi');
  v := regexp_replace(v, '\s+PKT\M', '', 'g');
  v := regexp_replace(v, '\mArmory \(ch 6\)', 'Armory Room (ch 6)', 'g');
  v := regexp_replace(v, '\s{2,}', ' ', 'g');
  return nullif(btrim(v), '');
end $$;

create or replace function pg_temp.wl_0203_noise(t text) returns boolean language sql immutable as $$
  select t is null or t ~* '\m(mapping|attribution|physical (area|camera))\M.*\m(unconfirmed|not (yet )?confirmed|provisional)\M' or t ~* '\mChannel ?[578]\M'
$$;

-- Hourly reviews.
update public.chatgpt_hourly_reviews r
   set summary = coalesce(pg_temp.wl_0203_clean(r.summary), r.summary),
       review = r.review
         || case when r.review ? 'quality_notes' then jsonb_build_object('quality_notes', coalesce(pg_temp.wl_0203_clean(r.review->>'quality_notes'), '')) else '{}'::jsonb end
         || case when jsonb_typeof(r.review->'observations') = 'array' then jsonb_build_object('observations', coalesce((
              select jsonb_agg(case when jsonb_typeof(o) = 'object' and o ? 'note'
                                    then o || jsonb_build_object('note', coalesce(pg_temp.wl_0203_clean(o->>'note'), o->>'note')) else o end order by n)
                from jsonb_array_elements(r.review->'observations') with ordinality e(o, n)), '[]'::jsonb)) else '{}'::jsonb end
         || case when jsonb_typeof(r.review->'attention') = 'array' then jsonb_build_object('attention', coalesce((
              select jsonb_agg(a || jsonb_build_object('reason', pg_temp.wl_0203_clean(a->>'reason')) order by n)
                from jsonb_array_elements(r.review->'attention') with ordinality e(a, n)
               where jsonb_typeof(a) = 'object' and not pg_temp.wl_0203_noise(a->>'reason')
                 and pg_temp.wl_0203_clean(a->>'reason') is not null), '[]'::jsonb)) else '{}'::jsonb end
 where concat_ws(' ', r.summary, r.review->>'quality_notes', r.review->'observations', r.review->'attention')
       ~* '\m(mapping|attribution|labell?ed|configured|physical|PKT)\M|\mChannel ?[578]\M|Armory \(ch 6\)';

-- Reports.
update public.report_snapshots s
   set payload = s.payload
     || case when s.payload ? 'ai_summary' then jsonb_build_object('ai_summary', coalesce(pg_temp.wl_0203_clean(s.payload->>'ai_summary'), s.payload->>'ai_summary')) else '{}'::jsonb end
     || case when jsonb_typeof(s.payload->'highlights') = 'array' then jsonb_build_object('highlights', coalesce((
          select jsonb_agg(case when jsonb_typeof(h) = 'string' then to_jsonb(pg_temp.wl_0203_clean(h #>> '{}')) else h end order by n)
            from jsonb_array_elements(s.payload->'highlights') with ordinality e(h, n)
           where not (jsonb_typeof(h) = 'string' and pg_temp.wl_0203_noise(h #>> '{}'))), '[]'::jsonb)) else '{}'::jsonb end
     || case when jsonb_typeof(s.payload->'action_items') = 'array' then jsonb_build_object('action_items', coalesce((
          select jsonb_agg(a || jsonb_build_object('title', pg_temp.wl_0203_clean(a->>'title'), 'body', pg_temp.wl_0203_clean(a->>'body')) order by n)
            from jsonb_array_elements(s.payload->'action_items') with ordinality e(a, n)
           where not pg_temp.wl_0203_noise(concat_ws(' ', a->>'title', a->>'body'))), '[]'::jsonb)) else '{}'::jsonb end
 where s.report_date >= current_date - 45
   and concat_ws(' ', s.payload->>'ai_summary', s.payload->'highlights', s.payload->'action_items')
       ~* '\m(mapping|attribution|labell?ed|configured)\M|\mChannel ?[578]\M|Armory \(ch 6\)';
