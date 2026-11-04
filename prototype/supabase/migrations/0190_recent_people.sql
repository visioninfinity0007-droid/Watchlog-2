-- =====================================================================
-- 0190 — Recent people detected: the owner sees confirmed moments, not raw recorder events.
--
-- Portal audit, 3 Nov 2026: the camera evidence feed listed 300 raw recorder events ("Visual
-- Sample", "Recorddelete · Unassigned camera", "Person · No image"). It was removed; in its
-- place Cameras & Evidence shows the people the minute-level review (0184) confirmed: moments it
-- judged real with at least one person, newest first, each with the recorder view it looked at.
-- False alarms and unclear moments are left out. Cameras excluded from review never appear.
-- =====================================================================

create or replace function public.wl_my_recent_people(p_site_id uuid, p_limit integer default 8)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v_tenant uuid := wl_my_tenant();
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not exists (select 1 from sites where id = p_site_id and tenant_id = v_tenant) then
    raise exception 'not authorized for this site' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'moment_id', m.id,
             'camera', coalesce(c.name, 'Camera'),
             'at', m.started_at, 'until', m.ended_at,
             'people', m.people,
             'attention', m.attention,
             'title', case when m.attention in ('medium','high') then m.title end,
             'has_view', cardinality(m.stills_reviewed) > 0) order by m.started_at desc)
      from (select * from event_review_moments
             where site_id = p_site_id and tenant_id = v_tenant
               and verdict = 'real' and coalesce(people, 0) > 0
               and started_at > now() - interval '24 hours'
             order by started_at desc
             limit least(greatest(coalesce(p_limit, 8), 1), 24)) m
      join cameras c on c.id = m.camera_id and not coalesce(c.image_review_excluded, false)), '[]'::jsonb);
end $$;
revoke all on function public.wl_my_recent_people(uuid, integer) from public, anon;
grant execute on function public.wl_my_recent_people(uuid, integer) to authenticated;

-- The recorder view the review looked at for one confirmed moment of the caller's account.
create or replace function public.wl_my_moment_view(p_moment_id bigint)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_my_tenant();
  v_m event_review_moments;
  v_s snapshots;
begin
  if v_tenant is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select * into v_m from event_review_moments where id = p_moment_id and tenant_id = v_tenant and verdict = 'real';
  if v_m.id is null then
    return null;
  end if;
  if exists (select 1 from cameras c where c.id = v_m.camera_id and coalesce(c.image_review_excluded, false)) then
    return null;
  end if;
  select s.* into v_s from snapshots s
   where s.event_id = any(v_m.stills_reviewed) and s.site_id = v_m.site_id and s.tenant_id = v_tenant
   order by s.captured_at
   limit 1;
  if v_s.id is null then
    return null;
  end if;
  return jsonb_build_object('moment_id', v_m.id, 'captured_at', v_s.captured_at,
                            'content_type', coalesce(v_s.content_type, 'image/jpeg'),
                            'image_b64', encode(v_s.image, 'base64'));
end $$;
revoke all on function public.wl_my_moment_view(bigint) from public, anon;
grant execute on function public.wl_my_moment_view(bigint) to authenticated;
