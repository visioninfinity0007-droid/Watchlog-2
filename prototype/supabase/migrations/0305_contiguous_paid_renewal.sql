-- Separately paid contiguous terms: preserve the original grant and apply each term at its own time.
-- No scheduler or time-dependent row mutation is needed for server-side authorization.
ALTER TABLE public.site_quote_fulfillments ADD COLUMN continuity_anchor uuid REFERENCES public.site_quote_fulfillments(quote_id) ON DELETE RESTRICT;
ALTER TABLE public.site_quote_fulfillments ADD CONSTRAINT wl_continuity_anchor_requires_previous CHECK(continuity_anchor IS NULL OR (renewal_of IS NOT NULL AND continuity_anchor<>quote_id));

CREATE VIEW public.wl_camera_feature_periods AS
 SELECT e.camera_id,e.feature_key,e.starts_at,e.ends_at,e.enabled,e.authorization_ref,e.source,e.updated_at
 FROM public.camera_feature_entitlements e
 UNION ALL
 SELECT c.id,i->>'feature_key',f.starts_at,f.ends_at,true,'quote:'||f.quote_id::text,'purchase',f.approved_at
 FROM public.site_quote_fulfillments f JOIN public.site_service_quotes q ON q.id=f.quote_id AND q.site_id=f.site_id AND q.tenant_id=f.tenant_id
 CROSS JOIN LATERAL jsonb_array_elements(q.features) i
 JOIN public.cameras c ON c.id=(i->>'camera_id')::uuid AND c.site_id=f.site_id AND c.tenant_id=f.tenant_id
 WHERE f.continuity_anchor IS NOT NULL AND f.cancelled_at IS NULL AND c.is_configured AND c.analytics_enabled AND coalesce(c.is_canonical,true);
REVOKE ALL ON public.wl_camera_feature_periods FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

-- Select a single display row per feature. Effective first, then earliest upcoming, then latest ended.
CREATE VIEW public.wl_camera_feature_display AS
 SELECT DISTINCT ON (camera_id,feature_key) * FROM public.wl_camera_feature_periods
 ORDER BY camera_id,feature_key,
 CASE WHEN enabled AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now()) THEN 0
      WHEN enabled AND starts_at>now() THEN 1 ELSE 2 END,
 CASE WHEN enabled AND starts_at>now() THEN starts_at END ASC NULLS LAST,starts_at DESC;
REVOKE ALL ON public.wl_camera_feature_display FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

-- Protect the retained anchor row while a paid successor remains outstanding.
CREATE FUNCTION public.wl_guard_continuity_anchor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.site_quote_fulfillments f
 JOIN public.site_service_quotes q ON q.id=f.quote_id
 CROSS JOIN LATERAL jsonb_array_elements(q.features) i
 WHERE f.continuity_anchor IS NOT NULL AND f.cancelled_at IS NULL AND f.ends_at>now()
 AND i->>'camera_id'=OLD.camera_id::text AND i->>'feature_key'=OLD.feature_key) THEN
  IF TG_OP='UPDATE' AND NEW.enabled=false AND OLD.enabled=true
   AND (to_jsonb(NEW)-'enabled'-'updated_at')=(to_jsonb(OLD)-'enabled'-'updated_at')
   AND EXISTS(SELECT 1 FROM public.site_quote_fulfillments f WHERE OLD.authorization_ref='quote:'||f.quote_id::text AND f.cancelled_at IS NOT NULL) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Cancel or reconcile outstanding paid renewal before editing anchor grant' USING errcode='55000';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl_guard_continuity_anchor() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl_continuity_anchor_guard BEFORE UPDATE OR DELETE ON public.camera_feature_entitlements FOR EACH ROW EXECUTE FUNCTION public.wl_guard_continuity_anchor();

create or replace function public.wl_camera_feature_allowed(p_site uuid,p_camera uuid,p_key text,p_at timestamptz)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from public.cameras c where c.id=p_camera and c.site_id=p_site
    and (not exists(select 1 from public.camera_feature_entitlement_sites s where s.site_id=p_site)
      or exists(select 1 from public.wl_camera_feature_periods e
        where e.camera_id=c.id and e.feature_key=p_key and e.enabled
          and e.starts_at<=p_at and (e.ends_at is null or p_at<e.ends_at))))
$$;
revoke all on function public.wl_camera_feature_allowed(uuid,uuid,text,timestamptz) from public,anon,authenticated,service_role;

create or replace function public.wl_my_camera_features(p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_tenant uuid:=public.wl_assert_my_site(p_site); v_managed boolean;
begin
  select exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) into v_managed;
  return jsonb_build_object('site_id',p_site,'managed',v_managed,'features',coalesce((
    select jsonb_agg(jsonb_build_object('camera_id',e.camera_id,'feature_key',e.feature_key,
      'starts_at',e.starts_at,'ends_at',e.ends_at,'enabled',e.enabled,
      'effective',v_managed and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at))
      order by e.camera_id,e.feature_key)
    from public.wl_camera_feature_display e join public.cameras c on c.id=e.camera_id
    where c.site_id=p_site and c.tenant_id=v_tenant),'[]'::jsonb));
end $$;
revoke all on function public.wl_my_camera_features(uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_my_camera_features(uuid) to authenticated;

create or replace function public.wl_agent_analytics_config(
  p_agent_id uuid,
  p_agent_key text,
  p_known_version bigint default 0
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_agent public.agents;
  v_version bigint;
  v_multi boolean;
  v_config jsonb;
  v_requests jsonb;
begin
  v_agent := public.wl_auth_agent(p_agent_id,p_agent_key);
  if v_agent.id is null then
    raise exception 'agent not recognised' using errcode='28000';
  end if;

  perform public.wl_assert_current_agent_authority(
    v_agent.id,v_agent.site_id
  );

  select analytics_config_version,coalesce(multi_agent_enabled,false)
    into v_version,v_multi
    from public.sites
   where id=v_agent.site_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'request_id',cr.id,
        'camera_id',cr.camera_id,
        'recorder_id',c.recorder_id,
        'channel',c.channel
      )
      order by cr.requested_at
    ),
    '[]'::jsonb
  )
  into v_requests
  from public.camera_snapshot_requests cr
  join public.cameras c
    on c.id=cr.camera_id
   and c.tenant_id=v_agent.tenant_id
   and c.site_id=v_agent.site_id
   and c.recorder_id is not null
  where cr.site_id=v_agent.site_id
    and cr.tenant_id=v_agent.tenant_id
    and cr.completed_at is null
    and coalesce(c.is_canonical,true);

  -- Managed sites need a token that changes at an effective-date boundary even
  -- when nobody writes a row. Keep it within JSON's safe integer range.
  if exists(select 1 from public.camera_feature_entitlement_sites where site_id=v_agent.site_id) then
    select 4503599627370496 + (hashtextextended(v_version::text || ':' ||
      coalesce(string_agg(e.camera_id::text || ':' || e.feature_key,',' order by e.camera_id,e.feature_key),''),0)
      & 4503599627370495::bigint)
      into v_version
      from public.wl_camera_feature_periods e join public.cameras c on c.id=e.camera_id
      where c.site_id=v_agent.site_id and c.tenant_id=v_agent.tenant_id
        and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at);
  end if;
  if coalesce(p_known_version,0)=v_version then
    return jsonb_build_object(
      'version',v_version,
      'changed',false,
      'multi_agent_enabled',v_multi,
      'snapshot_requests',v_requests
    );
  end if;

  select jsonb_build_object(
    'site_id',s.id,
    'site_type',s.site_type,
    'timezone',s.timezone,
    'version',v_version,
    'multi_agent_enabled',coalesce(s.multi_agent_enabled,false),
    'schedules',coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',ms.id,
          'name',ms.name,
          'timezone',ms.timezone,
          'schedule',ms.schedule_json,
          'enabled',ms.enabled
        )
      )
      from public.monitoring_schedules ms
      where ms.site_id=s.id and ms.enabled
    ),'[]'::jsonb),
    'cameras',coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',c.id,
          'recorder_id',c.recorder_id,
          'channel',c.channel,
          'name',c.name,
          'purpose',c.purpose,
          'analytics_enabled',c.analytics_enabled,
          'rules',coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id',r.id,
                'analytic_key',r.analytic_key,
                'name',r.name,
                'rule_type',r.rule_type,
                'object_classes',r.object_classes,
                'geometry',r.geometry_json,
                'direction',r.direction_json,
                'schedule_id',r.schedule_id,
                'dwell_seconds',r.dwell_seconds,
                'sample_seconds',r.sample_seconds,
                'severity',r.severity,
                'promote_incident',r.promote_incident,
                'occupancy_min',r.occupancy_min,
                'occupancy_max',r.occupancy_max,
                'confidence_min',r.confidence_min,
                'cooldown_seconds',r.cooldown_seconds,
                'actions',coalesce(r.actions,'[]'::jsonb),
                'evidence_json',coalesce(r.evidence_json,'{}'::jsonb),
                'sensitive',coalesce(r.sensitive,false),
                'review_required',coalesce(r.review_required,false),
                'rule_version',r.rule_version
              )
            )
            from public.monitoring_rules r
            where r.camera_id=c.id
              and r.enabled
              and r.rule_type<>'health'
              and public.wl_camera_feature_allowed(s.id,c.id,r.analytic_key,now())
          ),'[]'::jsonb)
        )
        order by
          c.recorder_id,
          case when c.channel~'^[0-9]+$' then c.channel::int
               else 2147483647 end,
          c.channel
      )
      from public.cameras c
      where c.site_id=s.id
        and c.tenant_id=v_agent.tenant_id
        and c.analytics_enabled
        and coalesce(c.is_canonical,true)
    ),'[]'::jsonb)
  )
  into v_config
  from public.sites s
  where s.id=v_agent.site_id
    and s.tenant_id=v_agent.tenant_id;

  return jsonb_build_object(
    'version',v_version,
    'changed',true,
    'multi_agent_enabled',v_multi,
    'config',v_config,
    'snapshot_requests',v_requests
  );
end
$function$;

-- Explicit commercial inventory; separate configured rules from purchased grants.
create or replace function public.wl_platform_camera_features(p_tenant uuid,p_site uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare managed boolean;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
  if not exists(select 1 from public.sites where id=p_site and tenant_id=p_tenant) then
    raise exception 'site unavailable' using errcode='42501'; end if;
  select exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) into managed;
  return jsonb_build_object('tenant_id',p_tenant,'site_id',p_site,'managed',managed,
    'cameras',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'channel',c.channel,
      'analytics_enabled',c.analytics_enabled,'configured',c.is_configured) order by c.channel,c.id)
      from public.cameras c where c.tenant_id=p_tenant and c.site_id=p_site and coalesce(c.is_canonical,true)),'[]'::jsonb),
    'features',coalesce((select jsonb_agg(to_jsonb(e)||jsonb_build_object('effective',
      e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at)) order by e.camera_id,e.feature_key)
      from public.wl_camera_feature_display e join public.cameras c on c.id=e.camera_id
      where c.tenant_id=p_tenant and c.site_id=p_site),'[]'::jsonb),
    'unreconciled',coalesce((select jsonb_agg(jsonb_build_object('rule_id',r.id,'camera_id',r.camera_id,
      'feature_key',r.analytic_key,'name',r.name) order by r.camera_id,r.id)
      from public.monitoring_rules r where r.tenant_id=p_tenant and r.site_id=p_site and r.enabled and r.rule_type<>'health'
      and not exists(select 1 from public.wl_camera_feature_periods e where e.camera_id=r.camera_id
        and e.feature_key=r.analytic_key and e.enabled and e.starts_at<=now() and (e.ends_at is null or now()<e.ends_at))),'[]'::jsonb));
end $$;
revoke all on function public.wl_platform_camera_features(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_camera_features(uuid,uuid) to authenticated;
CREATE OR REPLACE FUNCTION public.wl36_occupancy_manifest(p_site uuid,p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE m jsonb:=wl_review_manifest(p_site); cams jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM camera_feature_entitlement_sites WHERE site_id=p_site) THEN RETURN m;END IF;
 SELECT coalesce(jsonb_agg(v||jsonb_build_object('occupancy_authorized_from',extract(epoch from e.starts_at),
  'occupancy_authorized_until',extract(epoch from e.ends_at)) ORDER BY v->>'camera_id'),'[]'::jsonb) INTO cams
 FROM jsonb_array_elements(m->'cameras') v
 JOIN cameras c ON c.id=(v->>'camera_id')::uuid AND c.site_id=p_site AND c.tenant_id=(m->>'tenant_id')::uuid
 JOIN wl_camera_feature_periods e ON e.camera_id=c.id AND e.feature_key='occupancy'
 WHERE c.is_configured AND c.analytics_enabled AND coalesce(c.is_canonical,true)
 AND NOT coalesce(c.image_review_excluded,false) AND e.enabled AND e.starts_at<=now()
 AND (e.ends_at IS NULL OR e.ends_at>now())
 AND (p_start IS NULL OR (e.starts_at<=p_start AND (e.ends_at IS NULL OR e.ends_at>=p_start+interval '15 minutes')));
 -- The current WL36 numerical contract supports visible occupancy only. Other analytics are not authorized by this grant.
 RETURN m||jsonb_build_object('cameras',cams,'custom_metrics','[]'::jsonb,'active_monitoring_rules','[]'::jsonb,
  'restaurant',NULL,'entitlement_scope','managed_occupancy_only',
  'registry_policy','Only authorized visible occupancy is supported here; other features require a separate validated contract.');
END $$;
REVOKE ALL ON FUNCTION public.wl36_occupancy_manifest(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

create or replace function public.wl_guard_fulfilled_quote_grant()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare f public.site_quote_fulfillments; q public.site_service_quotes;
begin
 if tg_op='UPDATE' then
  if exists(select 1 from public.site_quote_fulfillments x where old.authorization_ref='quote:'||x.quote_id::text
    and old.source='purchase' and x.cancelled_at is null and x.ends_at>now()) then
   raise exception 'Cancel or reconcile the fulfilled proposal before changing its grant' using errcode='55000';end if;
 end if;
 if new.authorization_ref like 'quote:%' and new.source='purchase' then
  select * into f from public.site_quote_fulfillments x where new.authorization_ref='quote:'||x.quote_id::text;
  if not found or f.continuity_anchor is not null then raise exception 'Unknown or separate-period quote authorization' using errcode='55000';end if;
  select * into q from public.site_service_quotes where id=f.quote_id;
  if not exists(select 1 from jsonb_array_elements(q.features) i where (i->>'camera_id')::uuid=new.camera_id and i->>'feature_key'=new.feature_key)
   or new.starts_at<>f.starts_at or new.ends_at is distinct from f.ends_at or (new.enabled and (f.cancelled_at is not null or f.ends_at<=now())) then
   raise exception 'Grant does not match fulfilled scope' using errcode='55000';end if;
 end if;
 return new;
end $$;
revoke all on function public.wl_guard_fulfilled_quote_grant() from public,anon,authenticated,service_role;
create or replace function public.wl_platform_renew_site_quote(p_tenant uuid,p_site uuid,p_quote uuid,p_previous uuid,p_contract bigint,p_invoice bigint,p_payment bigint,p_start date,p_ref text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare previous public.site_quote_fulfillments; prior_quote public.site_service_quotes; anchor public.site_quote_fulfillments; separate_term boolean;
 q public.site_service_quotes; f public.site_quote_fulfillments; i public.commercial_invoices;
 c public.commercial_contracts; p public.commercial_manual_payments; item jsonb;
 tz text; today_local date; end_day date; starts timestamptz; ends timestamptz; grant_ref text; checked jsonb;
begin
 perform public.wl_platform_require(array['platform_owner']);
 select coalesce(nullif(timezone,''),'UTC') into tz from public.sites where id=p_site and tenant_id=p_tenant for update;
 if not found then raise exception 'Site unavailable' using errcode='42501';end if;
 if p_start is null or not isfinite(p_start) or length(btrim(coalesce(p_ref,''))) not between 4 and 200
 or length(btrim(coalesce(p_reason,''))) not between 4 and 500 then
 raise exception 'Verified approval reference and reason required' using errcode='22023';end if;
 select * into q from public.site_service_quotes where id=p_quote and tenant_id=p_tenant and site_id=p_site;
 if not found then raise exception 'Proposal unavailable' using errcode='42501';end if;
 select * into f from public.site_quote_fulfillments where quote_id=q.id;
 if found then
  if f.renewal_of is distinct from p_previous or f.contract_id is distinct from p_contract or f.invoice_id is distinct from p_invoice or f.payment_id is distinct from p_payment
  or (f.starts_at at time zone tz)::date is distinct from p_start or f.approval_ref<>btrim(p_ref) then
   raise exception 'Proposal already fulfilled under different evidence' using errcode='23505';end if;
  return public.wl_quote_fulfillment_projection(f);
 end if;
 select * into previous from public.site_quote_fulfillments where quote_id=p_previous and tenant_id=p_tenant and site_id=p_site for update;
 if not found or previous.cancelled_at is not null or p_previous=q.id then
  raise exception 'Non-cancelled paid predecessor required' using errcode='55000';end if;
 if exists(select 1 from public.site_quote_fulfillments where renewal_of=p_previous) then
  raise exception 'Previous authorization already renewed' using errcode='23505';end if;
 select * into prior_quote from public.site_service_quotes where id=p_previous and tenant_id=p_tenant and site_id=p_site;
 if not found or q.camera_ids @> prior_quote.camera_ids is not true or prior_quote.camera_ids @> q.camera_ids is not true
 or jsonb_array_length(q.features)<>jsonb_array_length(prior_quote.features)
 or exists(select 1 from jsonb_array_elements(q.features) x where not exists(
  select 1 from jsonb_array_elements(prior_quote.features) y where x->>'camera_id'=y->>'camera_id' and x->>'feature_key'=y->>'feature_key')) then
  raise exception 'Renewal requires the exact previous camera and feature scope' using errcode='55000';end if;
 if q.state<>'accepted' or q.monthly_minor<=0 or jsonb_array_length(q.features)=0 then
 raise exception 'Accepted positive-value feature proposal required' using errcode='55000';end if;
 if not exists(select 1 from public.tenants where id=p_tenant and account_status='active') or
 not exists(select 1 from public.camera_feature_entitlement_sites where site_id=p_site) then
 raise exception 'Active account and reconciled site enrollment required' using errcode='55000';end if;
 today_local:=(now() at time zone tz)::date;
 separate_term:=previous.ends_at>now() OR previous.continuity_anchor IS NOT NULL;
 SELECT * INTO anchor FROM public.site_quote_fulfillments WHERE quote_id=coalesce(previous.continuity_anchor,previous.quote_id)
  AND tenant_id=p_tenant AND site_id=p_site;
 IF NOT FOUND THEN RAISE EXCEPTION 'Previous grant anchor unavailable' USING errcode='55000';END IF;

 end_day:=(p_start+interval '1 month')::date;
 if p_start<today_local or p_start>today_local+30 then raise exception 'Choose current or next 30 local dates' using errcode='22023';end if;
 starts:=greatest(now(),p_start::timestamp at time zone tz);
 IF previous.ends_at>now() AND (p_start::timestamp at time zone tz) IS DISTINCT FROM previous.ends_at THEN
  RAISE EXCEPTION 'Advance renewal must begin exactly at current paid term end' USING errcode='55000';END IF;
 IF starts<previous.ends_at THEN RAISE EXCEPTION 'Renewal cannot overlap previous term' USING errcode='55000';END IF;

 ends:=end_day::timestamp at time zone tz;
 -- Lock evidence in a consistent order; payment references must not be ambiguous.
 select * into c from public.commercial_contracts where id=p_contract and tenant_id=p_tenant for update;
 if not found or c.status<>'signed' or c.signed_at is null or c.currency<>q.currency or c.starts_on is null
 or c.starts_on>p_start or c.ends_on is null or c.ends_on<end_day-1
 or c.value_minor is null or c.value_minor<q.monthly_minor then
 raise exception 'Signed agreement covering the proposed period required' using errcode='55000';end if;
 select * into i from public.commercial_invoices where id=p_invoice and tenant_id=p_tenant for update;
 if not found or i.status<>'paid' or i.paid_at is null or i.currency<>q.currency
 or i.subtotal_minor<>q.monthly_minor or i.total_minor<>i.subtotal_minor+i.tax_minor then
 raise exception 'Matching paid invoice required' using errcode='55000';end if;
 -- Serialize against legacy payment inserts while checking uniqueness and exact settlement.
 lock table public.commercial_manual_payments in share row exclusive mode;
 select * into p from public.commercial_manual_payments where id=p_payment and tenant_id=p_tenant and invoice_id=i.id;
 if not found or p.currency<>i.currency or p.amount_minor<>i.total_minor or p.received_at>now()
 or length(btrim(coalesce(p.reference,'')))<4 or p.received_at<q.created_at
 or (select count(*) from public.commercial_manual_payments m where m.invoice_id=i.id)<>1
 or (select count(*) from public.commercial_manual_payments m where lower(btrim(m.reference))=lower(btrim(p.reference)))<>1 then
 raise exception 'One exact, uniquely referenced recorded settlement required' using errcode='55000';end if;
 if exists(select 1 from public.site_quote_fulfillments x where x.invoice_id=i.id or x.payment_id=p.id) then
 raise exception 'Settlement already allocated' using errcode='23505';end if;
 checked:=public.wl_quote_validate(p_tenant,p_site,q.camera_ids,q.features,q.base_rate_minor);
 if (checked->>'monthly_minor')::bigint<>q.monthly_minor then raise exception 'Proposal amount changed' using errcode='55000';end if;
 for item in select value from jsonb_array_elements(q.features) loop
  if not exists(select 1 from public.cameras cam where cam.id=(item->>'camera_id')::uuid and cam.site_id=p_site
   and cam.tenant_id=p_tenant and coalesce(cam.is_canonical,true) and cam.is_configured and cam.analytics_enabled) then
   raise exception 'Selected analytics camera is not configured' using errcode='55000';end if;
  -- Each current row must still be the exact expired purchase grant; no override, revocation, or scope replacement.
  perform 1 from public.camera_feature_entitlements e where e.camera_id=(item->>'camera_id')::uuid
   and e.feature_key=item->>'feature_key' and e.source='purchase' and (e.enabled OR (previous.continuity_anchor IS NOT NULL AND anchor.cancelled_at IS NOT NULL))
   and e.authorization_ref='quote:'||anchor.quote_id::text and e.starts_at=anchor.starts_at and e.ends_at=anchor.ends_at for update;
  if not found then raise exception 'Previous grant changed; separate reconciliation required' using errcode='55000';end if;
 end loop;
 insert into public.site_quote_fulfillments(quote_id,tenant_id,site_id,contract_id,invoice_id,payment_id,starts_at,ends_at,approval_ref,approved_by,renewal_of,continuity_anchor)
 values(q.id,p_tenant,p_site,c.id,i.id,p.id,starts,ends,btrim(p_ref),auth.uid(),p_previous,case when separate_term then anchor.quote_id else null end) returning * into f;
 IF separate_term THEN
  perform public.wl_analytics_bump_site(p_site);
 ELSE
 grant_ref:='quote:'||q.id::text;
 for item in select value from jsonb_array_elements(q.features) loop
  perform public.wl_platform_set_camera_feature(p_tenant,p_site,(item->>'camera_id')::uuid,item->>'feature_key',
   starts,ends,true,'purchase',grant_ref,p_reason);
 end loop;
 END IF;
 perform public.wl_platform_write_audit(p_tenant,'site_quote_renewed',p_reason,null,to_jsonb(f));
 return public.wl_quote_fulfillment_projection(f);
end $$;
revoke all on function public.wl_platform_renew_site_quote(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_renew_site_quote(uuid,uuid,uuid,uuid,bigint,bigint,bigint,date,text,text) to authenticated;
