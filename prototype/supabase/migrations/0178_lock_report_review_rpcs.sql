-- =====================================================================
-- 0178 - Close the report and ChatGPT-review functions to the public API.
--
-- wl_generate_daily_report (0083 meant it for service_role only) and the wl_review_*
-- family (0171, meant for the watchlog_reviewer DB role used by the ChatGPT connector)
-- were executable by anon and authenticated. Through PostgREST, the public anon key
-- could read any tenant's daily report, fetch review stills, and write hourly reviews
-- or daily summaries into reports.
--
-- Legitimate callers are unaffected: the report runner connects as a DB login
-- (owner privileges) and the connector connects as watchlog_reviewer. The portal
-- calls none of these functions.
-- =====================================================================

do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public'
       and (p.proname like 'wl\_review\_%' or p.proname='wl_generate_daily_report')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    execute (
      select string_agg(format('grant execute on function %s to watchlog_reviewer', p.oid::regprocedure), '; ')
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname like 'wl\_review\_%');
  end if;
end $$;
