-- A single completed-day selector for customer reads and scheduled report work.
-- An unconfigured site retains calendar-date history; it does not gain a working schedule.
CREATE FUNCTION public.wl_completed_dates_at(p_tenant uuid,p_site uuid,p_reference timestamptz,p_limit int)
RETURNS date[] LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE tz text; local_date date; candidate date; d jsonb; finish timestamptz;
 dates date[]:='{}'; i int; approved boolean;
BEGIN
 IF p_reference IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 60 THEN
  RAISE EXCEPTION 'Invalid completed-day selection' USING errcode='22023';END IF;
 SELECT coalesce(nullif(timezone,''),'UTC') INTO tz FROM sites WHERE id=p_site AND tenant_id=p_tenant;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown site' USING errcode='42501';END IF;
 local_date:=(p_reference AT TIME ZONE tz)::date;
 SELECT EXISTS(SELECT FROM site_calendar_versions WHERE tenant_id=p_tenant AND site_id=p_site AND effective_from<=local_date) INTO approved;
 FOR i IN 0..730 LOOP
  candidate:=local_date-i;
  d:=wl_calendar_day_checked(p_tenant,p_site,candidate);
  IF d->>'state'='scheduled' THEN
   SELECT max((x->>'to')::timestamptz) INTO finish FROM jsonb_array_elements(d->'windows') x;
   IF finish<=p_reference THEN dates:=array_append(dates,candidate);END IF;
  ELSIF d->>'state'='unknown' AND NOT approved AND candidate<local_date THEN
   -- No confirmed operating schedule: calendar-date history only.
   dates:=array_append(dates,candidate);
  END IF;
  IF cardinality(dates)>=p_limit THEN EXIT;END IF;
 END LOOP;
 RETURN dates;
END $$;
REVOKE ALL ON FUNCTION public.wl_completed_dates_at(uuid,uuid,timestamptz,int) FROM public,anon,authenticated,service_role;

-- Existing clients retain their scalar RPC contract; no silent holiday substitution.
CREATE OR REPLACE FUNCTION public.wl_my_last_completed_business_date(p_site_id uuid,p_reference timestamptz DEFAULT now())
RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_assert_my_site(p_site_id); days date[];
BEGIN
 days:=wl_completed_dates_at(t,p_site_id,p_reference,1);
 RETURN days[1];
END $$;
REVOKE ALL ON FUNCTION public.wl_my_last_completed_business_date(uuid,timestamptz) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_my_last_completed_business_date(uuid,timestamptz) TO authenticated,service_role;

-- Trusted scheduler: newest completed date plus missing/partial reports in a bounded
-- catch-up window, never before enrollment. Legacy report generation includes a
-- calendar-day section; do not schedule it before that local date has ended.
CREATE FUNCTION public.wl_report_days_to_build_v2(p_site_id uuid,p_days int DEFAULT 4,p_reference timestamptz DEFAULT now())
RETURNS SETOF date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.sites; dates date[]; eligible date[]; local_date date;
BEGIN
 IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 7 OR p_reference IS NULL THEN RAISE EXCEPTION 'Invalid catch-up period' USING errcode='22023';END IF;
 SELECT * INTO s FROM sites WHERE id=p_site_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown site' USING errcode='22023';END IF;
 local_date:=(p_reference AT TIME ZONE coalesce(nullif(s.timezone,''),'UTC'))::date;
 dates:=wl_completed_dates_at(s.tenant_id,s.id,p_reference,p_days+1);
 SELECT coalesce(array_agg(d ORDER BY d DESC),'{}'::date[]) INTO eligible
 FROM (SELECT d FROM unnest(dates) d WHERE d<local_date AND d>=(s.created_at AT TIME ZONE coalesce(nullif(s.timezone,''),'UTC'))::date ORDER BY d DESC LIMIT p_days) q;
 RETURN QUERY SELECT d FROM unnest(eligible) d
 WHERE d=eligible[1] OR NOT EXISTS(SELECT 1 FROM report_snapshots r WHERE r.tenant_id=s.tenant_id AND r.site_id=s.id AND r.report_date=d AND coalesce(r.payload#>>'{meta,partial_day}','false')<>'true')
 ORDER BY d;
END $$;
REVOKE ALL ON FUNCTION public.wl_report_days_to_build_v2(uuid,int,timestamptz) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wl_report_days_to_build_v2(uuid,int,timestamptz) TO service_role;
