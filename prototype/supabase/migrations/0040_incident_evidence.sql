-- =====================================================================
-- 0040 - On-demand incident footage evidence
--
-- WatchLog does NOT continuously upload recorder video. An authenticated
-- tenant user may request a short clip around one stored incident; the onsite
-- agent retrieves that exact time window from the recorder and uploads the
-- bounded result to a private Storage bucket. Recorder credentials and stream
-- URLs never enter Postgres or Storage metadata.
-- =====================================================================

create table if not exists public.incident_clip_requests (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  event_id          bigint not null references public.events(id) on delete cascade,
  site_id           uuid not null references public.sites(id) on delete cascade,
  camera_id         uuid not null references public.cameras(id) on delete cascade,
  agent_id          uuid references public.agents(id) on delete set null,
  requested_by      uuid not null references auth.users(id) on delete restrict,
  pre_seconds       smallint not null default 10,
  post_seconds      smallint not null default 20,
  status            text not null default 'requested',
  attempt_count     smallint not null default 0,
  claimed_at        timestamptz,
  ready_at          timestamptz,
  object_path       text,
  content_type      text,
  bytes             bigint,
  failure_code      text,
  failure_message   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  expires_at        timestamptz,
  constraint incident_clip_event_uniq unique(event_id),
  constraint incident_clip_window_check check (
    pre_seconds between 0 and 60 and post_seconds between 5 and 60
    and pre_seconds + post_seconds <= 120
  ),
  constraint incident_clip_status_check check (
    status in ('requested','claimed','uploading','ready','failed','expired')
  ),
  constraint incident_clip_bytes_check check (bytes is null or bytes between 1 and 50000000),
  constraint incident_clip_path_check check (
    object_path is null or object_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\\.mp4$'
  )
);

create index if not exists incident_clip_tenant_created_idx
  on public.incident_clip_requests(tenant_id, created_at desc);
create index if not exists incident_clip_claim_idx
  on public.incident_clip_requests(site_id, status, created_at)
  where status in ('requested','claimed','uploading');

alter table public.incident_clip_requests enable row level security;
revoke all on table public.incident_clip_requests from public, anon, authenticated;

-- Private bucket. Storage access is read-only for active members of the tenant
-- encoded in the first path segment. Uploads are performed only by the
-- custom-auth Edge Function after agent-secret validation.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('incident-clips', 'incident-clips', false, 50000000,
        array['video/mp4']::text[])
on conflict (id) do update
  set public=false,
      file_size_limit=50000000,
      allowed_mime_types=array['video/mp4']::text[];

drop policy if exists incident_clips_tenant_read on storage.objects;
create policy incident_clips_tenant_read on storage.objects
for select to authenticated
using (
  bucket_id='incident-clips'
  and (storage.foldername(name))[1] = public.wl_my_tenant()::text
  and exists (
    select 1 from public.incident_clip_requests r
     where r.object_path=name
       and r.tenant_id=public.wl_my_tenant()
       and r.status='ready'
       and (r.expires_at is null or r.expires_at > now())
  )
);

-- Customer request. The event determines tenant/site/camera; none are trusted
-- from browser input. At most three clips may be active for a tenant at once
-- so an accidental click storm cannot saturate a site uplink.
create or replace function public.wl_request_incident_clip(
  p_event_id bigint,
  p_pre_seconds int default 10,
  p_post_seconds int default 20
) returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare
  v_tenant uuid:=wl_my_tenant();
  v_user uuid:=auth.uid();
  v_event events%rowtype;
  v_existing incident_clip_requests%rowtype;
  v_id uuid;
begin
  if v_tenant is null or v_user is null then
    raise exception 'active customer account required' using errcode='42501';
  end if;
  if coalesce(p_pre_seconds,-1) not between 0 and 60
     or coalesce(p_post_seconds,-1) not between 5 and 60
     or p_pre_seconds+p_post_seconds > 120 then
    raise exception 'clip window must be between 5 and 120 seconds';
  end if;

  select * into v_event from events
   where id=p_event_id and tenant_id=v_tenant;
  if v_event.id is null then
    raise exception 'incident not found in your account' using errcode='42501';
  end if;
  if v_event.camera_id is null then
    raise exception 'this incident has no camera source to retrieve footage from';
  end if;

  select * into v_existing from incident_clip_requests
   where event_id=p_event_id and tenant_id=v_tenant;
  if v_existing.id is not null then
    if v_existing.status in ('requested','claimed','uploading') then
      return jsonb_build_object('id',v_existing.id,'status',v_existing.status,'existing',true);
    end if;
    if v_existing.status='ready' and (v_existing.expires_at is null or v_existing.expires_at>now()) then
      return jsonb_build_object('id',v_existing.id,'status','ready','existing',true);
    end if;
  end if;

  if (select count(*) from incident_clip_requests
       where tenant_id=v_tenant and status in ('requested','claimed','uploading')) >= 3 then
    raise exception 'three incident clips are already being retrieved; wait for one to finish';
  end if;

  if v_existing.id is null then
    insert into incident_clip_requests
      (tenant_id,event_id,site_id,camera_id,requested_by,pre_seconds,post_seconds)
    values
      (v_tenant,v_event.id,v_event.site_id,v_event.camera_id,v_user,p_pre_seconds,p_post_seconds)
    returning id into v_id;
  else
    update incident_clip_requests
       set requested_by=v_user,
           pre_seconds=p_pre_seconds,
           post_seconds=p_post_seconds,
           status='requested',
           agent_id=null,
           claimed_at=null,
           ready_at=null,
           object_path=null,
           content_type=null,
           bytes=null,
           failure_code=null,
           failure_message=null,
           updated_at=now(),
           expires_at=null
     where id=v_existing.id
    returning id into v_id;
  end if;

  return jsonb_build_object('id',v_id,'status','requested','existing',false);
end $$;
revoke all on function public.wl_request_incident_clip(bigint,int,int) from public,anon;
grant execute on function public.wl_request_incident_clip(bigint,int,int) to authenticated;

create or replace function public.wl_incident_clip_status(p_event_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path=public
as $$
declare v_tenant uuid:=wl_my_tenant();
begin
  if v_tenant is null then return null; end if;
  return (
    select jsonb_build_object(
      'id',r.id,'event_id',r.event_id,'status',
        case when r.status='ready' and r.expires_at<=now() then 'expired' else r.status end,
      'object_path',case when r.status='ready' and (r.expires_at is null or r.expires_at>now()) then r.object_path else null end,
      'content_type',r.content_type,'bytes',r.bytes,
      'requested_at',r.created_at,'ready_at',r.ready_at,'expires_at',r.expires_at,
      'failure_message',case when r.status='failed' then r.failure_message else null end
    ) from incident_clip_requests r
    where r.event_id=p_event_id and r.tenant_id=v_tenant
  );
end $$;
revoke all on function public.wl_incident_clip_status(bigint) from public,anon;
grant execute on function public.wl_incident_clip_status(bigint) to authenticated;

-- Agent queue. A stale claim is safely returned to the queue twice before it
-- becomes failed. Suspended accounts do not dispatch new footage retrieval.
create or replace function public.wl_claim_incident_clip(
  p_agent_id uuid,
  p_agent_key text
) returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare
  v_agent agents;
  v_req incident_clip_requests%rowtype;
  v_event events%rowtype;
  v_channel text;
begin
  v_agent:=wl_auth_agent(p_agent_id,p_agent_key);
  if v_agent.id is null then raise exception 'agent not recognised' using errcode='28000'; end if;
  if not exists(select 1 from tenants t where t.id=v_agent.tenant_id and t.account_status='active') then
    return null;
  end if;

  update incident_clip_requests
     set status=case when attempt_count>=3 then 'failed' else 'requested' end,
         failure_code=case when attempt_count>=3 then 'claim_timeout' else failure_code end,
         failure_message=case when attempt_count>=3 then 'The recorder did not finish retrieving this clip.' else failure_message end,
         agent_id=case when attempt_count>=3 then agent_id else null end,
         claimed_at=case when attempt_count>=3 then claimed_at else null end,
         updated_at=now()
   where site_id=v_agent.site_id
     and status in ('claimed','uploading')
     and claimed_at < now()-interval '5 minutes';

  select * into v_req from incident_clip_requests
   where site_id=v_agent.site_id and tenant_id=v_agent.tenant_id and status='requested'
   order by created_at
   for update skip locked
   limit 1;
  if v_req.id is null then return null; end if;

  update incident_clip_requests
     set status='claimed',agent_id=v_agent.id,claimed_at=now(),attempt_count=attempt_count+1,updated_at=now()
   where id=v_req.id;

  select * into v_event from events where id=v_req.event_id and tenant_id=v_agent.tenant_id;
  select channel into v_channel from cameras where id=v_req.camera_id and site_id=v_agent.site_id;
  if v_event.id is null or v_channel is null then
    update incident_clip_requests set status='failed',failure_code='source_missing',
      failure_message='The incident camera is no longer available.',updated_at=now() where id=v_req.id;
    return null;
  end if;

  return jsonb_build_object(
    'request_id',v_req.id,'event_id',v_req.event_id,'channel',v_channel,
    'event_type',v_event.event_type,
    'start_at',v_event.device_ts-make_interval(secs=>v_req.pre_seconds),
    'end_at',v_event.device_ts+make_interval(secs=>v_req.post_seconds),
    'max_bytes',50000000
  );
end $$;
revoke all on function public.wl_claim_incident_clip(uuid,text) from public,authenticated;
grant execute on function public.wl_claim_incident_clip(uuid,text) to anon;

create or replace function public.wl_fail_incident_clip(
  p_agent_id uuid,p_agent_key text,p_request_id uuid,p_code text,p_message text
) returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare v_agent agents; v_rows int;
begin
  v_agent:=wl_auth_agent(p_agent_id,p_agent_key);
  if v_agent.id is null then raise exception 'agent not recognised' using errcode='28000'; end if;
  update incident_clip_requests
     set status='failed',failure_code=left(coalesce(p_code,'retrieval_failed'),60),
         failure_message=left(coalesce(nullif(btrim(p_message),''),'The recorder could not provide this incident clip.'),240),
         updated_at=now()
   where id=p_request_id and tenant_id=v_agent.tenant_id and site_id=v_agent.site_id
     and agent_id=v_agent.id and status in ('claimed','uploading');
  get diagnostics v_rows=row_count;
  if v_rows=0 then raise exception 'clip request not assigned to this agent' using errcode='42501'; end if;
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.wl_fail_incident_clip(uuid,text,uuid,text,text) from public,authenticated;
grant execute on function public.wl_fail_incident_clip(uuid,text,uuid,text,text) to anon;

-- Service-role-only helpers for the custom-auth upload Edge Function.
create or replace function public.wl_incident_clip_upload_context(
  p_agent_id uuid,p_agent_key text,p_request_id uuid
) returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare v_agent agents; v_req incident_clip_requests%rowtype; v_path text;
begin
  v_agent:=wl_auth_agent(p_agent_id,p_agent_key);
  if v_agent.id is null then raise exception 'agent not recognised' using errcode='28000'; end if;
  select * into v_req from incident_clip_requests
   where id=p_request_id and tenant_id=v_agent.tenant_id and site_id=v_agent.site_id
     and agent_id=v_agent.id and status in ('claimed','uploading') for update;
  if v_req.id is null then raise exception 'clip request not assigned to this agent' using errcode='42501'; end if;
  v_path:=v_agent.tenant_id::text||'/'||v_req.id::text||'.mp4';
  update incident_clip_requests set status='uploading',object_path=v_path,updated_at=now() where id=v_req.id;
  return jsonb_build_object('tenant_id',v_agent.tenant_id,'request_id',v_req.id,
                            'object_path',v_path,'max_bytes',50000000);
end $$;
revoke all on function public.wl_incident_clip_upload_context(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.wl_incident_clip_upload_context(uuid,text,uuid) to service_role;

create or replace function public.wl_complete_incident_clip(
  p_request_id uuid,p_object_path text,p_content_type text,p_bytes bigint
) returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare v_rows int;
begin
  if p_content_type <> 'video/mp4' or p_bytes not between 1 and 50000000 then
    raise exception 'invalid incident clip upload';
  end if;
  update incident_clip_requests
     set status='ready',object_path=p_object_path,content_type=p_content_type,bytes=p_bytes,
         ready_at=now(),expires_at=now()+interval '7 days',failure_code=null,failure_message=null,updated_at=now()
   where id=p_request_id and status='uploading' and object_path=p_object_path;
  get diagnostics v_rows=row_count;
  if v_rows=0 then raise exception 'incident clip request is not uploadable' using errcode='42501'; end if;
  return jsonb_build_object('ok',true,'expires_at',now()+interval '7 days');
end $$;
revoke all on function public.wl_complete_incident_clip(uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.wl_complete_incident_clip(uuid,text,text,bigint) to service_role;

-- Extend incident history with evidence state and a safe provenance label.
create or replace function public.wl_incidents(
  p_days int default 7,p_site uuid default null,p_type text default null
) returns jsonb
language plpgsql
stable
security definer
set search_path=public
as $$
declare v_tenant uuid:=wl_my_tenant(); v_days int:=least(greatest(coalesce(p_days,7),1),90);
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object(
      'event_id',e.id,'site',s.name,'site_id',e.site_id,'camera',c.name,'camera_id',e.camera_id,
      'event_type',e.event_type,'device_ts',e.device_ts,
      'has_snapshot',exists(select 1 from snapshots sn where sn.event_id=e.id),
      'evidence_source',case
        when e.payload->>'classification_source'='recorder_ai' then 'Recorder AI'
        when e.payload->>'classification_source'='watchlog_local_ai' then 'WatchLog AI'
        else 'Recorder event' end,
      'clip_status',case
        when cr.status='ready' and cr.expires_at<=now() then 'expired' else cr.status end,
      'clip_ready_at',cr.ready_at,'clip_expires_at',cr.expires_at
    ) as x
    from events e join sites s on s.id=e.site_id left join cameras c on c.id=e.camera_id
    left join incident_clip_requests cr on cr.event_id=e.id and cr.tenant_id=e.tenant_id
    where e.tenant_id=v_tenant and e.device_ts>now()-make_interval(days=>v_days)
      and (p_site is null or e.site_id=p_site) and (p_type is null or e.event_type=p_type)
    order by e.device_ts desc limit 300
  ) q),'[]'::jsonb);
end $$;
revoke all on function public.wl_incidents(int,uuid,text) from public,anon;
grant execute on function public.wl_incidents(int,uuid,text) to authenticated;
