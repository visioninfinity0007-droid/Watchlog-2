-- 0173 - Image review on for every current and future site; private-area cameras never reviewed.
--
-- Operator decision (2026-10-27): the ChatGPT review routines review camera stills for ALL sites, now
-- and for every site created later. The privacy boundary moves to the camera: stills from private
-- areas (lockers, changing rooms, washrooms, prayer rooms) are never handed out, enforced here and
-- not by the model. A camera is excluded automatically from its name/purpose, and an operator can
-- set cameras.image_review_excluded by hand for any other camera.

-- 1. Camera-level exclusion
alter table public.cameras add column if not exists image_review_excluded boolean not null default false;

create or replace function public.wl_camera_is_private_area(p_name text, p_purpose text)
returns boolean language sql immutable as $$
  select (coalesce(p_name, '') || ' ' || coalesce(p_purpose, ''))
         ~* '(locker|masjid|mosque|prayer|namaz|wash ?room|toilet|restroom|bath ?room|chang(e|ing) ?room|dressing)'
$$;

create or replace function public.wl_camera_private_area_default()
returns trigger language plpgsql as $$
begin
  if public.wl_camera_is_private_area(new.name, new.purpose) then
    new.image_review_excluded := true;
  end if;
  return new;
end $$;

drop trigger if exists trg_camera_private_area on public.cameras;
create trigger trg_camera_private_area before insert or update of name, purpose on public.cameras
  for each row execute function public.wl_camera_private_area_default();

update public.cameras set image_review_excluded = true
 where not image_review_excluded and public.wl_camera_is_private_area(name, purpose);

-- 2. Image review allowed for every site, and by default for new sites
alter table public.ai_site_egress_policy alter column external_egress_allowed set default true;

insert into public.ai_site_egress_policy (site_id, external_egress_allowed)
select id, true from public.sites
on conflict (site_id) do update set external_egress_allowed = true, updated_at = now()
 where not public.ai_site_egress_policy.external_egress_allowed;

create or replace function public.wl_site_default_image_review()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into ai_site_egress_policy (site_id, external_egress_allowed) values (new.id, true)
  on conflict (site_id) do nothing;
  return new;
end $$;

drop trigger if exists trg_site_default_image_review on public.sites;
create trigger trg_site_default_image_review after insert on public.sites
  for each row execute function public.wl_site_default_image_review();

-- 3. The review connector never lists or returns stills from excluded cameras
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
      from snapshots n left join cameras c on c.id = n.camera_id
      where n.site_id = p_site_id and n.captured_at >= v_from and n.captured_at < v_to
        and not coalesce(c.image_review_excluded, false)), '[]'::jsonb),
    'private_area_cameras_excluded', (select count(*) from cameras c where c.site_id = p_site_id and c.image_review_excluded),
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

create or replace function public.wl_review_still(p_event_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_site uuid; v_excluded boolean;
begin
  select n.site_id, coalesce(c.image_review_excluded, false) into v_site, v_excluded
    from snapshots n left join cameras c on c.id = n.camera_id where n.event_id = p_event_id;
  if v_site is null then raise exception 'unknown still' using errcode = '42704'; end if;
  perform wl_review_site_guard(v_site);
  if v_excluded then raise exception 'this camera covers a private area and is never reviewed' using errcode = '42501'; end if;
  return (select jsonb_build_object('event_id', n.event_id, 'site_id', n.site_id, 'camera', c.name, 'channel', c.channel,
            'captured_at', n.captured_at, 'content_type', n.content_type, 'image_b64', encode(n.image, 'base64'))
          from snapshots n left join cameras c on c.id = n.camera_id where n.event_id = p_event_id);
end $$;
