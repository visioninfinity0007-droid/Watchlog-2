-- 0163 - Restore the production vision schedule to one reviewed image per invocation.
--
-- A live drift had changed the cron body to limit=4. The Supabase Edge runtime has a much shorter
-- wall-clock lifetime than the configured private Ollama timeout, so asking one invocation to review
-- four images can terminate the function before it can complete/fail the claimed jobs.
--
-- Keep the minute cadence but return to one image per invocation. This matches migration 0123 and
-- reduces abandoned processing leases while the private long-running worker remains the preferred
-- runtime for local vision inference.

do $$
begin
  if exists (select 1 from cron.job where jobname='watchlog-vision-worker') then
    perform cron.unschedule('watchlog-vision-worker');
  end if;
end $$;

select cron.schedule(
  'watchlog-vision-worker',
  '* * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='wl_project_url' limit 1)
      || '/functions/v1/watchlog-vision-worker',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'x-watchlog-worker-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='wl_vision_worker_cron_secret' limit 1)
    ),
    body := '{"limit":1}'::jsonb,
    timeout_milliseconds := 120000
  ) as request_id;
  $job$
);
