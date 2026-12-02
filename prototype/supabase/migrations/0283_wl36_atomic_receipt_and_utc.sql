-- WL36 release hardening. Only the atomic intelligence finalizer may close a claim.
-- A frame-only finalizer is internal: no operator/tenant/service role may bypass it.
REVOKE ALL ON FUNCTION public.wl36_finish_interval(uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,watchlog_reviewer;
-- Canonical timestamptz serialization for reproducible receipt fingerprints and dependency checks.
-- Site-local business calendars still use their explicit site time zone.
ALTER FUNCTION public.wl36_prepare_hour(uuid,timestamptz) SET timezone TO 'UTC';
ALTER FUNCTION public.wl36_prepare_day(uuid,date) SET timezone TO 'UTC';
ALTER FUNCTION public.wl36_read_hour(uuid,timestamptz) SET timezone TO 'UTC';
