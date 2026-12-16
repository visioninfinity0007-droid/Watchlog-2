-- Approved aggregate attendance source. No identities, photos or camera-derived attendance.
-- Source approval is an explicit customer attestation; no external integration is activated here.
CREATE TABLE public.staff_attendance_source_history (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 revision integer NOT NULL CHECK(revision>0),
 source_kind text NOT NULL CHECK(source_kind IN ('attendance_system','approved_manual_register')),
 enabled boolean NOT NULL,
 valid_from date NOT NULL CHECK(isfinite(valid_from)),
 approval_ref uuid NOT NULL,
 approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 approved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,revision)
);
CREATE TABLE public.staff_attendance_day_history (
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 business_date date NOT NULL CHECK(isfinite(business_date)),
 revision integer NOT NULL CHECK(revision>0),
 source_revision integer NOT NULL,
 record_ref uuid NOT NULL,
 scheduled integer NOT NULL CHECK(scheduled BETWEEN 0 AND 100000),
 confirmed_present integer NOT NULL CHECK(confirmed_present>=0),
 confirmed_absent integer NOT NULL CHECK(confirmed_absent>=0),
 unresolved integer NOT NULL CHECK(unresolved>=0),
 recorded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(site_id,business_date,revision),
 UNIQUE(site_id,record_ref),
 FOREIGN KEY(site_id,source_revision) REFERENCES public.staff_attendance_source_history(site_id,revision) ON DELETE RESTRICT,
 CHECK(scheduled::bigint=confirmed_present::bigint+confirmed_absent::bigint+unresolved::bigint)
);
ALTER TABLE public.staff_attendance_source_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_attendance_day_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_attendance_source_history,public.staff_attendance_day_history FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_attendance_day_projection(p_tenant uuid,p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE r staff_attendance_day_history; s staff_attendance_source_history;
BEGIN
 SELECT * INTO r FROM staff_attendance_day_history WHERE tenant_id=p_tenant AND site_id=p_site AND business_date=p_date ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('schema','staff-attendance-report-v1','site_id',p_site,'date',p_date,'status','not_confirmed');END IF;
 SELECT * INTO s FROM staff_attendance_source_history WHERE tenant_id=p_tenant AND site_id=p_site AND revision=r.source_revision;
 IF NOT FOUND OR NOT s.enabled OR s.valid_from>p_date THEN RETURN jsonb_build_object('schema','staff-attendance-report-v1','site_id',p_site,'date',p_date,'status','not_confirmed');END IF;
 RETURN jsonb_build_object('schema','staff-attendance-report-v1','site_id',p_site,'date',p_date,
 'status',CASE WHEN r.unresolved=0 THEN 'reconciled' ELSE 'incomplete' END,'source_kind',s.source_kind,
 'source_revision',r.source_revision,'revision',r.revision,'scheduled',r.scheduled,'confirmed_present',r.confirmed_present,
 'confirmed_absent',r.confirmed_absent,'unresolved',r.unresolved);
END $$;
REVOKE ALL ON FUNCTION public.wl_attendance_day_projection(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_my_staff_attendance_day(p_site uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_visit_register_scope(p_site); s staff_attendance_source_history; d jsonb;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) THEN RAISE EXCEPTION 'Choose a valid date' USING errcode='22023';END IF;
 d:=wl_goal_day_internal(t,p_site,p_date);
 IF p_date>(now() AT TIME ZONE coalesce(nullif(d->>'timezone',''),'UTC'))::date+1 THEN RAISE EXCEPTION 'Future date' USING errcode='22023';END IF;
 SELECT * INTO s FROM staff_attendance_source_history WHERE tenant_id=t AND site_id=p_site ORDER BY revision DESC LIMIT 1;
 RETURN jsonb_build_object('site_id',p_site,'date',p_date,'source_revision',coalesce(s.revision,0),
 'source_kind',s.source_kind,'source_enabled',coalesce(s.enabled,false),'valid_from',s.valid_from,
 'can_approve',EXISTS(SELECT 1 FROM memberships WHERE tenant_id=t AND user_id=auth.uid() AND role='owner'),
 'can_record',coalesce(s.enabled AND s.valid_from<=p_date AND d->>'state'='scheduled' AND d->>'complete'='true',false),
 'attendance',wl_attendance_day_projection(t,p_site,p_date));
END $$;
REVOKE ALL ON FUNCTION public.wl_my_staff_attendance_day(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_my_staff_attendance_day(uuid,date) TO authenticated;

CREATE FUNCTION public.wl_approve_staff_attendance_source(p_site uuid,p_expected integer,p_kind text,p_enabled boolean,p_from date,p_ref uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_visit_register_scope(p_site); current_revision integer; tz text; today date;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE tenant_id=t AND user_id=auth.uid() AND role='owner') THEN RAISE EXCEPTION 'Owner approval required' USING errcode='42501';END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 today:=(now() AT TIME ZONE tz)::date;
 IF p_expected IS NULL OR p_expected<0 OR p_kind IS NULL OR p_kind NOT IN ('attendance_system','approved_manual_register')
 OR p_enabled IS NULL OR p_from IS NULL OR NOT isfinite(p_from) OR p_from>today OR p_from<today-365 OR p_ref IS NULL THEN
  RAISE EXCEPTION 'Explicit approved source, date and reference required' USING errcode='22023';END IF;
 SELECT coalesce(max(revision),0) INTO current_revision FROM staff_attendance_source_history WHERE site_id=p_site AND tenant_id=t;
 IF current_revision<>p_expected THEN RAISE EXCEPTION 'Source changed; refresh first' USING errcode='40001';END IF;
 INSERT INTO staff_attendance_source_history(site_id,tenant_id,revision,source_kind,enabled,valid_from,approval_ref,approved_by)
 VALUES(p_site,t,current_revision+1,p_kind,p_enabled,p_from,p_ref,auth.uid());
 RETURN wl_my_staff_attendance_day(p_site,today);
END $$;
REVOKE ALL ON FUNCTION public.wl_approve_staff_attendance_source(uuid,integer,text,boolean,date,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_approve_staff_attendance_source(uuid,integer,text,boolean,date,uuid) TO authenticated;

CREATE FUNCTION public.wl_record_staff_attendance_day(p_site uuid,p_date date,p_source_revision integer,p_expected integer,p_ref uuid,p_scheduled integer,p_present integer,p_absent integer,p_unresolved integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_visit_register_scope(p_site); s staff_attendance_source_history; r staff_attendance_day_history; current_revision integer; d jsonb;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) OR p_source_revision IS NULL OR p_expected IS NULL OR p_expected<0 OR p_ref IS NULL
 OR p_scheduled IS NULL OR p_scheduled NOT BETWEEN 0 AND 100000 OR p_present IS NULL OR p_present<0 OR p_absent IS NULL OR p_absent<0 OR p_unresolved IS NULL OR p_unresolved<0
 OR p_scheduled::bigint<>p_present::bigint+p_absent::bigint+p_unresolved::bigint THEN RAISE EXCEPTION 'Reconcile all scheduled staff records' USING errcode='22023';END IF;
 PERFORM 1 FROM sites WHERE id=p_site AND tenant_id=t FOR UPDATE;
 SELECT * INTO s FROM staff_attendance_source_history WHERE site_id=p_site AND tenant_id=t ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR NOT s.enabled OR s.valid_from>p_date THEN RAISE EXCEPTION 'Approved attendance source unavailable' USING errcode='55000';END IF;
 IF s.revision<>p_source_revision THEN RAISE EXCEPTION 'Source changed; refresh first' USING errcode='40001';END IF;
 d:=wl_goal_day_internal(t,p_site,p_date);
 IF d->>'state' IS DISTINCT FROM 'scheduled' OR d->>'complete' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Completed scheduled business date required' USING errcode='55000';END IF;
 SELECT * INTO r FROM staff_attendance_day_history WHERE site_id=p_site AND tenant_id=t AND record_ref=p_ref;
 IF FOUND THEN
  IF r.business_date<>p_date OR r.source_revision<>p_source_revision OR r.scheduled<>p_scheduled OR r.confirmed_present<>p_present OR r.confirmed_absent<>p_absent OR r.unresolved<>p_unresolved OR r.revision<>p_expected+1 THEN RAISE EXCEPTION 'Record reference reused' USING errcode='23505';END IF;
  IF r.revision<>(SELECT max(revision) FROM staff_attendance_day_history WHERE site_id=p_site AND business_date=p_date) THEN RAISE EXCEPTION 'Record superseded; refresh' USING errcode='40001';END IF;
  RETURN wl_attendance_day_projection(t,p_site,p_date);
 END IF;
 SELECT coalesce(max(revision),0) INTO current_revision FROM staff_attendance_day_history WHERE tenant_id=t AND site_id=p_site AND business_date=p_date;
 IF current_revision<>p_expected THEN RAISE EXCEPTION 'Attendance changed; refresh first' USING errcode='40001';END IF;
 INSERT INTO staff_attendance_day_history(site_id,tenant_id,business_date,revision,source_revision,record_ref,scheduled,confirmed_present,confirmed_absent,unresolved,recorded_by)
 VALUES(p_site,t,p_date,current_revision+1,p_source_revision,p_ref,p_scheduled,p_present,p_absent,p_unresolved,auth.uid());
 RETURN wl_attendance_day_projection(t,p_site,p_date);
END $$;
REVOKE ALL ON FUNCTION public.wl_record_staff_attendance_day(uuid,date,integer,integer,uuid,integer,integer,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_record_staff_attendance_day(uuid,date,integer,integer,uuid,integer,integer,integer,integer) TO authenticated;

CREATE FUNCTION public.wl_freeze_report_staff_attendance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NOT (coalesce(OLD.payload#>>'{meta,partial_day}','false')='true' AND coalesce(NEW.payload#>>'{meta,partial_day}','false')='false' AND NEW.revision>OLD.revision) THEN
   IF OLD.payload ? 'staff_attendance' THEN NEW.payload:=jsonb_set(NEW.payload,'{staff_attendance}',OLD.payload->'staff_attendance',true);
   ELSE NEW.payload:=NEW.payload-'staff_attendance';END IF;
   RETURN NEW;
  END IF;
 END IF;
 NEW.payload:=NEW.payload-'staff_attendance';
 IF NEW.payload#>>'{meta,date}'=NEW.report_date::text AND coalesce(NEW.payload#>>'{meta,site_id}',NEW.site_id::text)=NEW.site_id::text
 AND NEW.payload#>>'{business_measurements,schema}'='business-measurements-v1'
 AND NEW.payload#>>'{business_measurements,site_id}'=NEW.site_id::text AND NEW.payload#>>'{business_measurements,date}'=NEW.report_date::text
 AND EXISTS(SELECT 1 FROM sites WHERE id=NEW.site_id AND tenant_id=NEW.tenant_id) THEN
  NEW.payload:=NEW.payload||jsonb_build_object('staff_attendance',wl_attendance_day_projection(NEW.tenant_id,NEW.site_id,NEW.report_date));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl_freeze_report_staff_attendance() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl_staff_attendance_report_freeze BEFORE INSERT OR UPDATE OF payload ON public.report_snapshots
FOR EACH ROW EXECUTE FUNCTION public.wl_freeze_report_staff_attendance();
