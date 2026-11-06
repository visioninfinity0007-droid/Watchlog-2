-- 0205 — Counts, severity and Attention follow the review; saved review text uses the owner's words.
--
-- Audit 6 Nov 2026 (after 0200-0204 went live):
--   * "People were seen after working hours 74 times" on 6 Nov: every one was doorway-light glare at Armory
--     Gate or a black night view; the hourly review saw nobody at those cameras. The counts were raw recorder
--     alerts. Now wl_site_working_day_facts leaves out person alerts from any camera-hour where the hourly
--     review saw no one at that camera (people_max 0). Hours with no review keep their alerts. (6 Nov after
--     hours 74 -> 0; 5 Nov 255 -> 205, people staying after 19:00.) The period cache is cleared.
--   * "Critical - Someone in a restricted area" for a person the review rated medium ("worth a look"). The
--     severity now follows the review: high = critical, medium = attention. Data: open detection incidents
--     the review rated medium are set to attention.
--   * Attention listed each case twice (the incident and the review's own item). A reviewed moment that
--     belongs to an incident is now shown once, as that incident, with the review's title and note.
--   * Saved review text said "the configured 7:00 PM closing time", "19:12 PKT", "the view labelled".
--     wl_owner_words() rewrites those; it runs on save (trigger) for reviewed moments and hourly reviews, and
--     once over saved rows.

create or replace function public.wl_owner_words(t text) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare v text := t;
begin
  if v is null then return null; end if;
  v := regexp_replace(v, '\m(views?) labell?ed\M', '\1 of', 'gi');
  v := regexp_replace(v, '\mrecorder-labell?ed\s+', '', 'gi');
  v := regexp_replace(v, '\mconfigured\s+(?=(\d|closing|opening|working|business|office))', '', 'gi');
  v := regexp_replace(v, '\s+PKT\M', '', 'g');
  v := regexp_replace(v, '\s{2,}', ' ', 'g');
  return v;
end $$;

create or replace function public.wl_site_working_day_facts(p_site_id uuid, p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tz text; v_open time; v_close time; v_overnight boolean; v_days int[];
  v_dstart timestamptz; v_dend timestamptz; v_wstart timestamptz; v_wend timestamptz;
  v_working boolean; v_cov jsonb; v_ratio numeric;
begin
  select coalesce(nullif(s.timezone,''),'Asia/Karachi'), bc.open_time, bc.close_time,
         coalesce(bc.overnight,false), coalesce(bc.working_days,'{1,2,3,4,5}')
    into v_tz, v_open, v_close, v_overnight, v_days
    from sites s left join site_business_context bc on bc.site_id = s.id
   where s.id = p_site_id;
  if v_tz is null then
    return null;
  end if;
  if v_open is null or v_close is null then
    return jsonb_build_object('hours_set', false);
  end if;
  v_dstart := (p_date::text || ' 00:00:00')::timestamp at time zone v_tz;
  v_dend := v_dstart + interval '1 day';
  v_working := extract(isodow from p_date)::int = any(v_days);
  v_wstart := (p_date::text || ' ' || v_open::text)::timestamp at time zone v_tz;
  v_wend := case when v_overnight or v_close <= v_open
                 then ((p_date + 1)::text || ' ' || v_close::text)::timestamp at time zone v_tz
                 else (p_date::text || ' ' || v_close::text)::timestamp at time zone v_tz end;
  if v_working and v_wstart < now() then
    begin
      v_cov := wl_site_coverage_report_classes(p_site_id, v_wstart, least(v_wend, now()));
      v_ratio := (v_cov->>'coverage_ratio')::numeric;
    exception when others then
      v_ratio := null;
    end;
  end if;
  return (
    with z as (
      -- 0205: camera-hours where the hourly review saw nobody at that camera.
      select r.hour_start hs, substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$') ch
        from chatgpt_hourly_reviews r
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
       where r.site_id = p_site_id
         and r.hour_start >= v_dstart - interval '1 hour'
         and r.hour_start < greatest(v_dend, case when v_working then v_wend end)
         and jsonb_typeof(o->'people_max') = 'number' and (o->>'people_max')::numeric = 0
    ), d as (
      select e.device_ts at time zone v_tz lt,
             v_working and e.device_ts >= v_wstart and e.device_ts < v_wend in_hours
        from events e join cameras c on c.id = e.camera_id and c.is_configured
       where e.site_id = p_site_id and e.event_type = 'person'
         and e.device_ts >= v_dstart and e.device_ts < greatest(v_dend, case when v_working then v_wend end)
         and not exists (select 1 from z where z.ch = c.channel
                                          and e.device_ts >= z.hs and e.device_ts < z.hs + interval '1 hour')
    ), h as (
      select extract(hour from lt)::int hr, count(*) n, bool_or(in_hours) wh from d group by 1
    )
    select jsonb_build_object(
      'hours_set', true,
      'working_day', v_working,
      'open', to_char(v_open, 'HH24:MI'), 'close', to_char(v_close, 'HH24:MI'),
      'first_in_hours', (select to_char(min(lt), 'HH24:MI') from d where in_hours),
      'last_in_hours', (select to_char(max(lt), 'HH24:MI') from d where in_hours),
      'in_hours_detections', (select count(*) from d where in_hours),
      'after_hours_detections', (select count(*) from d where not in_hours and lt < (p_date + 1)::timestamp),
      'peak_in_hours', (select jsonb_build_object('hour', hr, 'count', n) from h where wh order by n desc, hr limit 1),
      'hourly', coalesce((select jsonb_agg(jsonb_build_object('hour', hr, 'count', n, 'working', wh) order by hr) from h), '[]'::jsonb),
      'working_hours_coverage_ratio', v_ratio,
      'restricted_configured', exists (select 1 from cameras c where c.site_id = p_site_id and c.is_configured
                                                              and public.wl_camera_is_restricted(c.id)))
  );
end $$;
revoke all on function public.wl_site_working_day_facts(uuid, date) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.wl_detection_incident_settle(p_incident_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  i operations_incidents; v_ev bigint[]; v_high boolean; v_medium boolean; v_normal boolean; v_false boolean;
  v_moments bigint[];
begin
  select * into i from operations_incidents where id = p_incident_id for update;
  if i.id is null or coalesce(i.detail->>'source','') <> 'detection_rules'
     or i.incident_type not in ('after_hours_presence','restricted_area_activity','crowd','object_removed','object_left') then
    return 'skipped';
  end if;
  select array_agg(x::bigint) into v_ev from jsonb_array_elements_text(coalesce(i.detail->'event_ids','[]')) x;
  if v_ev is null then return 'skipped'; end if;
  select bool_or(m.attention = 'high'), bool_or(m.attention = 'medium'),
         bool_or(m.verdict in ('real','unclear') and m.attention in ('none','low')),
         bool_and(m.verdict = 'false_alarm'), array_agg(m.id order by m.id)
    into v_high, v_medium, v_normal, v_false, v_moments
    from event_review_moments m
   where m.site_id = i.site_id and m.event_ids && v_ev;
  if v_moments is null then return 'not_reviewed'; end if;

  if v_high or v_medium then
    -- Something an owner must look at: open (again, if the review had settled it), critical when high.
    update operations_incidents
       set status = case when status = 'candidate' or (status = 'resolved' and detail ? 'reviewed_normal') then 'open' else status end,
           resolved_at = case when status = 'resolved' and detail ? 'reviewed_normal' then null else resolved_at end,
           severity = case when v_high then 'critical' else 'attention' end,
           detail = (detail - 'reviewed_normal') || jsonb_build_object('review_attention', case when v_high then 'high' else 'medium' end,
                                                                       'review_moments', to_jsonb(v_moments))
     where id = i.id and (status in ('candidate','open') or (status = 'resolved' and detail ? 'reviewed_normal'));
    if found and i.status = 'resolved' then
      insert into operations_incident_lifecycle_events (incident_id, tenant_id, event_type, occurred_at, detail)
      values (i.id, i.tenant_id, 'touched', now(), jsonb_build_object('action', 'reopened', 'reason', 'review_attention', 'moments', to_jsonb(v_moments)));
    end if;
    return 'open';
  elsif v_false then
    update operations_incidents
       set status = 'dismissed', resolved_at = now(),
           detail = detail || jsonb_build_object('dismissed_by_review', v_moments[array_upper(v_moments,1)])
     where id = i.id and status in ('candidate','open');
    return 'dismissed';
  elsif v_normal then
    update operations_incidents
       set status = 'resolved', resolved_at = now(),
           detail = detail || jsonb_build_object('reviewed_normal', to_jsonb(v_moments))
     where id = i.id and status in ('candidate','open');
    if found then
      insert into operations_incident_lifecycle_events (incident_id, tenant_id, event_type, occurred_at, detail)
      values (i.id, i.tenant_id, 'touched', now(), jsonb_build_object('action', 'resolved', 'reason', 'reviewed_normal', 'moments', to_jsonb(v_moments)));
    end if;
    return 'resolved';
  end if;
  return 'unchanged';
end $function$;

CREATE OR REPLACE FUNCTION public.wl_notifications(p_site_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_tenant uuid := wl_my_tenant();
  v_user uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit,50),1),200);
begin
  if v_tenant is null or v_user is null then
    raise exception 'not authenticated' using errcode='42501';
  end if;

  if p_site_id is not null and not exists(
    select 1 from sites s where s.id=p_site_id and s.tenant_id=v_tenant
  ) then
    raise exception 'site not in your account' using errcode='42501';
  end if;

  return coalesce((
    with feed as (
      select
        'incident'::text as source_kind,
        i.id::text as source_id,
        i.site_id,
        s.name as site_name,
        coalesce(i.incident_started_at,i.occurred_at,i.opened_at) as created_at,
        coalesce(nullif(i.severity,''),'attention') as severity,
        -- 0205: the review's own words when it looked at this incident.
        coalesce(rm.title, public.wl_incident_title(i.incident_type)) as title,
        coalesce(rm.note, case
          when c.name is not null then public.wl_incident_body(i.incident_type, public.wl_camera_label(c.id))
          else 'Activity at this site needs review.'
        end) as body,
        '/incidents/?site='||i.site_id::text||'&incident='||i.id::text as href
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      left join lateral (
        select m.title, m.note from event_review_moments m
         where m.id in (select x::bigint from jsonb_array_elements_text(
                          case when jsonb_typeof(i.detail->'review_moments')='array' then i.detail->'review_moments' else '[]'::jsonb end) x)
           and m.attention in ('medium','high') and m.title is not null
         order by (m.attention='high') desc, m.id desc limit 1) rm on true
      where i.tenant_id=v_tenant
        and (p_site_id is null or i.site_id=p_site_id)
        -- 0198/0202: only incidents the review opened (or nobody reviewed within 30 minutes); resolved, dismissed,
        -- acknowledged and still-being-checked ones
        -- leave Attention. The review's own medium/high items are listed below with their title and note.
        and i.status = 'open'
        and coalesce(i.incident_started_at,i.occurred_at,i.opened_at) >= now()-interval '90 days'

      union all

      select
        'report',
        r.id::text,
        r.site_id,
        s.name,
        r.generated_at,
        'info',
        'Daily report ready',
        'The WatchLog report for '||to_char(r.report_date,'FMDD FMMonth YYYY')||' is ready.',
        '/reports/?view=yesterday&date='||r.report_date::text||'&site='||r.site_id::text
      from report_snapshots r
      join sites s on s.id=r.site_id
      where r.tenant_id=v_tenant
        and (p_site_id is null or r.site_id=p_site_id)
        and r.generated_at >= now()-interval '90 days'

      union all

      select
        'health',
        f.id::text,
        f.site_id,
        s.name,
        f.opened_at,
        coalesce(nullif(f.severity,''),'warning'),
        case
          when f.fault_type='camera_input_unused'
            then 'No camera connected to input '||coalesce(c.physical_channel,c.channel,'')
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_offline'
            then public.wl_camera_label(c.id)||': camera disconnected'
          when f.camera_id is not null and c.name is not null and f.fault_type='camera_not_verified'
            then public.wl_camera_label(c.id)||': status not confirmed'
          when f.camera_id is not null and c.name is not null
            then public.wl_camera_label(c.id)||' needs attention'
          else 'Site health needs attention'
        end,
        case
          when f.fault_type='camera_input_unused'
            then 'The recorder shows no camera on this input. Switch the input off, or tell WatchLog a camera should be here.'
          when f.fault_type='camera_offline'
            then 'The recorder has lost this camera. Check the camera''s power and cable.'
          when f.fault_type='camera_not_verified'
            then 'WatchLog could not confirm this camera''s status recently.'
          else initcap(replace(coalesce(nullif(f.fault_type,''),nullif(f.reason_code,''),'Monitoring issue'),'_',' '))
        end,
        '/site-health/?site='||f.site_id::text
      from operational_faults f
      join sites s on s.id=f.site_id
      left join cameras c on c.id=f.camera_id
      where f.tenant_id=v_tenant
        and f.state<>'resolved'
        and (p_site_id is null or f.site_id=p_site_id)
        and f.opened_at >= now()-interval '90 days'

      union all

      -- 0181: an answered Ask WatchLog review request, for the person who asked.
      select
        'answer',
        q.id::text,
        q.site_id,
        s.name,
        q.answered_at,
        'info',
        'Your question has been answered',
        left(q.question,140),
        '/ai/?site='||q.site_id::text||'&conversation='||q.conversation_id::text
      from review_requests q
      join sites s on s.id=q.site_id
      where q.tenant_id=v_tenant
        and q.user_id=v_user
        and q.status='answered'
        and (p_site_id is null or q.site_id=p_site_id)
        and q.answered_at >= now()-interval '90 days'

      union all

      -- 0184: a reviewed moment that needs attention, for everyone at the site.
      select
        'review',
        m.id::text,
        m.site_id,
        s.name,
        m.reviewed_at,
        case when m.attention='high' then 'critical' else 'warning' end,
        m.title,
        m.note,
        '/incidents/?site='||m.site_id::text||'&moment='||m.id::text
      from event_review_moments m
      join sites s on s.id=m.site_id
      where m.tenant_id=v_tenant
        and m.attention in ('medium','high')
        and (p_site_id is null or m.site_id=p_site_id)
        and m.reviewed_at >= now()-interval '90 days'
        -- 0205: a moment that belongs to an incident is shown once, as that incident.
        and not exists (select 1 from operations_incidents i2
                         where i2.site_id=m.site_id
                           and i2.detail ? 'review_moments'
                           and i2.detail->'review_moments' @> to_jsonb(m.id))
    ),
    ranked as (
      select feed.*, (nr.id is not null) as is_read
      from feed
      left join notification_reads nr
        on nr.tenant_id=v_tenant
       and nr.user_id=v_user
       and nr.source_kind=feed.source_kind
       and nr.source_id=feed.source_id
      order by feed.created_at desc
      limit v_limit
    )
    select jsonb_agg(jsonb_build_object(
      'kind',source_kind,
      'id',source_id,
      'site_id',site_id,
      'site_name',site_name,
      'created_at',created_at,
      'severity',severity,
      'title',title,
      'body',body,
      'href',href,
      'read',is_read
    ) order by created_at desc)
    from ranked
  ),'[]'::jsonb);
end
$function$;

create or replace function public.wl_owner_words_moment() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.title := wl_owner_words(new.title);
  new.note := wl_owner_words(new.note);
  return new;
end $$;
drop trigger if exists wl_owner_words_moment on public.event_review_moments;
create trigger wl_owner_words_moment before insert or update of title, note on public.event_review_moments
  for each row execute function public.wl_owner_words_moment();

create or replace function public.wl_owner_words_hour() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.summary := wl_owner_words(new.summary);
  if new.review is not null then
    new.review := wl_owner_words(new.review::text)::jsonb;
  end if;
  return new;
end $$;
drop trigger if exists wl_owner_words_hour on public.chatgpt_hourly_reviews;
create trigger wl_owner_words_hour before insert or update of summary, review on public.chatgpt_hourly_reviews
  for each row execute function public.wl_owner_words_hour();

-- Data.
truncate public.daily_intelligence_cache;

update public.operations_incidents
   set severity = 'attention'
 where status in ('open','candidate','acknowledged')
   and detail->>'source' = 'detection_rules'
   and detail->>'review_attention' = 'medium'
   and severity = 'critical';

update public.event_review_moments
   set title = wl_owner_words(title), note = wl_owner_words(note)
 where coalesce(title,'') || ' ' || coalesce(note,'') ~* '\m(labell?ed|configured)\M|PKT';

update public.chatgpt_hourly_reviews
   set summary = summary
 where hour_start > now() - interval '45 days'
   and (coalesce(summary,'') || ' ' || coalesce(review::text,'')) ~* '\m(labell?ed|configured)\M|PKT';
