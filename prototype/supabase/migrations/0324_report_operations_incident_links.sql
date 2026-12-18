-- Keep each source's identifier space separate. Historical frozen payloads stay unchanged.
-- Upgrade the existing function in place, preserving its owner, ACL and site-day logic.
do $migration$
declare
  fn regprocedure := 'public.wl_daily_intelligence(uuid,date,boolean)'::regprocedure;
  original text := pg_get_functiondef(fn);
  revised text;
begin
  if position('ii.detail_json det' in original)=0
    or position($old$'review_attention', oi.detail->>'review_attention')$old$ in original)=0
    or position($old$'detail', inc.det)$old$ in original)=0 then
    raise exception 'Unexpected incident projection in daily intelligence';
  end if;
  revised := replace(original,'ii.detail_json det','ii.detail_json det, null::text as operations_id');
  revised := replace(revised,$old$'review_attention', oi.detail->>'review_attention')$old$,
    $new$'review_attention', oi.detail->>'review_attention'),
           case when oi.tenant_id=v_site.tenant_id and not coalesce(oi.sensitive,false)
                  and (auth.role()='service_role' or
                       (public.wl_my_tenant()=oi.tenant_id and public.wl_is_member(oi.tenant_id)))
                then oi.id::text end$new$);
  revised := replace(revised,$old$'detail', inc.det)$old$,
    $new$'detail', inc.det) || case when inc.operations_id is not null
             then jsonb_build_object('operations_incident_id',inc.operations_id)
             else '{}'::jsonb end$new$);
  execute revised;
end
$migration$;

-- Walk the existing camera/time index newest first. Verify the unique event by
-- primary key for each candidate before LIMIT, including all scope predicates.
do $migration$
declare
  fn regprocedure := 'public.wl_recorder_board(uuid)'::regprocedure;
  original text := pg_get_functiondef(fn);
  revised text;
begin
  revised := replace(original,$old$ from snapshots x join events ev on ev.id=x.event_id and ev.tenant_id=x.tenant_id and ev.site_id=x.site_id and ev.camera_id=x.camera_id and ev.recorder_id=r.id
          where x.camera_id=c.id and x.site_id=s.id and x.tenant_id=s.tenant_id and x.bytes>0 and x.captured_at<=now()
          $old$,$new$ from snapshots x
          where x.camera_id=c.id and x.site_id=s.id and x.tenant_id=s.tenant_id and x.bytes>0 and x.captured_at<=now()
            and (select ev.tenant_id=x.tenant_id and ev.site_id=x.site_id and ev.camera_id=x.camera_id and ev.recorder_id=r.id
                 from events ev where ev.id=x.event_id)
          $new$);
  if original=revised then raise exception 'Unexpected recorder board query'; end if;
  execute revised;
end
$migration$;
