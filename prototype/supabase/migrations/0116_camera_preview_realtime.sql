-- 0116_camera_preview_realtime.sql
-- Realtime invalidation for customer camera previews without publishing JPEG bytes.
--
-- camera_config_snapshots contains private bytea image data and remains behind the
-- tenant-authorized wl_camera_config_snapshot RPC. This table carries only the
-- minimal metadata the browser needs to know that a newer preview exists.

create table if not exists public.camera_snapshot_signals (
  camera_id    uuid primary key references public.cameras(id) on delete cascade,
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  site_id      uuid not null references public.sites(id) on delete cascade,
  captured_at  timestamptz not null,
  version      bigint not null default 1 check (version > 0),
  updated_at   timestamptz not null default now()
);

create index if not exists camera_snapshot_signals_site_idx
  on public.camera_snapshot_signals(site_id, captured_at desc);

alter table public.camera_snapshot_signals enable row level security;

revoke all on public.camera_snapshot_signals from public, anon;
grant select on public.camera_snapshot_signals to authenticated;

drop policy if exists portal_read_camera_snapshot_signals
  on public.camera_snapshot_signals;
create policy portal_read_camera_snapshot_signals
  on public.camera_snapshot_signals
  for select
  to authenticated
  using (public.wl_is_member(tenant_id));

create or replace function public.wl_signal_camera_config_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.camera_snapshot_signals(
    camera_id, tenant_id, site_id, captured_at, version, updated_at
  )
  values (
    new.camera_id, new.tenant_id, new.site_id, new.captured_at, 1, now()
  )
  on conflict (camera_id) do update
     set tenant_id = excluded.tenant_id,
         site_id = excluded.site_id,
         captured_at = excluded.captured_at,
         version = public.camera_snapshot_signals.version + 1,
         updated_at = now();

  return new;
end
$$;

revoke all on function public.wl_signal_camera_config_snapshot()
  from public, anon, authenticated;

drop trigger if exists trg_camera_snapshot_realtime_signal
  on public.camera_config_snapshots;
create trigger trg_camera_snapshot_realtime_signal
after insert or update on public.camera_config_snapshots
for each row execute function public.wl_signal_camera_config_snapshot();

-- Existing previews get signal metadata immediately after migration so a browser
-- reconnect can reconcile against the latest known capture without waiting for
-- the next camera upload.
insert into public.camera_snapshot_signals(
  camera_id, tenant_id, site_id, captured_at, version, updated_at
)
select
  s.camera_id, s.tenant_id, s.site_id, s.captured_at, 1, now()
from public.camera_config_snapshots s
on conflict (camera_id) do update
   set tenant_id = excluded.tenant_id,
       site_id = excluded.site_id,
       captured_at = excluded.captured_at,
       updated_at = now();

-- Publish only metadata. The raw camera_config_snapshots bytea table is
-- intentionally NOT added to Supabase Realtime.
do $$
begin
  if exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
      from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'camera_snapshot_signals'
  ) then
    execute 'alter publication supabase_realtime add table public.camera_snapshot_signals';
  end if;
end
$$;
