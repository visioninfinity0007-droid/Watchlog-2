-- 0163 - Restore the production vision schedule to one reviewed image per invocation.
--
-- A live drift had changed the cron body to limit=4. The Supabase Edge runtime has a much shorter
-- wall-clock lifetime than the configured private Ollama timeout, so asking one invocation to review
-- four images can terminate the function before it can complete/fail the claimed jobs.
--
-- Keep the minute cadence but return to one image per invocation. This matches migration 0123 and
-- reduces abandoned processing leases while the private long-running worker remains the preferred
-- runtime for local vision inference.
--
-- Do not rewrite or expose any stored scheduler secrets. Preserve the existing command verbatim and
-- change only the bounded request limit.

do $$
declare
  v_job record;
begin
  for v_job in
    select jobid,command
      from cron.job
     where jobname='watchlog-vision-worker'
  loop
    perform cron.alter_job(
      v_job.jobid,
      command := replace(v_job.command,'{"limit":4}','{"limit":1}')
    );
  end loop;
end $$;
