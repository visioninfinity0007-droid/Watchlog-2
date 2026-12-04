-- Atomic full-shift assignments for explicitly selected existing requirements.
-- Rollback: revoke authenticated execute; existing single-segment writer remains available.
create function public.wl_monitoring_assign_batch(p_site uuid,p_operator uuid,p_shift_ids bigint[],p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.monitoring_shifts; r jsonb; rows jsonb:='[]'::jsonb; n integer;
begin
 if coalesce(public.wl_ticket_role(p_site,auth.uid()),'') not in ('platform','supervisor') then
  raise exception 'Monitoring supervisor required' using errcode='42501';end if;
 if p_shift_ids is null or array_ndims(p_shift_ids) is distinct from 1 or cardinality(p_shift_ids) not between 2 and 14
 or array_position(p_shift_ids,null) is not null or p_operator is null
 or (select count(distinct x) from unnest(p_shift_ids) x)<>cardinality(p_shift_ids) then
  raise exception 'Choose 2 to 14 distinct shift requirements' using errcode='22023';end if;
 -- Acquire every shift lock in stable order before taking the operator lock in the existing writer.
 perform 1 from public.monitoring_shifts where site_id=p_site and id=any(p_shift_ids) order by id for update;
 get diagnostics n=row_count;
 if n<>cardinality(p_shift_ids) then raise exception 'Shift selection unavailable' using errcode='22023';end if;
 for s in select * from public.monitoring_shifts where site_id=p_site and id=any(p_shift_ids) order by id loop
  r:=public.wl_monitoring_shift_assign(s.id,p_operator,s.starts_at,s.ends_at,p_reason);
  rows:=rows||jsonb_build_array(r||jsonb_build_object('id',r->>'id','shift_id',r->>'shift_id'));
 end loop;
 return jsonb_build_object('site_id',p_site,'segments',rows);
end $$;
revoke all on function public.wl_monitoring_assign_batch(uuid,uuid,bigint[],text) from public,anon,authenticated,service_role;
grant execute on function public.wl_monitoring_assign_batch(uuid,uuid,bigint[],text) to authenticated;
