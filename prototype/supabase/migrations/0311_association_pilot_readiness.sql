-- Eight-camera common-area pilot: preparation only. No monitoring/alert activation.
CREATE TABLE public.association_pilot_revisions (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 revision integer NOT NULL CHECK(revision>0),
 camera_ids uuid[] NOT NULL CHECK(cardinality(camera_ids)=8),
 mapping jsonb NOT NULL,
 checks jsonb NOT NULL,
 evidence_ref uuid NOT NULL,
 approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,revision)
);
ALTER TABLE public.association_pilot_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.association_pilot_revisions FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_my_association_pilot(p_site uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=public.wl_visit_register_scope(p_site); r public.association_pilot_revisions; profile text; inventory jsonb; mapped_count int;
BEGIN
 SELECT coalesce(b.site_type,s.site_type) INTO profile FROM sites s LEFT JOIN site_business_context b ON b.site_id=s.id AND b.tenant_id=s.tenant_id WHERE s.id=p_site AND s.tenant_id=t;
 IF profile IS DISTINCT FROM 'site_association' THEN RETURN jsonb_build_object('schema','association-pilot-v1','site_id',p_site,'applicable',false);END IF;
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
END $$;
REVOKE ALL ON FUNCTION public.wl_my_association_pilot(uuid) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_my_association_pilot(uuid) TO authenticated;

CREATE FUNCTION public.wl_save_association_pilot(p_site uuid,p_expected integer,p_mapping jsonb,p_checks jsonb,p_ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=public.wl_visit_register_scope(p_site); v int; ids uuid[]; profile text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=t AND user_id=auth.uid() AND role='owner') THEN RAISE EXCEPTION 'Owner approval required' USING errcode='42501';END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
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
END $$;
REVOKE ALL ON FUNCTION public.wl_save_association_pilot(uuid,integer,jsonb,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_save_association_pilot(uuid,integer,jsonb,jsonb,uuid) TO authenticated;
