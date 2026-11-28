-- Preserve reviewer ACL and scope. Offer usable evidence first; do not attach private-camera frames.
create or replace function public.wl_review_pending_events(p_site_id uuid, p_minutes integer default 60,
                                                           p_limit integer default 12, p_frames integer default 4)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_since timestamptz := now() - make_interval(mins => least(greatest(coalesce(p_minutes,60),5),240));
  v_limit int := least(greatest(coalesce(p_limit,12),1),200);
  v_frames int := least(greatest(coalesce(p_frames,4),1),8);
begin
  return (
    with d as (
      select u.* from public.wl_review_unreviewed_detections(p_site_id, v_since) u
    ),
    marked as (
      select d.*, case when lag(d.at) over w is null
                         or d.at - lag(d.at) over w > interval '2 minutes' then 1 else 0 end newgrp
        from d window w as (partition by d.camera_id order by d.at, d.event_id)
    ),
    grouped as (
      select m.*, sum(m.newgrp) over (partition by m.camera_id order by m.at, m.event_id
                                      rows unbounded preceding) grp
        from marked m
    ),
    moments as (
      select g.camera_id, g.grp, min(g.at) started_at, max(g.at) ended_at,
             array_agg(g.event_id order by g.at, g.event_id) event_ids
        from grouped g group by g.camera_id, g.grp
    ),
    framed as (
      select mo.*,
             (select coalesce(array_agg(f.event_id order by f.captured_at), '{}')
                from (select distinct on (n.event_id) n.event_id, n.captured_at
                        from public.snapshots n
                       where n.site_id = p_site_id and n.camera_id = mo.camera_id
                           and n.image is not null and octet_length(n.image) > 0
                           and not exists (select 1 from cameras c where c.id = n.camera_id and c.image_review_excluded)
                         and (n.event_id = any(mo.event_ids)
                              or n.captured_at between mo.started_at - interval '1 minute'
                                                   and mo.ended_at + interval '3 minutes')) f) frames
        from moments mo
    ),
    picked as (
      select fr.*,
             case when cardinality(fr.frames) <= v_frames then fr.frames
                    when v_frames = 1 then array[fr.frames[1 + (cardinality(fr.frames)-1)/2]]
                  else (select array_agg(fr.frames[1 + round(i * (cardinality(fr.frames) - 1)::numeric
                                                             / (v_frames - 1))::int] order by i)
                          from generate_series(0, v_frames - 1) i) end chosen
        from framed fr
    )
    select jsonb_build_object(
      'site_id', p_site_id,
      'timezone', (select timezone from sites where id = p_site_id),
      'window_from', v_since,
      'pending_moments', (select count(*) from picked),
      'moments', coalesce((select jsonb_agg(jsonb_build_object(
          'camera', coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', ''),
          'camera_purpose', c.purpose,
          'started_at', p.started_at, 'ended_at', p.ended_at,
          'event_ids', to_jsonb(p.event_ids),
          'detections', (select jsonb_object_agg(t, n) from (
                           select e.event_type t, count(*) n from events e where e.id = any(p.event_ids)
                           group by 1) q),
          'frames', to_jsonb(coalesce(p.chosen, '{}')),
          'frames_available', cardinality(p.frames)) order by p.started_at)
          from (select * from picked order by (cardinality(frames) > 0) desc, started_at desc limit v_limit) p
          left join cameras c on c.id = p.camera_id), '[]'::jsonb)
    )
  );
end $$;
