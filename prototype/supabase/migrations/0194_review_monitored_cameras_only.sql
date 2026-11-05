-- 0194 — The hourly review looks only at cameras the site monitors.
--
-- Recorders send periodic stills for every input, including inputs that are switched off or were never
-- set up as a WatchLog camera. At Al-Khalid, ch5, ch7 and ch8 are switched off on the recorder
-- (channel_disabled) and not configured, yet 865 of their black stills a day reached the hourly review,
-- and the daily report told the owner to "restore black camera views" on them. Event reviews (0184)
-- already use configured cameras only; the hourly review now does too:
--   * wl_review_hour returns stills from configured cameras only (and still never from cameras
--     excluded from review for privacy).
--   * It says how many inputs were left out and why, so the reviewer does not report them as faults.

create or replace function public.wl_review_hour(p_site_id uuid, p_hour_start timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start);
        v_to timestamptz := date_trunc('hour', p_hour_start) + interval '1 hour';
begin
  return jsonb_build_object(
    'site_id', p_site_id, 'hour_start', v_from, 'hour_end', v_to,
    'timezone', (select timezone from sites where id = p_site_id),
    'stills', coalesce((select jsonb_agg(jsonb_build_object(
        'event_id', n.event_id, 'camera', c.name, 'channel', c.channel, 'camera_purpose', c.purpose,
        'captured_at', n.captured_at, 'capture_source', n.capture_source, 'bytes', n.bytes) order by n.captured_at)
      from snapshots n join cameras c on c.id = n.camera_id
      where n.site_id = p_site_id and n.captured_at >= v_from and n.captured_at < v_to
        and c.is_configured
        and not coalesce(c.image_review_excluded, false)), '[]'::jsonb),
    'private_area_cameras_excluded', (select count(*) from cameras c where c.site_id = p_site_id and c.image_review_excluded),
    -- 0194: recorder inputs that are not monitored cameras (switched off or never set up).
    'unmonitored_inputs_excluded', (select count(*) from cameras c
                                     where c.site_id = p_site_id and not c.is_configured
                                       and coalesce(c.is_canonical, true)
                                       and c.channel !~ '^legacy-profile-'),
    'unmonitored_inputs_note', 'Recorder inputs that are switched off or not set up as cameras are left out. '
                               || 'They are not monitored cameras: never report them as black, dark or faulty.',
    'events_by_type', coalesce((select jsonb_object_agg(event_type, n) from (
        select e.event_type, count(*) n from events e
        where e.site_id = p_site_id and coalesce(e.device_ts, e.received_at) >= v_from and coalesce(e.device_ts, e.received_at) < v_to
        group by 1) q), '{}'::jsonb),
    'monitoring_gaps', coalesce((select jsonb_agg(jsonb_build_object('from', greatest(g.started_at, v_from),
        'to', least(coalesce(g.ended_at, now()), v_to), 'cause', g.cause))
      from agent_unreachable_intervals g
      -- the site's current site PC only: older registrations can leave stale open intervals behind
      where g.site_id = p_site_id
        and g.agent_id = (select a.id from agents a where a.site_id = p_site_id order by a.last_seen_at desc nulls last limit 1)
        and g.started_at < v_to and coalesce(g.ended_at, now()) > v_from), '[]'::jsonb),
    'existing_review', (select jsonb_build_object('summary', r.summary, 'review', r.review, 'updated_at', r.updated_at)
      from chatgpt_hourly_reviews r where r.site_id = p_site_id and r.hour_start = v_from)
  );
end $$;
