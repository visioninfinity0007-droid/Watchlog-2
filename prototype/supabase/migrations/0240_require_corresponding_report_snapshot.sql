-- Only the corresponding frozen site-day report may enter the daily delivery worker.
create or replace function public.wl_outbox_begin_provider_attempt(
  p_channel text, p_site_id uuid, p_report_date date, p_destination text
) returns jsonb
language sql volatile security definer set search_path = public, pg_temp as $$
  with due as (
    select d.id
    from public.delivery_outbox d
    where d.channel = p_channel and d.status = 'pending' and d.attempts = 0
      and (p_site_id is null or d.site_id = p_site_id)
      and (p_report_date is null or d.report_date = p_report_date)
      and (p_destination is null or d.destination = p_destination)
      and exists (
        select 1 from public.report_snapshots s
        where s.id = d.report_id and s.tenant_id = d.tenant_id
          and s.site_id = d.site_id and s.report_date = d.report_date
      )
      and public.wl_reporting_enabled(d.tenant_id)
      and exists (
        select 1 from public.report_recipients r
        where r.tenant_id = d.tenant_id and r.enabled and r.destination = d.destination
          and (r.site_id is null or r.site_id = d.site_id) and r.channel in (p_channel, 'both')
      )
    order by d.created_at, d.id
    limit 1
    for update skip locked
  )
  update public.delivery_outbox d
     set status = 'uncertain', attempts = 1, updated_at = now(),
         last_error = 'Provider outcome not confirmed. Verify delivery before any retry.'
    from due where d.id = due.id
  returning jsonb_build_object('id', d.id, 'destination', d.destination,
                               'report_id', d.report_id, 'idempotency_key', d.idempotency_key);
$$;
revoke all on function public.wl_outbox_begin_provider_attempt(text,uuid,date,text) from public, anon, authenticated;
grant execute on function public.wl_outbox_begin_provider_attempt(text,uuid,date,text) to service_role;
