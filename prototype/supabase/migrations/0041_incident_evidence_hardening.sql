-- =====================================================================
-- 0041 - Incident evidence hardening
--
-- Keep Storage RLS independent of direct table grants by resolving evidence
-- authorization through a tightly scoped SECURITY DEFINER helper. Also reset
-- the bounded claim-attempt counter when a customer explicitly retries a
-- failed/expired clip request.
-- =====================================================================

create or replace function public.wl_can_read_incident_clip_object(p_path text)
returns boolean
language sql
stable
security definer
set search_path=public
as $$
  select exists (
    select 1
      from incident_clip_requests r
     where r.object_path=p_path
       and r.tenant_id=wl_my_tenant()
       and r.status='ready'
       and (r.expires_at is null or r.expires_at>now())
  )
$$;
revoke all on function public.wl_can_read_incident_clip_object(text) from public,anon;
grant execute on function public.wl_can_read_incident_clip_object(text) to authenticated;

drop policy if exists incident_clips_tenant_read on storage.objects;
create policy incident_clips_tenant_read on storage.objects
for select to authenticated
using (
  bucket_id='incident-clips'
  and (storage.foldername(name))[1]=public.wl_my_tenant()::text
  and public.wl_can_read_incident_clip_object(name)
);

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

  select * into v_event from events where id=p_event_id and tenant_id=v_tenant;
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
           attempt_count=0,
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
