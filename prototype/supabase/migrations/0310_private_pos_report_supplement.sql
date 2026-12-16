-- POS values are more sensitive than camera observations. Keep them out of the
-- shared report payload, ordinary PDF/WhatsApp and general viewer RPC.
CREATE TABLE public.pos_report_supplements (
 report_id uuid PRIMARY KEY REFERENCES public.report_snapshots(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 business_date date NOT NULL,
 report_revision integer NOT NULL,
 receipt_revision integer,
 FOREIGN KEY(site_id,business_date,receipt_revision) REFERENCES public.pos_window_receipts(site_id,business_date,revision) ON DELETE CASCADE
);
ALTER TABLE public.pos_report_supplements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_report_supplements FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;

CREATE FUNCTION public.wl_freeze_pos_report_supplement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r public.pos_window_receipts; d jsonb;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NOT (coalesce(OLD.payload#>>'{meta,partial_day}','false')='true' AND coalesce(NEW.payload#>>'{meta,partial_day}','false')='false' AND NEW.revision>OLD.revision) THEN RETURN NEW; END IF;
 END IF;
 IF NEW.payload#>>'{meta,date}' IS DISTINCT FROM NEW.report_date::text
 OR coalesce(NEW.payload#>>'{meta,site_id}',NEW.site_id::text)<>NEW.site_id::text
 OR NEW.payload#>>'{business_measurements,schema}' IS DISTINCT FROM 'business-measurements-v1'
 OR NEW.payload#>>'{business_measurements,site_id}' IS DISTINCT FROM NEW.site_id::text
 OR NEW.payload#>>'{business_measurements,date}' IS DISTINCT FROM NEW.report_date::text
 OR NOT EXISTS(SELECT 1 FROM public.sites WHERE id=NEW.site_id AND tenant_id=NEW.tenant_id) THEN RETURN NEW;END IF;
 -- Do not manufacture historical sales or add a financial supplement to a site
 -- which has never approved a source.
 IF NOT EXISTS(SELECT 1 FROM public.pos_source_approval_history WHERE site_id=NEW.site_id AND tenant_id=NEW.tenant_id AND enabled) THEN RETURN NEW;END IF;
 d:=public.wl_goal_day_internal(NEW.tenant_id,NEW.site_id,NEW.report_date);
 IF d->>'state'='scheduled' AND d->>'complete'='true' THEN
  SELECT * INTO r FROM public.pos_window_receipts WHERE site_id=NEW.site_id AND tenant_id=NEW.tenant_id AND business_date=NEW.report_date
  ORDER BY revision DESC LIMIT 1;
  IF r.window_start IS DISTINCT FROM (d->>'from')::timestamptz OR r.window_end IS DISTINCT FROM (d->>'to')::timestamptz THEN r:=NULL; END IF;
 END IF;
 INSERT INTO public.pos_report_supplements(report_id,tenant_id,site_id,business_date,report_revision,receipt_revision)
 VALUES(NEW.id,NEW.tenant_id,NEW.site_id,NEW.report_date,NEW.revision,r.revision)
 ON CONFLICT(report_id) DO UPDATE SET report_revision=excluded.report_revision,receipt_revision=excluded.receipt_revision
 WHERE pos_report_supplements.site_id=excluded.site_id AND pos_report_supplements.tenant_id=excluded.tenant_id AND pos_report_supplements.business_date=excluded.business_date;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl_freeze_pos_report_supplement() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl_pos_report_supplement_freeze AFTER INSERT OR UPDATE OF payload ON public.report_snapshots
FOR EACH ROW EXECUTE FUNCTION public.wl_freeze_pos_report_supplement();

CREATE FUNCTION public.wl_my_pos_report_supplement(p_site uuid,p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t uuid:=wl_visit_register_scope(p_site); s public.pos_report_supplements; r public.pos_window_receipts;
BEGIN
 IF p_date IS NULL OR NOT isfinite(p_date) THEN RAISE EXCEPTION 'Valid date required' USING errcode='22023'; END IF;
 SELECT sp.* INTO s FROM public.pos_report_supplements sp JOIN public.report_snapshots rs ON rs.id=sp.report_id
 WHERE sp.tenant_id=t AND sp.site_id=p_site AND sp.business_date=p_date AND rs.tenant_id=t AND rs.site_id=p_site AND rs.report_date=p_date;
 IF NOT FOUND THEN RETURN jsonb_build_object('schema','pos-report-supplement-v1','site_id',p_site,'date',p_date,'report_revision',null,'receipt',null);END IF;
 SELECT * INTO r FROM public.pos_window_receipts WHERE tenant_id=t AND site_id=p_site AND business_date=p_date AND revision=s.receipt_revision;
 RETURN jsonb_build_object('schema','pos-report-supplement-v1','site_id',p_site,'date',p_date,'report_revision',s.report_revision,
 'receipt',CASE WHEN r.revision IS NULL THEN NULL ELSE jsonb_build_object('state',r.state,'source_revision',r.source_revision,'revision',r.revision,'currency',r.currency,
 'pages',r.pages,'sale_records',r.sale_records,'refund_records',r.refund_records,'gross_sales_minor',r.gross_sales_minor,'refund_minor',r.refund_minor,'window_start',r.window_start,'window_end',r.window_end) END);
END $$;
REVOKE ALL ON FUNCTION public.wl_my_pos_report_supplement(uuid,date) FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
GRANT EXECUTE ON FUNCTION public.wl_my_pos_report_supplement(uuid,date) TO authenticated;
