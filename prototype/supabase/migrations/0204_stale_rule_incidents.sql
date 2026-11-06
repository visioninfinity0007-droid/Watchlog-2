-- 0204 — Old rule incidents nobody can act on leave the owner's lists; every kind has an owner title.
--
-- Audit 6 Nov 2026: three incidents from the older rule runtime were still open and counted - a "zone entry"
-- from 17 Sep (its rule is switched off) and two "schedule activity" items from 24 Oct - and Attention named
-- them "Zone Entry" / "Schedule Activity".
--   * wl_incident_title / wl_incident_body: owner words for the rule kinds too.
--   * Data: open or being-checked incidents older than 7 days are closed as "closed automatically: too old
--     to act on" (resolved, with the reason kept in the incident detail). Nothing newer is touched.

create or replace function public.wl_incident_title(p_type text)
returns text language sql immutable as $$
  select case p_type
    when 'after_hours_presence' then 'Someone on site after hours'
    when 'restricted_area_activity' then 'Someone in a restricted area'
    when 'crowd' then 'A crowd gathered'
    when 'object_removed' then 'An item was removed'
    when 'object_left' then 'An item was left behind'
    when 'zone_entry' then 'Someone entered a watched area'
    when 'schedule_activity' then 'Activity outside the set times'
    when 'line_crossing' then 'Someone crossed a counting line'
    when 'dwell' then 'Someone stayed a long time'
    else initcap(replace(coalesce(nullif(p_type,''),'Incident'),'_',' ')) end
$$;

create or replace function public.wl_incident_body(p_type text, p_camera text)
returns text language sql immutable as $$
  select case p_type
    when 'after_hours_presence' then 'Seen at ' || p_camera || ' after working hours.'
    when 'restricted_area_activity' then 'Seen at ' || p_camera || ', a restricted area, after working hours.'
    when 'crowd' then 'Several people together at ' || p_camera || '.'
    when 'object_removed' then 'The camera at ' || p_camera || ' noticed an item being removed.'
    when 'object_left' then 'The camera at ' || p_camera || ' noticed an item left behind.'
    when 'zone_entry' then 'Someone entered the watched area at ' || p_camera || '.'
    when 'schedule_activity' then 'Activity at ' || p_camera || ' outside the times set for it.'
    when 'line_crossing' then 'Someone crossed the counting line at ' || p_camera || '.'
    when 'dwell' then 'Someone stayed a long time at ' || p_camera || '.'
    else 'Something at ' || p_camera || ' needs a look.' end
$$;

-- Data: incidents too old to act on.
update public.operations_incidents i
   set status = 'resolved', resolved_at = now(),
       detail = coalesce(i.detail, '{}'::jsonb) || jsonb_build_object('closed_automatically', 'too_old_to_act_on', 'closed_by_migration', '0204')
 where i.status in ('candidate','open')
   and coalesce(i.incident_started_at, i.opened_at) < now() - interval '7 days';
