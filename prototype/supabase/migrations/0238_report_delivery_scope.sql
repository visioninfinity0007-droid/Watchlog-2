-- Scope manual delivery runs before claiming any outbox row.
create or replace function public.wl_outbox_claim_scoped(
  p_channel text, p_limit int, p_stale_seconds int,
  p_site_id uuid, p_report_date date, p_destination text
) returns jsonb
language sql volatile security definer set search_path = public, pg_temp as $$
  with due as (
    select d.id from delivery_outbox d
     where d.channel = p_channel
       and (p_site_id is null or d.site_id = p_site_id)
       and (p_report_date is null or d.report_date = p_report_date)
       and (p_destination is null or (
         d.destination = p_destination
         and wl_reporting_enabled(d.tenant_id)
         and exists (
           select 1 from report_recipients r
            where r.tenant_id = d.tenant_id and r.enabled
              and (r.site_id is null or r.site_id = d.site_id)
              and r.channel in (p_channel, 'both') and r.destination = d.destination
         )
       ))
       and (d.status in ('pending', 'failed')
            or (d.status = 'sending' and d.updated_at < now() - make_interval(secs => p_stale_seconds)))
     order by d.created_at, d.id
     limit p_limit
     for update skip locked
  ), claimed as (
    update delivery_outbox d set status = 'sending', attempts = d.attempts + 1, updated_at = now()
      from due where d.id = due.id
    returning d.id, d.idempotency_key, d.destination, d.report_id, d.attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'idempotency_key', idempotency_key,
           'destination', destination, 'report_id', report_id, 'attempts', attempts) order by id), '[]'::jsonb)
    from claimed;
$$;
revoke all on function public.wl_outbox_claim_scoped(text,int,int,uuid,date,text) from public, anon, authenticated;
grant execute on function public.wl_outbox_claim_scoped(text,int,int,uuid,date,text) to service_role;

create index if not exists delivery_outbox_report_status_idx
  on public.delivery_outbox (report_id, status);

-- Keep one report's status truthful when more than one recipient or channel is queued.
create or replace function public.wl_outbox_refresh_report_delivery(p_report_id uuid)
returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform 1 from report_snapshots where id = p_report_id for update;
  update report_snapshots s
     set delivery_status = case
       when exists (select 1 from delivery_outbox d where d.report_id = s.id and d.status = 'failed') then 'failed'
       when exists (select 1 from delivery_outbox d where d.report_id = s.id and d.status <> 'sent') then 'pending'
       else 'delivered'
     end
   where s.id = p_report_id
     and exists (select 1 from delivery_outbox d where d.report_id = s.id);
end;
$$;
revoke all on function public.wl_outbox_refresh_report_delivery(uuid) from public, anon, authenticated;
grant execute on function public.wl_outbox_refresh_report_delivery(uuid) to service_role;
