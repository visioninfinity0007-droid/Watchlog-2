-- WL-27: read-only exact ticket lookup outside the bounded operator queue.
-- The existing site-role contract is the authority. No customer or direct-table grant.
create function public.wl_ticket_link_detail(p_site uuid,p_ticket bigint)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  if auth.uid() is null or p_site is null or p_ticket is null or p_ticket<=0
     or public.wl_ticket_role(p_site,auth.uid()) is null then
    raise exception 'Ticket access denied' using errcode='42501';
  end if;
  select jsonb_build_object('id',t.id::text,'site_id',t.site_id,
    'source_kind',t.source_kind,'source_incident_id',t.source_incident_id::text,
    'title',t.title,'state',t.state,'severity',t.severity,
    'ack_due_at',t.ack_due_at,'resolution_due_at',t.resolution_due_at,
    'acknowledged_at',t.acknowledged_at,'created_at',t.created_at,'updated_at',t.updated_at)
    into result from public.operations_tickets t join public.sites s
      on s.id=t.site_id and s.tenant_id=t.tenant_id
    where t.site_id=p_site and t.id=p_ticket;
  -- Missing or mismatched site are indistinguishable; do not probe other sites.
  return result;
end $$;
revoke all on function public.wl_ticket_link_detail(uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.wl_ticket_link_detail(uuid,bigint) to authenticated;
