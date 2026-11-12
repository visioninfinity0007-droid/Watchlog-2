-- 0226 — Attention stays current (12 Nov 2026).
--
-- Attention kept every open alert until someone clicked it: Al-Khalid had 32 open items back to 4 Nov,
-- including alerts today's rules would never raise (Saturday/Sunday are working days now; the first
-- 30 minutes after closing are staff leaving, 0223).
--   * wl_close_stale_alerts(): an alert nobody acted on for 3 days closes as "not checked"
--     (status resolved, detail.auto_closed = 'not_checked_3_days'); it stays on the Incidents page.
--     Runs every hour (pg_cron).
--   * Once, now: open alert-rule incidents that today's rules would not raise close as
--     detail.auto_closed = 'outside_current_rules'.
--   * wl_notifications: a reviewed moment stays on Attention for 3 days (was 90).

create or replace function public.wl_close_stale_alerts()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  update operations_incidents i
     set status = 'resolved', resolved_at = now(), review_required = false,
         detail = coalesce(i.detail, '{}'::jsonb) || jsonb_build_object('auto_closed', 'not_checked_3_days', 'auto_closed_at', now())
   where i.status in ('open', 'acknowledged')
     and coalesce(i.incident_started_at, i.occurred_at, i.opened_at) < now() - interval '3 days';
  get diagnostics n = row_count;
  return jsonb_build_object('closed_not_checked', n);
end $$;
revoke all on function public.wl_close_stale_alerts() from public, anon, authenticated;
grant execute on function public.wl_close_stale_alerts() to service_role;

-- once: alert-rule incidents that today's working days and the 30-minute grace would not raise
update operations_incidents i
   set status = 'resolved', resolved_at = now(), review_required = false,
       detail = coalesce(i.detail, '{}'::jsonb) || jsonb_build_object('auto_closed', 'outside_current_rules', 'auto_closed_at', now())
 where i.status in ('open', 'acknowledged')
   and i.detail->>'source' = 'detection_rules'
   and i.incident_type in ('after_hours_presence', 'restricted_area_activity')
   and public.wl_site_in_hours(i.site_id, coalesce(i.incident_started_at, i.occurred_at, i.opened_at) - interval '30 minutes');

select public.wl_close_stale_alerts();

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'watchlog-close-stale-alerts';
    perform cron.schedule('watchlog-close-stale-alerts', '23 * * * *', 'select public.wl_close_stale_alerts()');
  end if;
end $$;

-- 0223 wl_notifications, reviewed moments for 3 days.
CREATE OR REPLACE FUNCTION public.wl_notifications(p_site_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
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
        end) || coalesce(' Recognised: '||rn.names||'.', '') as body,
        '/incidents/?site='||i.site_id::text||'&incident='||i.id::text as href,
        -- 0207: incidents that carry the same review note are one item (the latest).
        coalesce('m'||rm.id::text, 'i'||i.id::text) as dedupe_key
      from operations_incidents i
      join sites s on s.id=i.site_id
      left join cameras c on c.id=i.camera_id
      left join lateral (
        select m.id, m.title, m.note from event_review_moments m
         where m.id in (select x::bigint from jsonb_array_elements_text(
                          case when jsonb_typeof(i.detail->'review_moments')='array' then i.detail->'review_moments' else '[]'::jsonb end) x)
           and m.attention in ('medium','high') and m.title is not null
         order by (m.attention='high') desc, m.id desc limit 1) rm on true
      -- 0223: staff recognised (by face or look) at this camera from 10 minutes before to 10 minutes after.
      left join lateral (
        select string_agg(distinct p.display_name, ', ') as names
          from face_sightings fs join people p on p.id=fs.person_id
         where fs.site_id=i.site_id and fs.camera_id=i.camera_id and fs.status='match'
           and fs.seen_at between coalesce(i.incident_started_at,i.occurred_at,i.opened_at) - interval '10 minutes'
                              and coalesce(i.incident_ended_at,i.last_activity_at,i.incident_started_at,i.opened_at) + interval '10 minutes') rn on true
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
        '/reports/?view=yesterday&date='||r.report_date::text||'&site='||r.site_id::text,
        null::text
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
        '/site-health/?site='||f.site_id::text,
        null::text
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
        '/ai/?site='||q.site_id::text||'&conversation='||q.conversation_id::text,
        null::text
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
        '/incidents/?site='||m.site_id::text||'&moment='||m.id::text,
        null::text
      from event_review_moments m
      join sites s on s.id=m.site_id
      where m.tenant_id=v_tenant
        and m.attention in ('medium','high')
        and (p_site_id is null or m.site_id=p_site_id)
        -- 0226: a reviewed moment stays on Attention for 3 days; it stays on the Incidents page.
        and m.reviewed_at >= now()-interval '3 days'
        -- 0205: a moment that belongs to an incident is shown once, as that incident.
        and not exists (select 1 from operations_incidents i2
                         where i2.site_id=m.site_id
                           and i2.detail ? 'review_moments'
                           and i2.detail->'review_moments' @> to_jsonb(m.id))

      union all

      -- 0221: a member of staff stayed 30+ minutes after closing, or came in on a non-working day.
      select
        'people',
        st.id::text||'|'||l.person_id::text||'|'||l.day::text,
        st.id,
        st.name,
        l.last_seen,
        'warning',
        l.name||case when l.working then ' stayed until '||lower(to_char(l.last_seen at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'),'FMHH12:MI am'))
                     else ' was on site on '||trim(to_char(l.day,'Day')) end,
        case when l.working
             then (case when l.minutes_after>=60 then (l.minutes_after/60)::text||'h '||lpad((l.minutes_after%60)::text,2,'0')||'m' else l.minutes_after::text||' min' end)
                  ||' after closing. If this was agreed, you can let them start later tomorrow; if not, ask why they stayed.'
             else 'This is not a working day. Check whether this visit was agreed.' end,
        '/people/?site='||st.id::text||'&tab=today&date='||l.day::text,
        null::text
      from sites st
      cross join lateral public.wl_people_late_stays(st.id, (now() at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'))::date - 13,
                                                      (now() at time zone coalesce(nullif(st.timezone,''),'Asia/Karachi'))::date) l
      where st.tenant_id=v_tenant
        and (p_site_id is null or st.id=p_site_id)
        and exists (select 1 from site_people_settings sp where sp.site_id=st.id and sp.enabled)
    ),
    once as (
      select distinct on (coalesce(feed.dedupe_key, feed.source_kind||':'||feed.source_id)) feed.*
        from feed
       order by coalesce(feed.dedupe_key, feed.source_kind||':'||feed.source_id), feed.created_at desc
    ),
    ranked as (
      select feed.*, (nr.id is not null) as is_read
      from once as feed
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
$$;
