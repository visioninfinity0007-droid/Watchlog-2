-- 0236 — WatchLog's own signed Agent update channel.
--
-- 6 Nov 2026: every fielded Agent checks updates at the retired cloud function
-- oyvgubyxmjlijiczjona.supabase.co/functions/v1/watchlog-update-manifest, which now answers 503
-- "manifest signing unavailable" (the cloud database was wiped, and with it the signing key; the
-- function's source is in no repository). Remote updates have been dead since the server move.
--
-- The WatchLog server already holds the Ed25519 key pair the Agents trust (vault, read by
-- wl_get_update_signing_key, service_role only). This adds the release list the new edge function
-- watchlog-update-manifest signs and serves:
--   * agent_release_channels: one published release per channel (internal/pilot/beta/production),
--     the Agent package's HTTPS URL, SHA-256 and size, and its update contract
--     (update_class, min_installed_components; tools/release_update_contract.py);
--   * wl_service_agent_release_manifest(): the unsigned manifest body (service_role only).
-- Agents only ever install what the signed manifest names and what matches its SHA-256 and size
-- (prototype/agent/updater.py), so this table is the single place a release is published.

create table if not exists public.agent_release_channels (
  channel text primary key check (channel in ('internal','pilot','beta','production')),
  version text not null check (version ~ '^\d+\.\d+\.\d+$'),
  url text not null check (url ~ '^https://'),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size bigint not null check (size > 0 and size <= 536870912),
  update_class text not null default 'AGENT_ONLY_COMPATIBLE'
    check (update_class in ('AGENT_ONLY_COMPATIBLE','REQUIRES_REPAIR_PACKAGE')),
  min_installed_components text check (min_installed_components is null or min_installed_components ~ '^\d+\.\d+\.\d+$'),
  min_agent_version text check (min_agent_version is null or min_agent_version ~ '^\d+\.\d+\.\d+$'),
  build_sha text check (build_sha is null or build_sha ~ '^[0-9a-f]{7,40}$'),
  notes text check (notes is null or (length(notes) <= 500 and notes ~ '^[\x20-\x7E]*$')),
  published_at timestamptz not null default now()
);
alter table public.agent_release_channels enable row level security;
revoke all on table public.agent_release_channels from public, anon, authenticated;
grant select on table public.agent_release_channels to service_role;

create or replace function public.wl_service_agent_release_manifest()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'schema', 'watchlog.release_manifest.v1',
    'channels', coalesce((
      select jsonb_object_agg(c.channel, jsonb_strip_nulls(jsonb_build_object(
               'version', c.version, 'url', c.url, 'sha256', c.sha256, 'size', c.size,
               'update_class', c.update_class,
               'min_installed_components', c.min_installed_components,
               'min_agent_version', c.min_agent_version,
               'build_sha', c.build_sha, 'notes', c.notes,
               'published_at', to_char(c.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))
        from public.agent_release_channels c), '{}'::jsonb))
$$;
revoke all on function public.wl_service_agent_release_manifest() from public, anon, authenticated;
grant execute on function public.wl_service_agent_release_manifest() to service_role;
