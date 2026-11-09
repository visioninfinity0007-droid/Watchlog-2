-- 0217 — Journeys can no longer loop forever (daily reports missing for 7 Nov 2026).
--
-- wl_derive_journeys links each presence episode to its best predecessor on another camera
-- (p.ended_at <= e.started_at), then walks the links with a recursive CTE. Two zero-length
-- episodes at the same instant on different cameras each satisfied that test for the other,
-- so the walk never ended: on 8 Nov the report runner's query for HASCO's 7 Nov filled the
-- server disk (pgsql_tmp), the run aborted and every later site got no 7 Nov report.
--
-- Fix: predecessors must also be strictly earlier by (started_at, id) — a total order, so the
-- links form no cycle — with a deterministic tie-break, plus a depth cap on the walk as a
-- second guard. Everything else is 0080 unchanged.

create or replace function public.wl_derive_journeys(
  p_site_id uuid, p_from timestamptz, p_to timestamptz, p_hop_gap_seconds integer default 300
) returns integer
language plpgsql security definer set search_path = public as $$
declare v_rows integer; v_topo boolean;
begin
  v_topo := exists (select 1 from camera_topology where site_id = p_site_id);
  -- No window-delete: the upsert below refreshes each journey on its STABLE identity
  -- (site, object_class, start, first camera), so re-derivation keeps the same id (no churn).
  -- Events are append-only, so a journey present in a prior run stays valid.

  with recursive e as (
    select ep.id, ep.tenant_id, ep.site_id, ep.camera_id, ep.object_class, ep.started_at, ep.ended_at,
           coalesce(c.name,'unassigned') camname
      from episodes ep left join cameras c on c.id = ep.camera_id
     where ep.site_id = p_site_id and ep.episode_type = 'presence'
       and ep.started_at >= p_from and ep.started_at < p_to
  ),
  -- each episode's best valid predecessor (topology-gated, or timing fallback)
  linked as (
    select e.*, (
      select p.id from e p
       where p.ended_at <= e.started_at and p.camera_id is distinct from e.camera_id
         -- 0217: strict order so two back-to-back episodes can never be each other's
         -- predecessor (that loop made the recursion below run until the disk filled).
         and (p.started_at, p.id) < (e.started_at, e.id)
         and coalesce(p.object_class,'') = coalesce(e.object_class,'')
         and (
           case when v_topo then exists (
             select 1 from camera_topology t
              where t.site_id = p_site_id
                and ((t.from_camera_id = p.camera_id and t.to_camera_id = e.camera_id)
                     or (t.bidirectional and t.from_camera_id = e.camera_id and t.to_camera_id = p.camera_id))
                and extract(epoch from (e.started_at - p.ended_at)) between t.min_seconds and t.max_seconds)
           else extract(epoch from (e.started_at - p.ended_at)) <= p_hop_gap_seconds end)
       order by p.ended_at desc, p.started_at desc, p.id desc limit 1) as pred_id
      from e
  ),
  up as (
    select id as node, id as anc, pred_id, 1 as depth from linked
    union all
    -- depth cap: a second guard so no input can make this walk run away
    select u.node, l.id, l.pred_id, u.depth + 1 from up u join linked l on l.id = u.pred_id
     where u.depth < 1000
  ),
  root as (select distinct on (node) node, anc as root_id from up
             where pred_id is null or depth >= 1000 order by node, depth desc),
  grouped as (
    select r.root_id, l.tenant_id, l.site_id, l.object_class, l.camera_id, l.camname, l.id, l.started_at, l.ended_at
      from linked l join root r on r.node = l.id
  ),
  agg as (
    select root_id, (array_agg(tenant_id))[1] tenant_id, site_id,
           min(started_at) started_at, max(ended_at) ended_at, max(object_class) object_class,
           (array_agg(camname order by started_at))[1] first_name,
           (array_agg(camera_id order by started_at))[1] first_camera_id,
           array_agg(camname order by started_at) path,
           count(distinct camera_id) hops,
           array_agg(id order by started_at) eids
      from grouped group by root_id, site_id
     having count(distinct camera_id) >= 2
  )
  insert into journeys (tenant_id, site_id, started_at, ended_at, object_class, camera_path, hop_count,
                        episode_ids, first_camera_id, confidence, uncertainty, reasons)
  select tenant_id, site_id, started_at, ended_at, object_class, path, hops, eids, first_camera_id,
         case when v_topo then round(least(0.95, 0.7 + 0.05*hops), 2) else 0.4 end,
         case when v_topo then 'low' else 'high' end,
         jsonb_build_object('mode', case when v_topo then 'topology' else 'timing_fallback' end,
                            'topology_used', v_topo, 'hops', hops,
                            'signals', case when v_topo then jsonb_build_array('topology-validated transitions','object-class match','temporal bounds')
                                            else jsonb_build_array('timing-only (no camera topology configured)') end,
                            'label', 'plausible movement journey')
    from agg
  on conflict (site_id, object_class, started_at, first_camera_id) do update
    set ended_at = excluded.ended_at, camera_path = excluded.camera_path, hop_count = excluded.hop_count,
        episode_ids = excluded.episode_ids, confidence = excluded.confidence,
        uncertainty = excluded.uncertainty, reasons = excluded.reasons;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

revoke all on function public.wl_derive_journeys(uuid,timestamptz,timestamptz,integer) from public, anon, authenticated;
grant execute on function public.wl_derive_journeys(uuid,timestamptz,timestamptz,integer) to service_role;
