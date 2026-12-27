-- Preserve the installed function-local camera selection and existing privileges.
-- Prioritize only expired attempts in scheduled periods, including across midnight.
-- The existing 48-hour cutoff, claim guard and three-attempt cap still apply.
DO $migration$
DECLARE
 target regprocedure:='public.wl_review_recoverable_intervals(uuid,integer)'::regprocedure;
 original text; revised text;
BEGIN
 SELECT prosrc INTO original FROM pg_proc WHERE oid=target;
 IF md5(original) IS DISTINCT FROM 'a6642b16ed8532e6180731fae08e672d' THEN
   RAISE EXCEPTION 'Unexpected recovery function baseline';
 END IF;
 revised:=replace(original,
   $old$r.business_date=(now() AT TIME ZONE 'Asia/Karachi')::date$old$,
   $new$r.business_date IS NOT NULL AND r.attempts BETWEEN 1 AND 2$new$);
 revised:=replace(revised,
   $old$'attempts',attempts) ORDER BY recovery_rank$old$,
   $new$'attempts',attempts) || CASE WHEN recovery_rank=0
       THEN jsonb_build_object('expired_selected',true) ELSE '{}'::jsonb END ORDER BY recovery_rank$new$);
 IF position('expired_selected' in revised)=0 OR position('r.business_date IS NOT NULL' in revised)=0 THEN
   RAISE EXCEPTION 'Recovery changes not applied';
 END IF;
 EXECUTE replace(pg_get_functiondef(target),original,revised);
 IF (SELECT prosrc FROM pg_proc WHERE oid=target) IS DISTINCT FROM revised THEN
   RAISE EXCEPTION 'Recovery definition mismatch';
 END IF;
END $migration$;
