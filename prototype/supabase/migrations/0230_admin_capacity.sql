-- 0230 — Admin > Capacity: how many cameras and sites this server and the ChatGPT reviews can hold (16 Nov 2026).
--
-- The admin needs to know when to scale. Everything is worked out from what the platform actually does:
--   * Server: a host job (/opt/watchlog-local/capacity/sample.sh, every 10 minutes) records CPU, memory,
--     swap and disk, plus what the WatchLog containers use (wl_platform_record_server_sample). The server is
--     shared with other apps, so headroom is what is free on the whole machine, not WatchLog's share.
--   * Storage: camera views per camera per day (busy days, last 14 days) kept for the planning retention,
--     plus detections kept for the planning period (they are never pruned today).
--   * ChatGPT: camera views the review routines open per camera in a busy hour, against what the scheduled
--     runs can open in an hour (runs per hour x views per run; the measured largest run so far is 159 views).
-- Each resource gives a camera limit; the smallest is the bottleneck. Sites = cameras / cameras per live site.
-- Readable by every platform role; the planning settings are changed by platform owners and admins only.

create table if not exists public.platform_server_samples (
  sampled_at timestamptz primary key default now(),
  cpu_cores integer not null,
  cpu_busy_pct numeric,                 -- whole machine, % of all cores, measured over a few seconds
  load15 numeric,
  mem_total_mb integer,
  mem_available_mb integer,
  swap_used_mb integer,
  disk_total_gb numeric,
  disk_free_gb numeric,
  watchlog_cpu_pct numeric,             -- WatchLog containers, % of one core (docker stats)
  watchlog_mem_mb integer,
  people_worker_cpu_pct numeric,        -- face recognition worker, % of one core
  people_worker_cpu_limit numeric       -- its CPU cap in cores
);
alter table public.platform_server_samples enable row level security;
revoke all on table public.platform_server_samples from public, anon, authenticated;

create table if not exists public.platform_capacity_settings (
  id boolean primary key default true check (id),
  chatgpt_runs_per_hour integer not null default 4 check (chatgpt_runs_per_hour between 1 and 60),
  chatgpt_views_per_run integer not null default 150 check (chatgpt_views_per_run between 10 and 5000),
  planning_retention_days integer not null default 30 check (planning_retention_days between 1 and 365),
  events_keep_days integer not null default 365 check (events_keep_days between 30 and 3650),
  disk_reserve_pct integer not null default 15 check (disk_reserve_pct between 0 and 60),
  cpu_target_pct integer not null default 70 check (cpu_target_pct between 20 and 95),
  mem_reserve_mb integer not null default 2048 check (mem_reserve_mb between 0 and 65536),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.platform_capacity_settings enable row level security;
revoke all on table public.platform_capacity_settings from public, anon, authenticated;
insert into public.platform_capacity_settings (id) values (true) on conflict (id) do nothing;

-- Called by the host job as the database admin (not granted to API roles).
create or replace function public.wl_platform_record_server_sample(p jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into platform_server_samples (cpu_cores, cpu_busy_pct, load15, mem_total_mb, mem_available_mb, swap_used_mb,
                                       disk_total_gb, disk_free_gb, watchlog_cpu_pct, watchlog_mem_mb,
                                       people_worker_cpu_pct, people_worker_cpu_limit)
  values ((p->>'cpu_cores')::int, (p->>'cpu_busy_pct')::numeric, (p->>'load15')::numeric,
          (p->>'mem_total_mb')::int, (p->>'mem_available_mb')::int, (p->>'swap_used_mb')::int,
          (p->>'disk_total_gb')::numeric, (p->>'disk_free_gb')::numeric,
          (p->>'watchlog_cpu_pct')::numeric, (p->>'watchlog_mem_mb')::int,
          (p->>'people_worker_cpu_pct')::numeric, (p->>'people_worker_cpu_limit')::numeric)
  on conflict (sampled_at) do nothing;
  delete from platform_server_samples where sampled_at < now() - interval '30 days';
end $$;
revoke all on function public.wl_platform_record_server_sample(jsonb) from public, anon, authenticated;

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
    'cameras_max', floor(greatest(v_cap, 0)),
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
    'cameras_max', floor(greatest(v_cap, 0)),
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
    'cameras_max', floor(greatest(v_cap, 0)),
    'used', round(v_cpu_p90), 'total', s.cpu_target_pct, 'unit', '% busy',
    'per_camera', round(v_per_cam, 1), 'per_camera_unit', '% of a core per camera',
    'basis', format('%s cores; the machine is %s%% busy in busy moments (target %s%%). WatchLog uses %s%% of a core for %s cameras.',
                    v_last.cpu_cores, round(v_cpu_p90), s.cpu_target_pct, round(v_wl_cpu), v_cams),
    'scale', 'More cores, or moving the other apps on this server elsewhere.');

  -- Face recognition worker: its own CPU cap.
  v_cap := case when v_pw_p90 > 0 and v_pw_lim > 0 then v_cams * (v_pw_lim * 100 * 0.8) / v_pw_p90 end;
  v_res := v_res || jsonb_build_object('key', 'faces', 'label', 'Face recognition',
    'cameras_max', floor(greatest(v_cap, 0)),
    'used', round(v_pw_p90), 'total', round(v_pw_lim * 100), 'unit', '% of a core',
    'basis', format('The face recognition worker may use %s cores; in busy moments it uses %s%% of a core for %s cameras (planned up to 80%% of its cap).',
                    v_pw_lim, round(coalesce(v_pw_p90, 0)), v_cams),
    'scale', 'Raise the worker''s CPU cap or run a second worker.');

  -- ChatGPT reviews.
  v_cap := case when v_views_cam_hour > 0 then s.chatgpt_runs_per_hour * s.chatgpt_views_per_run / v_views_cam_hour end;
  v_res := v_res || jsonb_build_object('key', 'chatgpt', 'label', 'ChatGPT reviews',
    'cameras_max', floor(greatest(v_cap, 0)),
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
revoke all on function public.wl_platform_capacity() from public, anon;
grant execute on function public.wl_platform_capacity() to authenticated;

create or replace function public.wl_platform_capacity_settings_update(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(public.wl_platform_role(), '') not in ('platform_owner', 'platform_admin') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update platform_capacity_settings set
    chatgpt_runs_per_hour = coalesce((p->>'chatgpt_runs_per_hour')::int, chatgpt_runs_per_hour),
    chatgpt_views_per_run = coalesce((p->>'chatgpt_views_per_run')::int, chatgpt_views_per_run),
    planning_retention_days = coalesce((p->>'planning_retention_days')::int, planning_retention_days),
    events_keep_days = coalesce((p->>'events_keep_days')::int, events_keep_days),
    disk_reserve_pct = coalesce((p->>'disk_reserve_pct')::int, disk_reserve_pct),
    cpu_target_pct = coalesce((p->>'cpu_target_pct')::int, cpu_target_pct),
    mem_reserve_mb = coalesce((p->>'mem_reserve_mb')::int, mem_reserve_mb),
    updated_at = now(), updated_by = auth.uid()
  where id;
  return public.wl_platform_capacity();
end $$;
revoke all on function public.wl_platform_capacity_settings_update(jsonb) from public, anon;
grant execute on function public.wl_platform_capacity_settings_update(jsonb) to authenticated;
