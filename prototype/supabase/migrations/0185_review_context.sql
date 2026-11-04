-- =====================================================================
-- 0185 — Review runs share what earlier runs found.
--
-- Event review (0184) runs as four hourly ChatGPT tasks a quarter-hour apart (ChatGPT schedules
-- nothing more often than hourly), next to the hourly review (0171). Each run starts with no memory,
-- so without this a run would judge the 22:00 guard round at the armory afresh every time, raise the
-- same situation again, and never learn that a camera's alarms are mostly shadows.
-- Every run now reads one shared context per site (wl_review_event_context):
--   * notes: what earlier runs decided to carry forward ("night guard patrols Main Gate 22:00-06:00",
--     "Store camera false alarms from car headlights after 18:30"), with how long each stays;
--   * recent_moments: the last 6 hours of verdicts, attention items with their owner text;
--   * hour_reviews: the hourly review's summaries for the last 3 hours;
--   * camera_patterns: per camera over 7 days, real / false alarm / unclear and the last verdict.
-- The same reviewed moments are added to the hourly review's view of its hour, so both routines
-- read one record. Notes are reviewer-only: never shown to customers.
-- =====================================================================

create table if not exists public.event_review_notes (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  site_id     uuid not null references public.sites(id) on delete cascade,
  camera_id   uuid references public.cameras(id) on delete cascade,
  note        text not null check (length(note) between 3 and 400),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  retired_at  timestamptz
);
alter table public.event_review_notes enable row level security;
create index if not exists event_review_notes_site_active on public.event_review_notes (site_id, expires_at desc)
  where retired_at is null;

-- What every review run should know before judging a site's moments. p_from/p_to (optional) limit
-- recent_moments to a window, for the hourly review of one hour.
create or replace function public.wl_review_event_context(p_site_id uuid, p_from timestamptz default null,
                                                          p_to timestamptz default null)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_from timestamptz := coalesce(p_from, now() - interval '6 hours');
  v_to timestamptz := coalesce(p_to, now());
begin
  return jsonb_build_object(
    'site_id', p_site_id,
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'note_id', n.id, 'camera_id', n.camera_id,
               'camera', case when c.id is not null then coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', '') end,
               'note', n.note, 'saved_at', n.updated_at, 'expires_at', n.expires_at) order by n.updated_at desc)
        from event_review_notes n left join cameras c on c.id = n.camera_id
       where n.site_id = p_site_id and n.retired_at is null and n.expires_at > now()), '[]'::jsonb),
    'recent_moments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'camera_id', m.camera_id,
               'camera', coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', ''),
               'started_at', m.started_at, 'ended_at', m.ended_at,
               'verdict', m.verdict, 'people', m.people, 'attention', m.attention,
               'title', m.title, 'note', m.note) order by m.started_at desc)
        from (select * from event_review_moments
               where site_id = p_site_id and started_at >= v_from and started_at < v_to
               order by started_at desc limit 40) m
        left join cameras c on c.id = m.camera_id), '[]'::jsonb),
    'hour_reviews', coalesce((
      select jsonb_agg(jsonb_build_object('hour_start', h.hour_start, 'summary', h.summary) order by h.hour_start desc)
        from (select hour_start, summary from chatgpt_hourly_reviews
               where site_id = p_site_id and hour_start >= now() - interval '3 hours'
               order by hour_start desc limit 3) h), '[]'::jsonb),
    'camera_patterns', coalesce((
      select jsonb_agg(jsonb_build_object(
               'camera_id', p.camera_id,
               'camera', coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', ''),
               'real', p.real, 'false_alarm', p.false_alarm, 'unclear', p.unclear,
               'attention_items', p.attention_items, 'last_verdict', p.last_verdict, 'last_at', p.last_at)
             order by p.false_alarm + p.real + p.unclear desc)
        from (select m.camera_id,
                     count(*) filter (where verdict = 'real') real,
                     count(*) filter (where verdict = 'false_alarm') false_alarm,
                     count(*) filter (where verdict = 'unclear') unclear,
                     count(*) filter (where attention in ('medium','high')) attention_items,
                     (array_agg(verdict order by started_at desc))[1] last_verdict,
                     max(started_at) last_at
                from event_review_moments m
               where m.site_id = p_site_id and m.started_at >= now() - interval '7 days'
               group by m.camera_id) p
        left join cameras c on c.id = p.camera_id), '[]'::jsonb)
  );
end $$;
revoke all on function public.wl_review_event_context(uuid, timestamptz, timestamptz) from public, anon, authenticated;

-- Save a note for later runs, replace one (p_replaces) or retire one (p_replaces with no note).
-- At most 25 active notes per site; a note lives 1-30 days (default 14) unless saved again.
create or replace function public.wl_review_save_note(p_site_id uuid, p_note text, p_camera_id uuid default null,
                                                      p_replaces bigint default null, p_days integer default 14)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_review_site_guard(p_site_id);
  v_note text := nullif(btrim(p_note), '');
  v_days int := least(greatest(coalesce(p_days,14),1),30);
  v_id bigint;
begin
  if p_camera_id is not null and not exists (select 1 from cameras where id = p_camera_id and site_id = p_site_id) then
    raise exception 'camera is not at this site' using errcode = '22023';
  end if;
  if p_replaces is not null then
    update event_review_notes set retired_at = now(), updated_at = now()
     where id = p_replaces and site_id = p_site_id and retired_at is null;
    if not found then
      raise exception 'note % is not an active note of this site', p_replaces using errcode = '22023';
    end if;
    if v_note is null then
      return jsonb_build_object('ok', true, 'retired', p_replaces);
    end if;
  end if;
  if v_note is null then
    raise exception 'a note needs text' using errcode = '22023';
  end if;
  if (select count(*) from event_review_notes
       where site_id = p_site_id and retired_at is null and expires_at > now()) >= 25 then
    raise exception 'this site already has 25 active notes: replace or retire one' using errcode = '22023';
  end if;
  insert into event_review_notes (tenant_id, site_id, camera_id, note, expires_at)
  values (v_tenant, p_site_id, p_camera_id, left(v_note, 400), now() + make_interval(days => v_days))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'note_id', v_id, 'expires_at', now() + make_interval(days => v_days),
                            'replaced', p_replaces);
end $$;
revoke all on function public.wl_review_save_note(uuid, text, uuid, bigint, integer) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_event_context(uuid, timestamptz, timestamptz) to watchlog_reviewer;
    grant execute on function public.wl_review_save_note(uuid, text, uuid, bigint, integer) to watchlog_reviewer;
  end if;
end $$;
