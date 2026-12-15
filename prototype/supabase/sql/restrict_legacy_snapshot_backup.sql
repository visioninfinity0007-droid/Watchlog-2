-- Owner-only historical copy. No rows are read, moved or deleted.
-- Fresh installations do not contain this out-of-band table.
-- Keep restrictions during application rollback. Any recovery uses the DB owner.
-- Standalone DBA maintenance only. Use an approved owner session inside a transaction.
-- Verify the target and backup first. Review grants and roll back on any mismatch.
set local lock_timeout = '3s';
do $restrict$
declare
  archive regclass := to_regclass('public._bak_report_snapshots_pre215');
  client name;
begin
  if archive is null then
    return;
  end if;
  if not exists (select 1 from pg_class where oid = archive and relkind = 'r') then
    raise exception 'Unexpected legacy snapshot object type';
  end if;
  if not pg_has_role(current_user, (select relowner from pg_class where oid=archive), 'USAGE') then
    raise exception 'Legacy archive owner required';
  end if;
  alter table public._bak_report_snapshots_pre215 enable row level security;
  revoke all privileges on table public._bak_report_snapshots_pre215
    from public, anon, authenticated, service_role;
  foreach client in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(client, archive, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(client, archive, 'SELECT,INSERT,UPDATE,REFERENCES') then
      raise exception 'Residual legacy snapshot privileges for %', client;
    end if;
  end loop;
end
$restrict$;
