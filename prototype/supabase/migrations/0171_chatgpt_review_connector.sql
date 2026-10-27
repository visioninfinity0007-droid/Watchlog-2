-- 0171 - ChatGPT review connector (hourly camera review + daily compile).
--
-- The operator's ChatGPT routines review camera stills every hour and compile the daily report
-- through a WatchLog MCP connector (prototype/review_connector). The connector reaches the
-- database ONLY through the wl_review_* functions below, as the dedicated login role
-- `watchlog_reviewer` (password set out of band, never in Git).
--
-- Boundaries enforced here, not in the model:
--   * images and evidence are returned only for sites whose tenant granted external image
--     egress (ai_site_egress_policy.external_egress_allowed, migrations 0106/0140);
--   * every call is scoped to one site; nothing lists another tenant's evidence;
--   * the only writes are an hourly review row and the narrative fields of the daily report;
--     report payload updates pass through the wl_guard_customer_report_text trigger (0141).

create table if not exists public.chatgpt_hourly_reviews (
  id            bigint generated always as identity primary key,
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null references public.sites(id) on delete cascade,
  hour_start    timestamptz not null,
  summary       text not null,
  review        jsonb not null default '{}'::jsonb,
  stills_reviewed bigint[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint chatgpt_hourly_reviews_hour check (date_trunc('hour', hour_start) = hour_start),
  constraint chatgpt_hourly_reviews_summary_len check (length(summary) between 1 and 2000),
  unique (site_id, hour_start)
);
alter table public.chatgpt_hourly_reviews enable row level security;
create index if not exists chatgpt_hourly_reviews_site_hour on public.chatgpt_hourly_reviews (site_id, hour_start desc);

-- Internal helper: the site must exist and allow external image review.
create or replace function public.wl_review_site_guard(p_site_id uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid; v_ok boolean;
begin
  select s.tenant_id, coalesce(p.external_egress_allowed, false) into v_tenant, v_ok
    from sites s left join ai_site_egress_policy p on p.site_id = s.id where s.id = p_site_id;
  if v_tenant is null then raise exception 'unknown site' using errcode = '42704'; end if;
  if not v_ok then raise exception 'this site has not allowed external image review' using errcode = '42501'; end if;
  return v_tenant;
end $$;

-- Active sites the routine may review, with the context it needs to plan the hour.
create or replace function public.wl_review_sites()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'tenant', x->>'site'), '[]'::jsonb) from (
    select jsonb_build_object(
      'site_id', s.id, 'tenant', t.name, 'site', s.name, 'timezone', s.timezone,
      'site_type', bc.site_type, 'open_time', bc.open_time, 'close_time', bc.close_time,
      'overnight', bc.overnight, 'working_days', bc.working_days,
      'reporting_enabled', wl_reporting_enabled(t.id),
      'last_agent_seen', (select max(a.last_seen_at) from agents a where a.site_id = s.id),
      'stills_last_hour', (select count(*) from snapshots n where n.site_id = s.id and n.captured_at > now() - interval '1 hour'),
      'stills_last_24h',  (select count(*) from snapshots n where n.site_id = s.id and n.captured_at > now() - interval '24 hours'),
      'last_hour_reviewed', (select max(r.hour_start) from chatgpt_hourly_reviews r where r.site_id = s.id)
    ) x
    from sites s join tenants t on t.id = s.tenant_id
    join ai_site_egress_policy p on p.site_id = s.id and p.external_egress_allowed
    left join site_business_context bc on bc.site_id = s.id
    -- active sites only: a site PC checked in within 14 days (test/empty sites drop out)
    where exists (select 1 from agents a where a.site_id = s.id and a.last_seen_at > now() - interval '14 days')
  ) q;
$$;

-- One hour of evidence for one site: stills (metadata only), event counts, monitoring gaps.
create or replace function public.wl_review_hour(p_site_id uuid, p_hour_start timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start);
        v_to timestamptz := date_trunc('hour', p_hour_start) + interval '1 hour';
begin
  return jsonb_build_object(
    'site_id', p_site_id, 'hour_start', v_from, 'hour_end', v_to,
    'timezone', (select timezone from sites where id = p_site_id),
    'stills', coalesce((select jsonb_agg(jsonb_build_object(
        'event_id', n.event_id, 'camera', c.name, 'channel', c.channel, 'camera_purpose', c.purpose,
        'captured_at', n.captured_at, 'capture_source', n.capture_source, 'bytes', n.bytes) order by n.captured_at)
      from snapshots n left join cameras c on c.id = n.camera_id
      where n.site_id = p_site_id and n.captured_at >= v_from and n.captured_at < v_to), '[]'::jsonb),
    'events_by_type', coalesce((select jsonb_object_agg(event_type, n) from (
        select e.event_type, count(*) n from events e
        where e.site_id = p_site_id and coalesce(e.device_ts, e.received_at) >= v_from and coalesce(e.device_ts, e.received_at) < v_to
        group by 1) q), '{}'::jsonb),
    'monitoring_gaps', coalesce((select jsonb_agg(jsonb_build_object('from', greatest(g.started_at, v_from),
        'to', least(coalesce(g.ended_at, now()), v_to), 'cause', g.cause))
      from agent_unreachable_intervals g
      -- the site's current site PC only: older registrations can leave stale open intervals behind
      where g.site_id = p_site_id
        and g.agent_id = (select a.id from agents a where a.site_id = p_site_id order by a.last_seen_at desc nulls last limit 1)
        and g.started_at < v_to and coalesce(g.ended_at, now()) > v_from), '[]'::jsonb),
    'existing_review', (select jsonb_build_object('summary', r.summary, 'review', r.review, 'updated_at', r.updated_at)
      from chatgpt_hourly_reviews r where r.site_id = p_site_id and r.hour_start = v_from)
  );
end $$;

-- One still (image bytes as base64) for a permitted site.
create or replace function public.wl_review_still(p_event_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_site uuid;
begin
  select site_id into v_site from snapshots where event_id = p_event_id;
  if v_site is null then raise exception 'unknown still' using errcode = '42704'; end if;
  perform wl_review_site_guard(v_site);
  return (select jsonb_build_object('event_id', n.event_id, 'site_id', n.site_id, 'camera', c.name, 'channel', c.channel,
            'captured_at', n.captured_at, 'content_type', n.content_type, 'image_b64', encode(n.image, 'base64'))
          from snapshots n left join cameras c on c.id = n.camera_id where n.event_id = p_event_id);
end $$;

-- Save (or replace) the routine's review of one hour.
create or replace function public.wl_review_save_hour(p_site_id uuid, p_hour_start timestamptz, p_summary text,
                                                       p_review jsonb, p_stills_reviewed bigint[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_from timestamptz := date_trunc('hour', p_hour_start); v_id bigint;
begin
  if v_from > now() then raise exception 'hour has not started yet' using errcode = '22023'; end if;
  insert into chatgpt_hourly_reviews (tenant_id, site_id, hour_start, summary, review, stills_reviewed)
  values (v_tenant, p_site_id, v_from, p_summary, coalesce(p_review, '{}'::jsonb), coalesce(p_stills_reviewed, '{}'))
  on conflict (site_id, hour_start) do update
    set summary = excluded.summary, review = excluded.review, stills_reviewed = excluded.stills_reviewed, updated_at = now()
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'site_id', p_site_id, 'hour_start', v_from);
end $$;

-- The business day for one site: its window, the deterministic report and every hourly review in it.
create or replace function public.wl_review_day(p_site_id uuid, p_date date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_tz text; v_bc site_business_context;
        v_from timestamptz; v_to timestamptz; v_report jsonb;
begin
  select timezone into v_tz from sites where id = p_site_id;
  select * into v_bc from site_business_context where site_id = p_site_id;
  if coalesce(v_bc.overnight, false) and v_bc.open_time is not null and v_bc.close_time is not null then
    v_from := (p_date + v_bc.open_time) at time zone v_tz;
    v_to   := (p_date + 1 + v_bc.close_time) at time zone v_tz;
  else
    v_from := p_date::timestamp at time zone v_tz;
    v_to   := (p_date + 1)::timestamp at time zone v_tz;
  end if;
  -- Build (or fetch) the frozen report in the trusted server context it requires.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_report := wl_generate_daily_report(p_site_id, p_date, false);
  return jsonb_build_object(
    'site_id', p_site_id, 'business_date', p_date, 'window_start', v_from, 'window_end', v_to, 'timezone', v_tz,
    'report_id', v_report->'report_id', 'report', v_report->'payload',
    'hourly_reviews', coalesce((select jsonb_agg(jsonb_build_object('hour_start', r.hour_start, 'summary', r.summary,
        'review', r.review, 'stills_reviewed', coalesce(array_length(r.stills_reviewed, 1), 0)) order by r.hour_start)
      from chatgpt_hourly_reviews r where r.site_id = p_site_id and r.hour_start >= v_from and r.hour_start < v_to), '[]'::jsonb),
    'hours_in_window', extract(epoch from (v_to - v_from)) / 3600,
    'hours_reviewed', (select count(*) from chatgpt_hourly_reviews r where r.site_id = p_site_id and r.hour_start >= v_from and r.hour_start < v_to)
  );
end $$;

-- Publish the daily compile into the report's narrative fields (portal renders highlights/action_items).
create or replace function public.wl_review_publish_day(p_site_id uuid, p_date date, p_summary text,
                                                         p_highlights jsonb, p_action_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := wl_review_site_guard(p_site_id); v_report jsonb; v_id uuid; v_rev int;
begin
  if p_summary is null or length(p_summary) not between 1 and 3000 then raise exception 'summary must be 1-3000 characters' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_highlights, '[]')) <> 'array' or jsonb_array_length(coalesce(p_highlights, '[]')) > 10 then
    raise exception 'highlights must be an array of at most 10 items' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_action_items, '[]')) <> 'array' or jsonb_array_length(coalesce(p_action_items, '[]')) > 10 then
    raise exception 'action_items must be an array of at most 10 items' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_action_items, '[]')) a
             where coalesce(a->>'id', '') !~ '^[a-z0-9][a-z0-9_-]{2,63}$' or coalesce(a->>'title', '') = '' or coalesce(a->>'body', '') = '') then
    raise exception 'each action item needs a stable lowercase id, a title and a body' using errcode = '22023'; end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_report := wl_generate_daily_report(p_site_id, p_date, false);
  v_id := (v_report->>'report_id')::uuid;
  update report_snapshots
     set payload = payload
           || jsonb_build_object('ai_summary', p_summary, 'highlights', coalesce(p_highlights, '[]'), 'action_items', coalesce(p_action_items, '[]'))
           || jsonb_build_object('review_audit', coalesce(payload->'review_audit', '{}'::jsonb)
                || jsonb_build_object('daily_compile', jsonb_build_object('source', 'chatgpt_daily_compile', 'published_at', now()))),
         revision = revision + 1
   where id = v_id and site_id = p_site_id
  returning revision into v_rev;
  return jsonb_build_object('ok', true, 'report_id', v_id, 'revision', v_rev, 'business_date', p_date);
end $$;

-- Sign-in check for the connector's OAuth page: only WatchLog platform admins may authorise ChatGPT.
create or replace function public.wl_review_is_platform_admin(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from platform_admins where user_id = p_user_id and role in ('platform_owner', 'platform_admin'));
$$;

-- Least-privilege login role for the connector: these functions only.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'watchlog_reviewer') then
    create role watchlog_reviewer login nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$;
revoke all on function public.wl_review_site_guard(uuid) from public;
revoke all on function public.wl_review_is_platform_admin(uuid) from public;
revoke all on function public.wl_review_sites() from public;
revoke all on function public.wl_review_hour(uuid, timestamptz) from public;
revoke all on function public.wl_review_still(bigint) from public;
revoke all on function public.wl_review_save_hour(uuid, timestamptz, text, jsonb, bigint[]) from public;
revoke all on function public.wl_review_day(uuid, date) from public;
revoke all on function public.wl_review_publish_day(uuid, date, text, jsonb, jsonb) from public;
grant usage on schema public to watchlog_reviewer;
grant execute on function public.wl_review_is_platform_admin(uuid) to watchlog_reviewer;
grant execute on function public.wl_review_sites() to watchlog_reviewer;
grant execute on function public.wl_review_hour(uuid, timestamptz) to watchlog_reviewer;
grant execute on function public.wl_review_still(bigint) to watchlog_reviewer;
grant execute on function public.wl_review_save_hour(uuid, timestamptz, text, jsonb, bigint[]) to watchlog_reviewer;
grant execute on function public.wl_review_day(uuid, date) to watchlog_reviewer;
grant execute on function public.wl_review_publish_day(uuid, date, text, jsonb, jsonb) to watchlog_reviewer;
