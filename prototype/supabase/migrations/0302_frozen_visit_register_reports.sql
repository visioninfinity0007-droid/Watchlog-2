-- Counts-only reception register at report creation, not inferred attendance.
-- A missing closure is unknown; an incomplete closure describes recorded entries only.
CREATE FUNCTION public.wl_report_visit_register(p_tenant uuid,p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE closure people_visit_day_closures; n bigint; pending bigint; categories jsonb;
BEGIN
 SELECT * INTO closure FROM people_visit_day_closures WHERE tenant_id=p_tenant AND site_id=p_site AND business_date=p_date;
 IF NOT FOUND THEN
  RETURN jsonb_build_object('schema','visit-register-report-v1','site_id',p_site,'date',p_date,'status','not_confirmed','recorded_visits',NULL,'open_visits',NULL,'categories',NULL);
 END IF;
 SELECT count(*),count(*) FILTER(WHERE departed_at IS NULL),
 jsonb_build_object('visitor',count(*) FILTER(WHERE category='visitor'),
 'temporary_worker',count(*) FILTER(WHERE category='temporary_worker'),
 'contractor',count(*) FILTER(WHERE category='contractor'),
 'recruitment',count(*) FILTER(WHERE category='recruitment'),
 'other',count(*) FILTER(WHERE category='other'))
 INTO n,pending,categories FROM people_visit_register WHERE tenant_id=p_tenant AND site_id=p_site AND business_date=p_date;
 IF closure.completeness='reviewed' AND pending>0 THEN
  RETURN jsonb_build_object('schema','visit-register-report-v1','site_id',p_site,'date',p_date,'status','not_confirmed','recorded_visits',NULL,'open_visits',NULL,'categories',NULL);
 END IF;
 RETURN jsonb_build_object('schema','visit-register-report-v1','site_id',p_site,'date',p_date,
 'status',closure.completeness,'recorded_visits',n,'open_visits',pending,'categories',categories);
END $$;
REVOKE ALL ON FUNCTION public.wl_report_visit_register(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_freeze_report_visit_register() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NOT (coalesce(OLD.payload#>>'{meta,partial_day}','false')='true' AND coalesce(NEW.payload#>>'{meta,partial_day}','false')='false' AND NEW.revision>OLD.revision) THEN
  -- Preserve the original block through narrative/transport edits, even if their revision changes.
  -- A generation refresh may update other numbers, but this independently closed register stays frozen.
  IF OLD.payload ? 'visit_register' THEN
   NEW.payload:=jsonb_set(NEW.payload,'{visit_register}',OLD.payload->'visit_register',true);
  ELSE
   NEW.payload:=NEW.payload-'visit_register';
  END IF;
  RETURN NEW;
  END IF;
 END IF;
 NEW.payload:=NEW.payload-'visit_register';
 IF NEW.payload#>>'{meta,date}'=NEW.report_date::text
 AND coalesce(NEW.payload#>>'{meta,site_id}',NEW.site_id::text)=NEW.site_id::text
 AND NEW.payload#>>'{business_measurements,schema}'='business-measurements-v1'
 AND NEW.payload#>>'{business_measurements,site_id}'=NEW.site_id::text
 AND NEW.payload#>>'{business_measurements,date}'=NEW.report_date::text
 AND EXISTS(SELECT 1 FROM sites WHERE id=NEW.site_id AND tenant_id=NEW.tenant_id) THEN
  NEW.payload:=NEW.payload||jsonb_build_object('visit_register',wl_report_visit_register(NEW.tenant_id,NEW.site_id,NEW.report_date));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl_freeze_report_visit_register() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl_visit_report_freeze BEFORE INSERT OR UPDATE OF payload ON public.report_snapshots
FOR EACH ROW EXECUTE FUNCTION public.wl_freeze_report_visit_register();
