-- =====================================================================
-- 0187 — Recorded video for questions asked in Ask WatchLog, and clips every browser plays.
--
-- Field, 4 Nov 2026: on 5.1.11 both sites returned their first clips (Al-Khalid Dahua, HASCO
-- Hikvision), 30 s each, about a minute after the request. Both recorders record H.265, which
-- the Agent copies unchanged into MP4, and many browsers cannot play H.265.
--   * A server-side finisher (prototype/clip_finisher) takes every ready clip, re-encodes H.265
--     or DAV to H.264 MP4 and keeps up to 12 frames from it for review. The Agent stays light.
--   * A question in Ask WatchLog (0181 review request) can now be answered from recorded video:
--     the reviewer asks for up to 3 clips of at most 60 s on the cameras and times the question
--     needs, the site's Agent exports them as for an incident, the reviewer looks at the frames
--     and answers in the conversation with the clips attached, for the customer to play.
-- Review clips are kept 3 days (incident clips keep their 24 hours).
-- =====================================================================

alter table public.incident_clip_requests
  add column if not exists review_request_id bigint references public.review_requests(id) on delete cascade,
  add column if not exists finish_state text,
  add column if not exists finish_started_at timestamptz,
  add column if not exists finished_at timestamptz,
  add column if not exists finish_error text,
  add column if not exists video_codec text;

alter table public.incident_clip_requests drop constraint if exists incident_clip_link_chk;
alter table public.incident_clip_requests add constraint incident_clip_link_chk check (
  ((event_id is not null)::int + (operations_incident_id is not null)::int + (review_request_id is not null)::int) = 1);
alter table public.incident_clip_requests drop constraint if exists incident_clip_requests_source_check;
alter table public.incident_clip_requests add constraint incident_clip_requests_source_check
  check (source = any (array['user','rule','native_event','review']));
alter table public.incident_clip_requests drop constraint if exists incident_clip_finish_state_check;
alter table public.incident_clip_requests add constraint incident_clip_finish_state_check
  check (finish_state is null or finish_state in ('processing','done','failed'));
create index if not exists incident_clip_requests_review on public.incident_clip_requests (review_request_id)
  where review_request_id is not null;
create index if not exists incident_clip_requests_unfinished on public.incident_clip_requests (completed_at)
  where status = 'ready' and finished_at is null;

-- Frames kept from a finished clip, for the reviewer.
create table if not exists public.incident_clip_frames (
  request_id uuid not null references public.incident_clip_requests(id) on delete cascade,
  seq        integer not null check (seq between 0 and 59),
  offset_ms  integer not null check (offset_ms >= 0),
  image      bytea not null,
  bytes      integer not null check (bytes between 1 and 3145728),
  primary key (request_id, seq)
);
alter table public.incident_clip_frames enable row level security;

-- ---------------------------------------------------------------------
-- Finisher (server worker, trusted connection): claim, save or fail one ready clip.
-- ---------------------------------------------------------------------
create or replace function public.wl_clip_finisher_next()
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  select r.id into v_id
    from incident_clip_requests r
   where r.status = 'ready' and r.expires_at > now() and r.finished_at is null
     and (r.finish_state is null
          or (r.finish_state = 'processing' and r.finish_started_at < now() - interval '10 minutes'))
   order by (r.review_request_id is null), r.completed_at
   for update skip locked
   limit 1;
  if v_id is null then
    return null;
  end if;
  update incident_clip_requests set finish_state = 'processing', finish_started_at = now(), finish_error = null
   where id = v_id;
  return (select jsonb_build_object('request_id', r.id, 'content_type', r.content_type, 'bytes', r.bytes,
                                    'sha256', r.sha256,
                                    'chunks', (select count(*) from incident_clip_chunks c where c.request_id = r.id),
                                    'review', r.review_request_id is not null)
            from incident_clip_requests r where r.id = v_id);
end $$;

create or replace function public.wl_clip_finisher_save(p_request_id uuid, p_expected_sha256 text,
                                                        p_chunks bytea[], p_sha256 text, p_codec text,
                                                        p_frames bytea[], p_offsets_ms integer[])
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_req incident_clip_requests;
  v_bytes int;
  i int;
begin
  select * into v_req from incident_clip_requests where id = p_request_id for update;
  if v_req.id is null or v_req.status <> 'ready' or v_req.finish_state is distinct from 'processing' then
    return jsonb_build_object('ok', false, 'reason', 'not_claimed');
  end if;
  if v_req.sha256 is distinct from p_expected_sha256 then
    return jsonb_build_object('ok', false, 'reason', 'clip_changed');
  end if;
  if coalesce(cardinality(p_frames), 0) <> coalesce(cardinality(p_offsets_ms), 0) or coalesce(cardinality(p_frames), 0) > 60 then
    raise exception 'frames and offsets must match (at most 60)' using errcode = '22023';
  end if;
  if p_chunks is not null and cardinality(p_chunks) > 0 then
    select sum(length(c)) into v_bytes from unnest(p_chunks) c;
    if v_bytes not between 1 and 33554432 or p_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'the finished clip must be 1 byte to 32 MB with a sha256' using errcode = '22023';
    end if;
    delete from incident_clip_chunks where request_id = p_request_id;
    for i in 1 .. cardinality(p_chunks) loop
      insert into incident_clip_chunks (request_id, sequence_no, data, bytes)
      values (p_request_id, i - 1, p_chunks[i], length(p_chunks[i]));
    end loop;
    update incident_clip_requests
       set bytes = v_bytes, sha256 = p_sha256, content_type = 'video/mp4', file_extension = 'mp4'
     where id = p_request_id;
  end if;
  delete from incident_clip_frames where request_id = p_request_id;
  for i in 1 .. coalesce(cardinality(p_frames), 0) loop
    insert into incident_clip_frames (request_id, seq, offset_ms, image, bytes)
    values (p_request_id, i - 1, p_offsets_ms[i], p_frames[i], length(p_frames[i]));
  end loop;
  update incident_clip_requests
     set finish_state = 'done', finished_at = now(), video_codec = p_codec,
         expires_at = case when review_request_id is not null then greatest(expires_at, now() + interval '3 days')
                           else expires_at end
   where id = p_request_id;
  return jsonb_build_object('ok', true, 'request_id', p_request_id, 'reencoded', coalesce(cardinality(p_chunks), 0) > 0,
                            'frames', coalesce(cardinality(p_frames), 0));
end $$;

create or replace function public.wl_clip_finisher_fail(p_request_id uuid, p_error text)
returns void
language sql security definer
set search_path = public, pg_temp
as $$
  update incident_clip_requests
     set finish_state = 'failed', finished_at = now(), finish_error = left(coalesce(p_error, 'failed'), 300)
   where id = p_request_id and finish_state = 'processing';
$$;

revoke all on function public.wl_clip_finisher_next() from public, anon, authenticated;
revoke all on function public.wl_clip_finisher_save(uuid, text, bytea[], text, text, bytea[], integer[]) from public, anon, authenticated;
revoke all on function public.wl_clip_finisher_fail(uuid, text) from public, anon, authenticated;
grant execute on function public.wl_clip_finisher_next() to service_role;
grant execute on function public.wl_clip_finisher_save(uuid, text, bytea[], text, text, bytea[], integer[]) to service_role;
grant execute on function public.wl_clip_finisher_fail(uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- Reviewer (ChatGPT through the review connector).
-- ---------------------------------------------------------------------

-- A pending request's clips, as the reviewer sees them.
create or replace function public.wl_review_request_clips(p_request_id bigint)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'clip_id', r.id,
           'camera', coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', ''),
           'start_at', r.start_at, 'end_at', r.end_at,
           'status', case when r.status = 'ready' and r.finished_at is null then 'preparing'
                          when r.status = 'ready' and r.finish_state = 'failed' then 'ready_no_frames'
                          else r.status end,
           'frames', (select count(*) from incident_clip_frames f where f.request_id = r.id),
           'problem', case when r.status in ('failed','unsupported','expired') then r.error_message end)
         order by r.requested_at), '[]'::jsonb)
    from incident_clip_requests r left join cameras c on c.id = r.camera_id
   where r.review_request_id = p_request_id
$$;
revoke all on function public.wl_review_request_clips(bigint) from public, anon, authenticated;

-- Open requests (0181) now carry their clips.
create or replace function public.wl_review_requests(p_site_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare v_tenant uuid := public.wl_review_site_guard(p_site_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('request_id',r.id,'question',r.question,'asked_at',r.created_at,
                                        'clips',public.wl_review_request_clips(r.id))
                     order by r.created_at)
      from public.review_requests r
     where r.site_id=p_site_id and r.tenant_id=v_tenant and r.status='pending'), '[]'::jsonb);
end
$function$;
revoke all on function public.wl_review_requests(uuid) from public, anon, authenticated;

-- Sites with open requests, so every review run (not only the hourly one) can serve them.
create or replace function public.wl_review_request_sites()
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('site_id', s.id, 'tenant', t.name, 'site', s.name,
                                               'timezone', s.timezone, 'open_requests', q.n,
                                               'oldest', q.oldest) order by q.oldest), '[]'::jsonb)
    from (select site_id, count(*) n, min(created_at) oldest from review_requests
           where status = 'pending' group by site_id) q
    join sites s on s.id = q.site_id
    join tenants t on t.id = s.tenant_id
    join ai_site_egress_policy p on p.site_id = s.id and p.external_egress_allowed
$$;
revoke all on function public.wl_review_request_sites() from public, anon, authenticated;

-- Ask the site's Agent for recorded video for a request: one camera (by channel), at most 60 s,
-- ended at least 10 s ago, within the last 24 hours; at most 3 clips per request.
create or replace function public.wl_review_request_clip(p_request_id bigint, p_channel text,
                                                         p_start timestamptz, p_seconds integer)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_req review_requests;
  v_cam cameras;
  v_secs int := coalesce(p_seconds, 30);
  v_id uuid;
begin
  select * into v_req from review_requests where id = p_request_id;
  if v_req.id is null then raise exception 'unknown request' using errcode = '42704'; end if;
  perform wl_review_site_guard(v_req.site_id);
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'already_answered');
  end if;
  if v_secs not between 5 and 60 then
    raise exception 'a clip is 5 to 60 seconds' using errcode = '22023';
  end if;
  if p_start is null or p_start < now() - interval '24 hours'
     or p_start + make_interval(secs => v_secs) > now() - interval '10 seconds' then
    raise exception 'a clip must lie within the last 24 hours and have ended at least 10 seconds ago' using errcode = '22023';
  end if;
  select * into v_cam from cameras
   where site_id = v_req.site_id and btrim(channel) = btrim(regexp_replace(coalesce(p_channel,''), '^\s*ch\s*', '', 'i'))
     and recorder_id is not null
   order by is_configured desc limit 1;
  if v_cam.id is null then
    raise exception 'no recorder camera on channel % at this site', p_channel using errcode = '22023';
  end if;
  if (select count(*) from incident_clip_requests where review_request_id = p_request_id) >= 3 then
    raise exception 'at most 3 clips per request' using errcode = '22023';
  end if;
  insert into incident_clip_requests (tenant_id, site_id, camera_id, review_request_id, requested_by,
                                      start_at, end_at, source, expires_at)
  values (v_req.tenant_id, v_req.site_id, v_cam.id, v_req.id, null,
          p_start, p_start + make_interval(secs => v_secs), 'review', now() + interval '3 days')
  returning id into v_id;
  return jsonb_build_object('ok', true, 'clip_id', v_id,
                            'camera', coalesce(v_cam.name,'Camera') || ' (ch ' || v_cam.channel || ')',
                            'start_at', p_start, 'end_at', p_start + make_interval(secs => v_secs));
end $$;
revoke all on function public.wl_review_request_clip(bigint, text, timestamptz, integer) from public, anon, authenticated;

-- One frame of a finished clip, for a site that allowed external review.
create or replace function public.wl_review_clip_frame(p_clip_id uuid, p_seq integer)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v_r incident_clip_requests; v_f incident_clip_frames;
begin
  select * into v_r from incident_clip_requests where id = p_clip_id;
  if v_r.id is null then raise exception 'unknown clip' using errcode = '42704'; end if;
  perform wl_review_site_guard(v_r.site_id);
  select * into v_f from incident_clip_frames where request_id = p_clip_id and seq = p_seq;
  if v_f.request_id is null then return null; end if;
  return jsonb_build_object('clip_id', p_clip_id, 'seq', v_f.seq,
                            'at', v_r.start_at + make_interval(secs => v_f.offset_ms / 1000.0),
                            'camera', (select coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', '')
                                         from cameras c where c.id = v_r.camera_id),
                            'image_b64', encode(v_f.image, 'base64'));
end $$;
revoke all on function public.wl_review_clip_frame(uuid, integer) from public, anon, authenticated;

-- Answer with clips attached: the conversation message carries them for the customer to play.
create or replace function public.wl_review_answer_request(p_request_id bigint, p_answer text, p_stills_reviewed bigint[],
                                                           p_clip_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_req public.review_requests;
  v_answer text := trim(coalesce(p_answer,''));
  v_clips jsonb;
  v_msg bigint;
begin
  select * into v_req from public.review_requests where id=p_request_id for update;
  if v_req.id is null then raise exception 'unknown request' using errcode='42704'; end if;
  perform public.wl_review_site_guard(v_req.site_id);
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok',false,'reason','already_answered','request_id',v_req.id);
  end if;
  if length(v_answer) not between 1 and 4000 then
    raise exception 'answer must be 1-4000 characters' using errcode='22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_clip_ids,'{}')) x
              where not exists (select 1 from public.incident_clip_requests r
                                 where r.id = x and r.review_request_id = v_req.id and r.status = 'ready')) then
    raise exception 'only ready clips of this request can be attached' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'request_id', r.id,
           'camera', coalesce(c.name,'Camera') || coalesce(' (ch ' || c.channel || ')', ''),
           'start_at', r.start_at, 'end_at', r.end_at) order by r.start_at), '[]'::jsonb)
    into v_clips
    from public.incident_clip_requests r left join public.cameras c on c.id = r.camera_id
   where r.id = any(coalesce(p_clip_ids,'{}'));
  insert into public.ai_messages(conversation_id,tenant_id,user_id,role,content,payload)
  values (v_req.conversation_id,v_req.tenant_id,v_req.user_id,'assistant',v_answer,
          jsonb_build_object('source','visual_review','request_id',v_req.id,'clips',v_clips))
  returning id into v_msg;
  update public.ai_conversations set updated_at=now() where id=v_req.conversation_id;
  update public.review_requests
     set status='answered', answer=v_answer, stills_reviewed=coalesce(p_stills_reviewed,'{}'),
         answer_message_id=v_msg, answered_at=now()
   where id=v_req.id;
  return jsonb_build_object('ok',true,'request_id',v_req.id,'message_id',v_msg,'clips',jsonb_array_length(v_clips));
end
$function$;
revoke all on function public.wl_review_answer_request(bigint,text,bigint[],uuid[]) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname='watchlog_reviewer') then
    grant execute on function public.wl_review_requests(uuid) to watchlog_reviewer;
    grant execute on function public.wl_review_request_sites() to watchlog_reviewer;
    grant execute on function public.wl_review_request_clip(bigint, text, timestamptz, integer) to watchlog_reviewer;
    grant execute on function public.wl_review_request_clips(bigint) to watchlog_reviewer;
    grant execute on function public.wl_review_clip_frame(uuid, integer) to watchlog_reviewer;
    grant execute on function public.wl_review_answer_request(bigint,text,bigint[],uuid[]) to watchlog_reviewer;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Customer: a clip attached to their conversation (or any ready clip of their account), to play.
-- Review clips are for the person who asked and the account's owners and admins.
-- ---------------------------------------------------------------------
create or replace function public.wl_my_clip(p_request_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := wl_my_tenant();
  v_r incident_clip_requests;
begin
  if v_tenant is null then return null; end if;
  select * into v_r from incident_clip_requests where id = p_request_id and tenant_id = v_tenant;
  if v_r.id is null then return null; end if;
  if v_r.review_request_id is not null
     and not exists (select 1 from review_requests q where q.id = v_r.review_request_id and q.user_id = auth.uid())
     and coalesce(wl_my_role(), '') not in ('owner','admin') then
    return null;
  end if;
  return jsonb_build_object(
    'request_id', v_r.id,
    'status', case when v_r.status = 'ready' and v_r.expires_at <= now() then 'expired' else v_r.status end,
    'content_type', v_r.content_type, 'file_extension', v_r.file_extension,
    'bytes', v_r.bytes, 'sha256', v_r.sha256,
    'chunks', (select count(*) from incident_clip_chunks c where c.request_id = v_r.id),
    'playable', v_r.content_type = 'video/mp4' and coalesce(v_r.video_codec, '') = 'h264',
    'start_at', v_r.start_at, 'end_at', v_r.end_at, 'expires_at', v_r.expires_at,
    'camera', (select coalesce(c.name,'Camera') from cameras c where c.id = v_r.camera_id));
end $$;
revoke all on function public.wl_my_clip(uuid) from public, anon;
grant execute on function public.wl_my_clip(uuid) to authenticated;
