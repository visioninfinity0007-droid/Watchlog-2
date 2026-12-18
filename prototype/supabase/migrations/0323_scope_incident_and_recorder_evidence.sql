-- Explicit pilot scope is maintained by the database owner only. Never infer enrollment from industry.
create table public.association_pilot_sites (
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 site_id uuid primary key references public.sites(id) on delete cascade
);
alter table public.association_pilot_sites enable row level security;
revoke all on public.association_pilot_sites from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.wl_my_association_pilot(p_site uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t uuid:=public.wl_visit_register_scope(p_site); r public.association_pilot_revisions; profile text; inventory jsonb; mapped_count int;
BEGIN
 SELECT coalesce(b.site_type,s.site_type) INTO profile FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id WHERE s.id=p_site AND s.tenant_id=t;
 IF NOT EXISTS (select 1 from public.association_pilot_sites a where a.site_id=p_site and a.tenant_id=t) OR profile IS DISTINCT FROM 'site_association' THEN RETURN jsonb_build_object('schema','association-pilot-v1','site_id',p_site,'applicable',false);END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'purpose',purpose,'configured',is_configured) ORDER BY channel,id),'[]'::jsonb)
 INTO inventory FROM cameras WHERE site_id=p_site AND tenant_id=t AND coalesce(is_canonical,true);
 SELECT * INTO r FROM association_pilot_revisions WHERE site_id=p_site AND tenant_id=t ORDER BY revision DESC LIMIT 1;
 SELECT count(*) INTO mapped_count FROM cameras c WHERE c.site_id=p_site AND c.tenant_id=t AND c.id=ANY(r.camera_ids)
 AND c.is_configured AND coalesce(c.is_canonical,true) AND c.purpose=r.mapping->>c.id::text;
 RETURN jsonb_build_object('schema','association-pilot-v1','site_id',p_site,'applicable',true,
 'can_edit',EXISTS(SELECT 1 FROM memberships WHERE tenant_id=t AND user_id=auth.uid() AND role='owner'),
 'inventory',inventory,'revision',coalesce(r.revision,0),'mapping',coalesce(r.mapping,'{}'::jsonb),
 'checks',coalesce(r.checks,'{}'::jsonb),'evidence_ref',r.evidence_ref,
 'status',CASE WHEN r.revision IS NULL THEN 'not_prepared' WHEN mapped_count<>8 THEN 'mapping_changed'
 WHEN r.checks='{"permission":true,"network":true,"reporting":true,"alerts":true,"privacy":true,"field_acceptance":true}'::jsonb THEN 'attested_ready'
 ELSE 'preparation_incomplete' END,'activation','not_performed');
END $function$;
CREATE OR REPLACE FUNCTION public.wl_save_association_pilot(p_site uuid, p_expected integer, p_mapping jsonb, p_checks jsonb, p_ref uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t uuid:=public.wl_visit_register_scope(p_site); v int; ids uuid[]; profile text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=t AND user_id=auth.uid() AND role='owner') THEN RAISE EXCEPTION 'Owner approval required' USING errcode='42501';END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 PERFORM 1 FROM public.association_pilot_sites a WHERE a.site_id=p_site AND a.tenant_id=t FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pilot unavailable' USING errcode='42501'; END IF;
 SELECT coalesce(b.site_type,s.site_type) INTO profile FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id WHERE s.id=p_site AND s.tenant_id=t;
 IF profile IS DISTINCT FROM 'site_association' THEN RAISE EXCEPTION 'Site association profile required' USING errcode='55000';END IF;
 IF p_expected IS NULL OR p_expected<0 OR p_ref IS NULL OR jsonb_typeof(p_mapping) IS DISTINCT FROM 'object' OR jsonb_typeof(p_checks) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Explicit pilot scope required' USING errcode='22023';END IF;
 IF (SELECT count(*) FROM jsonb_each(p_mapping))<>8 OR EXISTS(SELECT 1 FROM jsonb_each(p_mapping) e WHERE e.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR jsonb_typeof(e.value)<>'string' OR e.value#>>'{}' NOT IN ('common_area','waste_collection','access_road')) THEN RAISE EXCEPTION 'Eight distinct approved camera roles required' USING errcode='22023';END IF;
 IF (SELECT count(*) FROM jsonb_each(p_checks))<>6 OR EXISTS(SELECT 1 FROM jsonb_each(p_checks) e WHERE e.key NOT IN ('permission','network','reporting','alerts','privacy','field_acceptance') OR jsonb_typeof(e.value)<>'boolean') THEN RAISE EXCEPTION 'Six explicit readiness attestations required' USING errcode='22023';END IF;
 SELECT array_agg(key::uuid ORDER BY key) INTO ids FROM jsonb_each(p_mapping);
 -- Validate against the existing configured purposes; this action never remaps cameras.
 IF (SELECT count(*) FROM cameras c WHERE c.site_id=p_site AND c.tenant_id=t AND c.id=ANY(ids)
 AND c.is_configured AND coalesce(c.is_canonical,true) AND c.purpose=p_mapping->>c.id::text)<>8 THEN RAISE EXCEPTION 'Configured camera mapping changed or unavailable' USING errcode='55000';END IF;
 SELECT coalesce(max(revision),0) INTO v FROM association_pilot_revisions WHERE site_id=p_site AND tenant_id=t;
 IF v<>p_expected THEN RAISE EXCEPTION 'Pilot changed; refresh first' USING errcode='40001';END IF;
 INSERT INTO association_pilot_revisions(site_id,tenant_id,revision,camera_ids,mapping,checks,evidence_ref,approved_by)
 VALUES(p_site,t,v+1,ids,p_mapping,p_checks,p_ref,auth.uid());
 RETURN wl_my_association_pilot(p_site);
END $function$;

-- Record only successful inventory syncs. Never infer enrollment or overwrite operator choices.
alter table public.recorders add column camera_sync_at timestamptz, add column last_inventory_count integer;
CREATE OR REPLACE FUNCTION public.wl_sync_recorder_cameras_core(p_tenant_id uuid, p_site_id uuid, p_recorder_id uuid, p_cameras jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_out jsonb := '{}'::jsonb;
  v_row record;
  v_legacy_profiles boolean := false;
begin
  if not exists (
    select 1 from public.recorders r
     where r.id = p_recorder_id
       and r.tenant_id = p_tenant_id
       and r.site_id = p_site_id
       and r.is_configured
  ) then
    raise exception 'recorder not configured for this site'
      using errcode='42501';
  end if;

  -- An empty discovery during reconnect cannot retire existing channels.
  -- Repeated transport profiles in a response share one recorder/channel key.
  if jsonb_typeof(p_cameras)='array' and jsonb_array_length(p_cameras)>0 then
    select jsonb_agg(item order by ord) into p_cameras from (
      select distinct on (item->>'channel') item,ord
      from jsonb_array_elements(p_cameras) with ordinality a(item,ord)
      where coalesce(item->>'channel','')<>'' order by item->>'channel',ord
    ) d;
  end if;
  if p_cameras is null or p_cameras='[]'::jsonb then
    return coalesce((select jsonb_object_agg(channel,id) from public.cameras
      where tenant_id=p_tenant_id and site_id=p_site_id and recorder_id=p_recorder_id and coalesce(is_canonical,true)),'{}'::jsonb);
  end if;

  select exists(
    select 1
      from jsonb_array_elements(coalesce(p_cameras,'[]'::jsonb)) c
     where coalesce(c->>'name','') ~* '^MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
  ) into v_legacy_profiles;

  if v_legacy_profiles then
    with parsed as (
      select c,
             c->>'channel' as transport_channel,
             coalesce(
               substring(c->>'name' from '(?i)^MediaProfile_Channel([0-9]+)_'),
               c->>'channel'
             ) as physical_channel,
             row_number() over (
               partition by coalesce(
                 substring(c->>'name' from '(?i)^MediaProfile_Channel([0-9]+)_'),
                 c->>'channel'
               )
               order by case when (c->>'channel') ~ '^[0-9]+$'
                             then (c->>'channel')::int else -1 end desc,
                        c->>'channel' desc
             ) as rn
        from jsonb_array_elements(coalesce(p_cameras,'[]'::jsonb)) c
       where coalesce(c->>'channel','') <> ''
    )
    insert into public.cameras(
      tenant_id,site_id,recorder_id,channel,physical_channel,name,
      is_configured,analytics_enabled,is_canonical
    )
    select
      p_tenant_id,
      p_site_id,
      p_recorder_id,
      transport_channel,
      physical_channel,
      case when rn=1 then 'Camera '||physical_channel
           else coalesce(nullif(c->>'name',''),'Profile '||transport_channel) end,
      coalesce((c->>'is_configured')::boolean,false),
      (rn=1),
      (rn=1)
      from parsed
    on conflict(recorder_id,channel) do update
      set physical_channel=excluded.physical_channel,
          name=case
            when cameras.is_canonical and cameras.is_configured then cameras.name
            else excluded.name
          end,
          is_canonical=excluded.is_canonical,
          analytics_enabled=case
            when excluded.is_canonical then cameras.analytics_enabled
            else false
          end,
          is_configured=case
            when excluded.is_canonical then cameras.is_configured
            else false
          end;

    for v_row in
      select channel,id
        from public.cameras
       where recorder_id=p_recorder_id
         and channel in (
           select c->>'channel'
             from jsonb_array_elements(coalesce(p_cameras,'[]'::jsonb)) c
         )
    loop
      v_out := v_out || jsonb_build_object(v_row.channel,v_row.id);
    end loop;
    update public.recorders set camera_sync_at=clock_timestamp(),
      last_inventory_count=(select count(distinct coalesce(substring(item->>'name' from '(?i)^MediaProfile_Channel([0-9]+)_'),item->>'channel')) from jsonb_array_elements(coalesce(p_cameras,'[]')) item where coalesce(item->>'channel','')<>'')
    where tenant_id=p_tenant_id and site_id=p_site_id and id=p_recorder_id;
    return v_out;
  end if;

  update public.cameras
     set channel=case
           when exists (
             select 1 from public.cameras t
              where t.recorder_id=cameras.recorder_id
                and t.channel='legacy-profile-'||cameras.channel
           )
             then 'legacy-profile-'||channel||'-'||left(id::text,8)
           else 'legacy-profile-'||channel
         end
   where recorder_id=p_recorder_id
     and physical_channel is not null
     and channel !~ '^legacy-profile-'
     and not (
       is_canonical
       and channel=physical_channel
       and name !~* '^MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
     )
     and exists (
       select 1 from public.cameras x
        where x.id=cameras.id
          and (
            x.name ~* '^Camera [0-9]+$'
            or x.name ~* '^MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
            or exists (
              select 1 from public.cameras y
               where y.recorder_id=x.recorder_id
                 and y.physical_channel=x.physical_channel
                 and y.id<>x.id
                 and y.channel !~ '^legacy-profile-'
            )
          )
     );

  update public.cameras
     set channel=physical_channel,
         name=case
           when name ~* '^(Legacy )?MediaProfile_Channel[0-9]+_(MainStream|SubStream)'
             then 'Camera '||physical_channel
           else name
         end
   where recorder_id=p_recorder_id
     and is_canonical
     and physical_channel is not null
     and channel ~ '^legacy-profile-'
     and not exists (
       select 1 from public.cameras z
        where z.recorder_id=cameras.recorder_id
          and z.channel=cameras.physical_channel
     );

  update public.cameras
     set is_canonical=false,
         is_configured=false,
         analytics_enabled=false
   where recorder_id=p_recorder_id
     and channel ~ '^legacy-profile-';

  insert into public.cameras(
    tenant_id,site_id,recorder_id,channel,physical_channel,name,is_configured,is_canonical
  )
  select
    p_tenant_id,p_site_id,p_recorder_id,
    c->>'channel',c->>'channel',
    coalesce(nullif(c->>'name',''),'Camera '||(c->>'channel')),
    coalesce((c->>'is_configured')::boolean,false),true
  from jsonb_array_elements(coalesce(p_cameras,'[]'::jsonb)) c
  where coalesce(c->>'channel','')<>''
  on conflict(recorder_id,channel) do update
    set physical_channel=excluded.physical_channel,
        name=case when cameras.is_configured then cameras.name else excluded.name end,
        is_canonical=true;

  for v_row in
    select channel,id
      from public.cameras
     where recorder_id=p_recorder_id
       and coalesce(is_canonical,true)
  loop
    v_out := v_out || jsonb_build_object(v_row.channel,v_row.id);
  end loop;
  update public.recorders set camera_sync_at=clock_timestamp(),
      last_inventory_count=(select count(distinct item->>'channel') from jsonb_array_elements(coalesce(p_cameras,'[]')) item where coalesce(item->>'channel','')<>'')
    where tenant_id=p_tenant_id and site_id=p_site_id and id=p_recorder_id;
    return v_out;
end
$function$;

create or replace function public.wl_recorder_board(p_site uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid; result jsonb;
begin
 if p_site is null then
   perform public.wl_platform_require(array['platform_owner','platform_admin']);
 else
   t:=public.wl_visit_register_scope(p_site);
 end if;
 select jsonb_build_object('as_of',now(),'sites',coalesce(jsonb_agg(jsonb_build_object(
   'tenant_id',s.tenant_id,'customer',a.name,'site_id',s.id,'site',s.name,
   'open',(select count(*) from operations_incidents i where i.tenant_id=s.tenant_id and i.site_id=s.id and i.status in ('open','acknowledged')),
   'unassigned',(select count(*) from cameras c where c.tenant_id=s.tenant_id and c.site_id=s.id and coalesce(c.is_canonical,true)
     and not exists(select 1 from recorders r where r.id=c.recorder_id and r.tenant_id=s.tenant_id and r.site_id=s.id and r.is_configured)),
   'recorders',coalesce((select jsonb_agg(jsonb_build_object(
     'id',r.id,'name',coalesce(nullif(r.display_name,''),'Recorder'),'primary',r.is_primary,
     'checked',h.updated_at,'connected',case when h.updated_at>now()-interval '15 min' then h.nvr_reachable and h.nvr_auth_ok end,
     'sync',r.camera_sync_at,'discovered',r.last_inventory_count,
     'cameras',coalesce((select jsonb_agg(jsonb_build_object(
       'id',c.id,'channel',c.channel,'physical',c.physical_channel,'name',c.name,'monitored',c.is_configured,
       'expected',c.signal_expected,'excluded',c.image_review_excluded,
       'open',(select count(*) from operations_incidents i where i.tenant_id=s.tenant_id and i.site_id=s.id and i.camera_id=c.id and i.status in ('open','acknowledged')),
       'capture',case when not coalesce(c.image_review_excluded,false) then
         (select x.captured_at from snapshots x join events ev on ev.id=x.event_id and ev.tenant_id=x.tenant_id and ev.site_id=x.site_id and ev.camera_id=x.camera_id and ev.recorder_id=r.id
          where x.camera_id=c.id and x.site_id=s.id and x.tenant_id=s.tenant_id and x.bytes>0 and x.captured_at<=now()
          order by x.captured_at desc limit 1) end
     ) order by c.channel,c.id) from cameras c where c.tenant_id=s.tenant_id and c.site_id=s.id and c.recorder_id=r.id and coalesce(c.is_canonical,true)),'[]'::jsonb)
   ) order by r.is_primary desc,r.id) from recorders r left join recorder_health h on h.tenant_id=r.tenant_id and h.site_id=r.site_id and h.recorder_id=r.id and h.agent_id=r.bound_agent_id
   where r.site_id=s.id and r.tenant_id=s.tenant_id and r.is_configured),'[]'::jsonb)
 ) order by a.name,s.name,s.id),'[]'::jsonb)) into result from sites s join tenants a on a.id=s.tenant_id
 where p_site is null or (s.id=p_site and s.tenant_id=t);
 return result;
end $$;
revoke all on function public.wl_recorder_board(uuid) from public,anon,service_role;
grant execute on function public.wl_recorder_board(uuid) to authenticated;

-- Reference original media, never duplicate it or extend retention. No nearest-camera fallback.
create or replace function public.wl_incident_media(p_site uuid,p_incident bigint,p_event bigint default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=public.wl_assert_my_site(p_site); i operations_incidents; c cameras;
 evs bigint[]; lo timestamptz; hi timestamptz; frames jsonb; clips jsonb;
begin
 if t is null or t is distinct from public.wl_my_tenant() or not public.wl_is_member(t) then raise exception 'Access denied' using errcode='42501'; end if;
 select * into i from operations_incidents where tenant_id=t and site_id=p_site and id=p_incident;
 if not found then raise exception 'Incident unavailable' using errcode='42501'; end if;
 select * into c from cameras where tenant_id=t and site_id=p_site and id=i.camera_id;
 if not found or coalesce(c.image_review_excluded,false) or i.sensitive or c.recorder_id is null then
   return jsonb_build_object('site_id',p_site,'incident_id',i.id,'restricted',true,'frames','[]'::jsonb,'clips','[]'::jsonb);
 end if;
 lo:=coalesce(i.evidence_window_start,i.incident_started_at,i.occurred_at);
 hi:=coalesce(i.evidence_window_end,i.incident_ended_at,i.last_activity_at,i.occurred_at);
 select array_agg(distinct x::bigint) into evs from jsonb_array_elements_text(
   case when jsonb_typeof(i.detail->'event_ids')='array' then i.detail->'event_ids' else '[]'::jsonb end) x where x~'^[0-9]{1,18}$';
 with candidates as (
   select s.event_id,s.captured_at,s.capture_source,s.content_type,
     row_number() over(order by s.captured_at,s.event_id) rn,count(*) over() n
   from snapshots s join events e on e.id=s.event_id and e.tenant_id=s.tenant_id and e.site_id=s.site_id and e.camera_id=s.camera_id
   where s.site_id=p_site and s.tenant_id=t and s.camera_id=c.id and e.recorder_id=c.recorder_id and s.event_id=any(evs)
    and s.captured_at between lo and hi and s.capture_source in ('event_time','recorder_archive','live_after_event')
    and s.bytes>0 and s.image is not null and s.content_type in ('image/jpeg','image/png','image/webp')
 ), sampled as (
   select * from candidates where n<=12 or rn=1 or rn=n or floor((rn-1)*11.0/(n-1.0+0.000001))<>floor((rn-2)*11.0/(n-1.0+0.000001))
 )
 select coalesce(jsonb_agg(jsonb_build_object('event_id',event_id::text,'at',captured_at,'source',capture_source,
   'type',content_type,'total',n) order by rn),'[]'::jsonb) into frames from sampled;
 if p_event is not null then
   if not exists(select 1 from jsonb_array_elements(frames) f where f->>'event_id'=p_event::text) then return null; end if;
   return (select jsonb_build_object('incident_id',i.id,'site_id',p_site,'event_id',s.event_id::text,'camera_id',c.id,
     'recorder_id',c.recorder_id,'at',s.captured_at,'type',s.content_type,'image_b64',encode(s.image,'base64'))
     from snapshots s where s.tenant_id=t and s.site_id=p_site and s.camera_id=c.id and s.event_id=p_event);
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('request_id',r.id,'status',case when r.expires_at<=now() then 'expired' else r.status::text end,
   'start_at',r.start_at,'end_at',r.end_at,'bytes',r.bytes,'sha256',r.sha256,'content_type',r.content_type,
   'file_extension',r.file_extension,'source',r.source,'expires_at',r.expires_at,
   'chunks',(select count(*) from incident_clip_chunks ch where ch.request_id=r.id)) order by r.start_at,r.id),'[]'::jsonb)
 into clips from incident_clip_requests r
 where r.tenant_id=t and r.site_id=p_site and r.camera_id=c.id and r.recorder_id=c.recorder_id
 and r.end_at>=lo and r.start_at<=hi and (r.operations_incident_id=i.id or
   (r.operations_incident_id is null and r.event_id=any(evs) and exists(select 1 from events e where e.id=r.event_id and e.site_id=p_site and e.tenant_id=t and e.camera_id=c.id and e.recorder_id=c.recorder_id)));
 return jsonb_build_object('site_id',p_site,'incident_id',i.id,'camera_id',c.id,'recorder_id',c.recorder_id,
  'channel',c.channel,'frames',frames,'clips',clips,'start_at',lo,'end_at',hi,'events',coalesce(cardinality(evs),0));
end $$;
revoke all on function public.wl_incident_media(uuid,bigint,bigint) from public,anon,service_role;
grant execute on function public.wl_incident_media(uuid,bigint,bigint) to authenticated;
