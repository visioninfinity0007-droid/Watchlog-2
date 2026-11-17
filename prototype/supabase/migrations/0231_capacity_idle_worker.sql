-- 0231 — Capacity: an idle face recognition worker is not a limit (17 Nov 2026).
-- 0230 divided the worker's cap by its use; at ~0% use that gave 42,000 cameras. Under 2% of a core it now
-- has no camera limit and says it is nearly idle. A limit that cannot be worked out is now empty, not 0.

create or replace function public.wl_platform_capacity()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s platform_capacity_settings;
  v_sites int; v_cams int; v_cps numeric;
  v_snap_cam_day numeric; v_ev_cam_day numeric; v_ev_row numeric; v_views_cam_hour numeric;
  v_snap_bytes numeric; v_db_bytes numeric;
  v_last platform_server_samples; v_n int;
  v_cpu_p90 numeric; v_mem_min numeric; v_wl_cpu numeric; v_wl_mem numeric; v_pw_p90 numeric; v_pw_lim numeric; v_swap_max numeric;
  v_res jsonb := '[]'::jsonb; v_r jsonb; v_cap numeric; v_per_cam numeric; v_head numeric;
begin
  if public.wl_platform_role() is null then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into s from platform_capacity_settings where id;

  -- Live sites: sent anything in the last 14 days (test sites with nothing coming in are left out).
  with live as (
    select si.id, (select count(*) from cameras c where c.site_id = si.id and c.is_configured) cams
      from sites si
     where exists (select 1 from events e where e.site_id = si.id and e.device_ts > now() - interval '14 days'))
  select count(*), coalesce(sum(cams), 0) into v_sites, v_cams from live where cams > 0;
  v_cps := case when v_sites > 0 then round(v_cams::numeric / v_sites, 1) else 8 end;

  -- Busy-day rates per camera (90th percentile day per site, last 14 days), weighted by cameras.
  with live as (
    select si.id, (select count(*) from cameras c where c.site_id = si.id and c.is_configured) cams
      from sites si
     where exists (select 1 from events e where e.site_id = si.id and e.device_ts > now() - interval '14 days')),
  snap as (
    select x.site_id, date_trunc('day', x.captured_at) d, sum(x.bytes)::numeric b
      from snapshots x join live l on l.id = x.site_id
     where x.captured_at > now() - interval '14 days' group by 1, 2),
  ev as (
    select e.site_id, date_trunc('day', e.device_ts) d, count(*)::numeric n
      from events e join live l on l.id = e.site_id
     where e.device_ts > now() - interval '14 days' group by 1, 2),
  per_site as (
    select l.id, l.cams,
           (select percentile_cont(0.9) within group (order by b) from snap where snap.site_id = l.id) snap_b,
           (select percentile_cont(0.9) within group (order by n) from ev where ev.site_id = l.id) ev_n
      from live l where l.cams > 0)
  select sum(coalesce(snap_b, 0)) / nullif(sum(cams), 0), sum(coalesce(ev_n, 0)) / nullif(sum(cams), 0)
    into v_snap_cam_day, v_ev_cam_day from per_site;

  select pg_total_relation_size('public.events')::numeric / greatest(reltuples, 1) into v_ev_row
    from pg_class where oid = 'public.events'::regclass;

  -- ChatGPT: camera views opened per camera in a busy hour (90th percentile site-hour, last 14 days),
  -- hourly review and event review together.
  with live as (
    select si.id, (select count(*) from cameras c where c.site_id = si.id and c.is_configured) cams
      from sites si
     where exists (select 1 from events e where e.site_id = si.id and e.device_ts > now() - interval '14 days')),
  v as (
    select r.site_id, date_trunc('hour', r.created_at) h, coalesce(cardinality(r.stills_reviewed), 0) n
      from chatgpt_hourly_reviews r where r.created_at > now() - interval '14 days'
    union all
    select m.site_id, date_trunc('hour', m.reviewed_at), coalesce(cardinality(m.stills_reviewed), 0)
      from event_review_moments m where m.reviewed_at > now() - interval '14 days'),
  sh as (select v.site_id, v.h, sum(v.n)::numeric / l.cams per_cam
           from v join live l on l.id = v.site_id and l.cams > 0 group by v.site_id, v.h, l.cams)
  select percentile_cont(0.9) within group (order by per_cam) into v_views_cam_hour from sh;

  select coalesce(sum(bytes), 0) into v_snap_bytes from snapshots;
  v_db_bytes := pg_database_size(current_database());

  select * into v_last from platform_server_samples order by sampled_at desc limit 1;
  select count(*), percentile_cont(0.9) within group (order by cpu_busy_pct), min(mem_available_mb), avg(watchlog_cpu_pct),
         avg(watchlog_mem_mb), percentile_cont(0.9) within group (order by people_worker_cpu_pct), max(people_worker_cpu_limit),
         max(swap_used_mb)
    into v_n, v_cpu_p90, v_mem_min, v_wl_cpu, v_wl_mem, v_pw_p90, v_pw_lim, v_swap_max
    from platform_server_samples where sampled_at > now() - interval '24 hours';

  -- Storage: camera views for the retention period + detections for the planning period, per camera.
  v_per_cam := coalesce(v_snap_cam_day, 0) * s.planning_retention_days + coalesce(v_ev_cam_day, 0) * coalesce(v_ev_row, 900) * s.events_keep_days;
  if v_last.sampled_at is not null and v_per_cam > 0 then
    v_head := (v_last.disk_free_gb - v_last.disk_total_gb * s.disk_reserve_pct / 100.0) * 1073741824
              - greatest(0, v_cams * coalesce(v_snap_cam_day, 0) * s.planning_retention_days - v_snap_bytes);
    v_cap := v_cams + v_head / v_per_cam;
  else v_cap := null; end if;
  v_res := v_res || jsonb_build_object('key', 'storage', 'label', 'Storage',
    'cameras_max', case when v_cap is not null then floor(greatest(v_cap, 0)) end,
    'used', case when v_last.sampled_at is not null then round(v_last.disk_total_gb - v_last.disk_free_gb, 1) end,
    'total', round(v_last.disk_total_gb, 1), 'unit', 'GB',
    'per_camera', round(v_per_cam / 1048576), 'per_camera_unit', 'MB kept per camera',
    'basis', format('%s MB of camera views per camera per busy day kept %s days, plus %s detections a day kept %s days; %s%% of the disk held back.',
                    round(coalesce(v_snap_cam_day, 0) / 1048576, 1), s.planning_retention_days, round(coalesce(v_ev_cam_day, 0)), s.events_keep_days, s.disk_reserve_pct),
    'scale', 'A bigger disk, or moving camera views to object storage.');

  -- Memory: the lowest free memory in the last 24 hours, less a reserve; WatchLog's memory per live camera.
  v_per_cam := case when v_cams > 0 then v_wl_mem / v_cams end;
  v_cap := case when v_n > 0 and v_per_cam > 0 then v_cams + (v_mem_min - s.mem_reserve_mb) / v_per_cam end;
  v_res := v_res || jsonb_build_object('key', 'memory', 'label', 'Memory',
    'cameras_max', case when v_cap is not null then floor(greatest(v_cap, 0)) end,
    'used', case when v_last.sampled_at is not null then round((v_last.mem_total_mb - v_last.mem_available_mb) / 1024.0, 1) end,
    'total', round(v_last.mem_total_mb / 1024.0, 1), 'unit', 'GB',
    'per_camera', round(v_per_cam), 'per_camera_unit', 'MB per camera',
    'basis', format('Lowest free memory in 24 hours %s MB, %s MB held back; WatchLog uses %s MB for %s cameras (assumed to grow in step).%s',
                    round(v_mem_min), s.mem_reserve_mb, round(v_wl_mem), v_cams,
                    case when coalesce(v_swap_max, 0) > 1024 then format(' The server is using %s MB of swap: memory is already tight.', round(v_swap_max)) else '' end),
    'scale', 'More RAM, or moving the other apps on this server elsewhere.');

  -- CPU: busy hours (90th percentile) of the whole machine against the target; WatchLog's CPU per camera.
  v_per_cam := case when v_cams > 0 then v_wl_cpu / v_cams end;
  v_cap := case when v_n > 0 and v_per_cam > 0
                then v_cams + (v_last.cpu_cores * 100.0 * s.cpu_target_pct / 100.0 - v_cpu_p90 * v_last.cpu_cores) / v_per_cam end;
  v_res := v_res || jsonb_build_object('key', 'cpu', 'label', 'Processor',
    'cameras_max', case when v_cap is not null then floor(greatest(v_cap, 0)) end,
    'used', round(v_cpu_p90), 'total', s.cpu_target_pct, 'unit', '% busy',
    'per_camera', round(v_per_cam, 1), 'per_camera_unit', '% of a core per camera',
    'basis', format('%s cores; the machine is %s%% busy in busy moments (target %s%%). WatchLog uses %s%% of a core for %s cameras.',
                    v_last.cpu_cores, round(v_cpu_p90), s.cpu_target_pct, round(v_wl_cpu), v_cams),
    'scale', 'More cores, or moving the other apps on this server elsewhere.');

  -- Face recognition worker: its own CPU cap.
  -- 0231: a nearly idle worker (under 2% of a core) cannot be scaled up into a limit (it gave 42,000 cameras).
  v_cap := case when v_pw_p90 >= 2 and v_pw_lim > 0 then v_cams * (v_pw_lim * 100 * 0.8) / v_pw_p90 end;
  v_res := v_res || jsonb_build_object('key', 'faces', 'label', 'Face recognition',
    'cameras_max', case when v_cap is not null then floor(greatest(v_cap, 0)) end,
    'used', round(v_pw_p90), 'total', round(v_pw_lim * 100), 'unit', '% of a core',
    'basis', case when coalesce(v_pw_p90, 0) < 2
      then format('The face recognition worker may use %s cores and is nearly idle (%s%% of a core), so it is not a limit yet.', v_pw_lim, round(coalesce(v_pw_p90, 0), 1))
      else format('The face recognition worker may use %s cores; in busy moments it uses %s%% of a core for %s cameras (planned up to 80%% of its cap).',
                  v_pw_lim, round(coalesce(v_pw_p90, 0)), v_cams) end,
    'scale', 'Raise the worker''s CPU cap or run a second worker.');

  -- ChatGPT reviews.
  v_cap := case when v_views_cam_hour > 0 then s.chatgpt_runs_per_hour * s.chatgpt_views_per_run / v_views_cam_hour end;
  v_res := v_res || jsonb_build_object('key', 'chatgpt', 'label', 'ChatGPT reviews',
    'cameras_max', case when v_cap is not null then floor(greatest(v_cap, 0)) end,
    'used', round(v_views_cam_hour * v_cams), 'total', s.chatgpt_runs_per_hour * s.chatgpt_views_per_run, 'unit', 'camera views an hour',
    'per_camera', round(v_views_cam_hour, 1), 'per_camera_unit', 'views per camera in a busy hour',
    'basis', format('%s scheduled runs an hour, each opening up to %s camera views; a busy hour needs %s views per camera (hourly and event review together).',
                    s.chatgpt_runs_per_hour, s.chatgpt_views_per_run, round(coalesce(v_views_cam_hour, 0), 1)),
    'scale', 'A second ChatGPT account for half the sites, or fewer views per camera.');

  v_res := (select jsonb_agg(r || jsonb_build_object('sites_max', floor((r->>'cameras_max')::numeric / v_cps)))
              from jsonb_array_elements(v_res) r);

  return jsonb_build_object(
    'generated_at', now(),
    'live', jsonb_build_object('sites', v_sites, 'cameras', v_cams, 'cameras_per_site', v_cps,
                               'camera_views_gb', round(v_snap_bytes / 1073741824.0, 2), 'database_gb', round(v_db_bytes / 1073741824.0, 2)),
    'server', case when v_last.sampled_at is null then null else jsonb_build_object(
      'sampled_at', v_last.sampled_at, 'samples_24h', v_n, 'cpu_cores', v_last.cpu_cores, 'cpu_busy_pct', v_last.cpu_busy_pct,
      'cpu_busy_p90_24h', round(v_cpu_p90), 'load15', v_last.load15,
      'mem_total_mb', v_last.mem_total_mb, 'mem_available_mb', v_last.mem_available_mb, 'mem_available_min_24h', v_mem_min,
      'swap_used_mb', v_last.swap_used_mb, 'disk_total_gb', v_last.disk_total_gb, 'disk_free_gb', v_last.disk_free_gb,
      'watchlog_mem_mb', v_last.watchlog_mem_mb, 'watchlog_cpu_pct', v_last.watchlog_cpu_pct) end,
    'resources', v_res,
    'bottleneck', (select r from jsonb_array_elements(v_res) r where r->>'cameras_max' is not null
                    order by (r->>'cameras_max')::numeric limit 1),
    'settings', to_jsonb(s) - 'id');
end $$;
