-- Preserve qualified evidence-linked observations and attention items across late-evidence revisions.
-- Revisions may add newly reviewed evidence and update the narrative, not silently erase prior evidence.
-- A trigger failure rolls back the atomic finalizer, including its job/receipt update.
CREATE FUNCTION public.wl36_preserve_revision_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j wl36_interval_jobs; prior wl36_interval_intelligence;
BEGIN
 SELECT * INTO STRICT j FROM public.wl36_interval_jobs WHERE id=NEW.job_id;
 IF j.supersedes_job_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO prior FROM public.wl36_interval_intelligence WHERE job_id=j.supersedes_job_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WL36 prior intelligence missing' USING errcode='23514'; END IF;
 IF NOT (NEW.observations @> prior.observations) OR NOT (NEW.attention @> prior.attention) THEN
  RAISE EXCEPTION 'WL36 revision must retain prior qualified observations and attention' USING errcode='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wl36_preserve_revision_evidence() FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
CREATE TRIGGER wl36_preserve_revision_evidence BEFORE INSERT ON public.wl36_interval_intelligence
 FOR EACH ROW EXECUTE FUNCTION public.wl36_preserve_revision_evidence();
