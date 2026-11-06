-- 0210 — Alarm views are kept at least 30 days; five-minute checks keep the plan's period.
--
-- Part A of docs/design/2026-11-06-sharper-views-and-known-people.md (storage rule). Agent 5.1.12 makes
-- alarm and incident views sharp (main-stream still, capped at 1280 px, ~100-150 KB) and keeps the
-- five-minute camera checks at today's size. Until now every view was deleted after the plan's period
-- (trial/starter 7 days, growth 30, enterprise 90), so on a trial plan a sharp alarm view behind an
-- incident could be gone within a week.
--
-- wl_enforce_retention now deletes, per tenant:
--   * views taken because the recorder raised an alarm (capture_source event_time / live_after_event)
--     after greatest(plan days, 30);
--   * every other view (five-minute checks, views recovered from saved video) after the plan's days.
-- The report it returns is unchanged plus keep_alarm_days.

CREATE OR REPLACE FUNCTION public.wl_enforce_retention()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  t         record;
  v_days    int;
  v_alarm   int;
  v_deleted int;
  v_alarm_deleted int;
  v_total   int := 0;
  v_report  jsonb := '[]'::jsonb;
begin
  for t in select id, name, plan from tenants loop
    v_days := wl_plan_retention_days(t.plan);
    v_alarm := greatest(v_days, 30);
    delete from snapshots
     where tenant_id = t.id
       and capture_source not in ('event_time', 'live_after_event')
       and captured_at < now() - make_interval(days => v_days);
    get diagnostics v_deleted = row_count;
    delete from snapshots
     where tenant_id = t.id
       and capture_source in ('event_time', 'live_after_event')
       and captured_at < now() - make_interval(days => v_alarm);
    get diagnostics v_alarm_deleted = row_count;
    v_deleted := v_deleted + v_alarm_deleted;
    v_total := v_total + v_deleted;
    if v_deleted > 0 then
      v_report := v_report || jsonb_build_object(
        'tenant', t.name, 'plan', t.plan, 'keep_days', v_days, 'keep_alarm_days', v_alarm,
        'deleted', v_deleted);
    end if;
  end loop;

  return jsonb_build_object(
    'ran_at', now(), 'total_deleted', v_total, 'by_tenant', v_report,
    'snapshots_remaining', (select count(*) from snapshots),
    'bytes_remaining', (select coalesce(sum(bytes), 0) from snapshots));
end $function$;

revoke all on function public.wl_enforce_retention() from public, anon, authenticated;
