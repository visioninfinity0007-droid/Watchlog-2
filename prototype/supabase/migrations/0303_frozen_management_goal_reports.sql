-- Freeze date-specific management targets from their approved historical definitions.
-- Measures register closeouts only; no camera inference, no automatic tickets.
CREATE FUNCTION public.wl_report_management_goals(p_tenant uuid,p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE day_info jsonb; finish timestamptz; g site_management_goals; h record;
 d jsonb; dates jsonb; n int; actual int; state text; rows jsonb:='[]';
BEGIN
 day_info:=wl_goal_day_internal(p_tenant,p_site,p_date);
 IF day_info->>'state' IS DISTINCT FROM 'scheduled' OR day_info->>'complete' IS DISTINCT FROM 'true' THEN
  RETURN jsonb_build_object('schema','management-goal-report-v1','site_id',p_site,'date',p_date,'status','calendar_unconfirmed','goals',rows);
 END IF;
 finish:=(day_info->>'to')::timestamptz;
 FOR h IN SELECT DISTINCT ON (goal_id) definition FROM site_management_goal_history
  WHERE tenant_id=p_tenant AND site_id=p_site AND recorded_at<=finish
  ORDER BY goal_id,revision DESC LOOP
  g:=jsonb_populate_record(NULL::site_management_goals,h.definition);
  IF g.site_id IS DISTINCT FROM p_site OR g.tenant_id IS DISTINCT FROM p_tenant OR g.starts_on>p_date OR NOT g.active THEN CONTINUE; END IF;
  d:=wl_goal_dates_internal(p_tenant,p_site,g.period_days,p_date);
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'date'),'[]') INTO dates FROM jsonb_array_elements(d->'days') x
   WHERE (x->>'date')::date>=g.starts_on AND x->>'state'='scheduled' AND x->>'complete'='true';
  n:=jsonb_array_length(dates);
  actual:=NULL;
  IF n=g.period_days AND dates->(n-1)->>'date'=p_date::text THEN
   SELECT count(*) INTO actual FROM jsonb_array_elements(dates) x
   JOIN people_visit_day_closures c ON c.tenant_id=p_tenant AND c.site_id=p_site AND c.business_date=(x->>'date')::date
   WHERE g.metric='register_closed_days' OR c.completeness='reviewed';
  END IF;
  state:=CASE WHEN actual IS NULL THEN 'collecting' WHEN actual>=g.target THEN 'met' ELSE 'below_target' END;
  rows:=rows||jsonb_build_array(jsonb_build_object('metric',g.metric,'revision',g.revision,'target',g.target,'period_days',g.period_days,
   'actual',actual,'status',state,'observed_days',n,'period_start',dates->0->>'date','period_end',dates->(n-1)->>'date'));
 END LOOP;
 RETURN jsonb_build_object('schema','management-goal-report-v1','site_id',p_site,'date',p_date,'status','saved','goals',rows);
END $$;
REVOKE ALL ON FUNCTION public.wl_report_management_goals(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_freeze_report_management_goals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NOT (coalesce(OLD.payload#>>'{meta,partial_day}','false')='true' AND coalesce(NEW.payload#>>'{meta,partial_day}','false')='false' AND NEW.revision>OLD.revision) THEN
   IF OLD.payload ? 'management_goals' THEN NEW.payload:=jsonb_set(NEW.payload,'{management_goals}',OLD.payload->'management_goals',true);
   ELSE NEW.payload:=NEW.payload-'management_goals'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 NEW.payload:=NEW.payload-'management_goals';
 IF NEW.payload#>>'{meta,date}'=NEW.report_date::text
 AND coalesce(NEW.payload#>>'{meta,site_id}',NEW.site_id::text)=NEW.site_id::text
 AND NEW.payload#>>'{business_measurements,schema}'='business-measurements-v1'
 AND NEW.payload#>>'{business_measurements,site_id}'=NEW.site_id::text
 AND NEW.payload#>>'{business_measurements,date}'=NEW.report_date::text
 AND EXISTS(SELECT 1 FROM sites WHERE id=NEW.site_id AND tenant_id=NEW.tenant_id) THEN
  NEW.payload:=NEW.payload||jsonb_build_object('management_goals',wl_report_management_goals(NEW.tenant_id,NEW.site_id,NEW.report_date));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl_freeze_report_management_goals() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl_goal_report_freeze BEFORE INSERT OR UPDATE OF payload ON public.report_snapshots
FOR EACH ROW EXECUTE FUNCTION public.wl_freeze_report_management_goals();
