-- 0170 - Internal daily report schedule.
--
-- The report runner (prototype/reporter, Coolify `watchlog-report-runner`) was never scheduled: the
-- n8n workflow in automation/n8n was not installed, so no report was ever generated automatically.
-- Schedule it from the database instead, next to the other WatchLog jobs:
--   watchlog-daily-report          02:15 UTC (07:15 Asia/Karachi)
--   watchlog-daily-report-catchup  06:15 UTC (11:15 Asia/Karachi) - fills gaps; the runner is
--                                  idempotent per site/day, so a second run changes nothing else.
-- The runner builds "yesterday" for every site and only sends WhatsApp when REPORT_SEND=true on
-- the runner itself, so this schedule does not decide whether messages go out.
--
-- Requires two vault secrets (environment-specific, never in Git):
--   wl_report_runner_url    base URL of the report runner
--   wl_report_runner_token  the runner's REPORT_RUNNER_TOKEN
-- Applied to the local primary on 2026-10-26. Do not apply to a passive backup copy.

create or replace function public.wl_trigger_report_runner() returns bigint
language sql security definer set search_path = public, extensions as $fn$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'wl_report_runner_url')
           || '/run/' || (select decrypted_secret from vault.decrypted_secrets where name = 'wl_report_runner_token'),
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 300000);
$fn$;

revoke all on function public.wl_trigger_report_runner() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname in ('watchlog-daily-report', 'watchlog-daily-report-catchup');
select cron.schedule('watchlog-daily-report', '15 2 * * *', $$select public.wl_trigger_report_runner()$$);
select cron.schedule('watchlog-daily-report-catchup', '15 6 * * *', $$select public.wl_trigger_report_runner()$$);
