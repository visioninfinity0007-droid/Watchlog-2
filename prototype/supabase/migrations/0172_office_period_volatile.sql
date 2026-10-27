-- 0172 - wl_office_period must be VOLATILE.
--
-- wl_office_period reaches wl_derive_activities (wl_my_daily_intelligence -> wl_daily_intelligence),
-- which inserts the activity rows it summarises. Declared STABLE, PostgREST runs it in a read-only
-- transaction, so every call failed with HTTP 405 (25006 read_only_sql_transaction) and the office
-- working-day period never loaded on Home, Insights and Reports for office sites.

alter function public.wl_office_period(uuid, integer, boolean) volatile;
