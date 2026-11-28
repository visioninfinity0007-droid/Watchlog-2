-- 0254: customer read projection only; no stored report revision or PDF metadata is rewritten.
CREATE FUNCTION public.wl_report_staff_projection(p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE st jsonb; projected jsonb:='{}'::jsonb; k text; v jsonb; n numeric;
BEGIN
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR NOT (p_payload ? 'staff') THEN RETURN p_payload;END IF;
 st:=p_payload->'staff';
 IF jsonb_typeof(st) IS DISTINCT FROM 'object' THEN RETURN p_payload-'staff';END IF;
 FOREACH k IN ARRAY ARRAY['on_list','present','visitors','to_confirm','stayed_late_count'] LOOP
  v:=st->k;
  IF jsonb_typeof(v)='number' THEN
   n:=(v#>>'{}')::numeric;
   IF n>=0 AND n=trunc(n) THEN projected:=projected||jsonb_build_object(k,v);CONTINUE;END IF;
  END IF;
  IF st ? k THEN projected:=projected||jsonb_build_object(k,NULL);END IF;
 END LOOP;
 IF jsonb_typeof(st->'stayed_late')='array' THEN projected:=projected||jsonb_build_object('stayed_late_count',jsonb_array_length(st->'stayed_late'));END IF;
 IF jsonb_typeof(st->'date')='string' AND st->>'date' ~ '^\d{4}-\d{2}-\d{2}$' THEN projected:=projected||jsonb_build_object('date',st->'date');END IF;
 IF st ? 'late' THEN projected:=projected||jsonb_build_object('late',NULL);END IF;
 IF st ? 'left_early' THEN projected:=projected||jsonb_build_object('left_early',NULL);END IF;
 RETURN jsonb_set(p_payload,'{staff}',projected,false);
END $$;
REVOKE ALL ON FUNCTION public.wl_report_staff_projection(jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Only authorized RPCs expose the projection, never the raw archived table.
REVOKE SELECT ON public.report_snapshots FROM PUBLIC,anon,authenticated;

create or replace function public.wl_my_report_snapshot(p_site_id uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid := wl_assert_my_site(p_site_id); v_owner uuid; v_date date; v_tz text;
begin
  if v_tenant is null then raise exception 'not authenticated' using errcode='42501'; end if;
  select tenant_id, timezone into v_owner, v_tz from sites where id = p_site_id;
  if v_owner is null or v_owner <> v_tenant then raise exception 'not authorized for this site' using errcode='42501'; end if;
  v_date := coalesce(p_date, (now() at time zone v_tz)::date);
  return (select jsonb_build_object('report_id', id, 'site_id',site_id,'report_date', report_date, 'revision',revision, 'payload', public.wl_report_staff_projection(payload),
            'staff_privacy_projection',payload IS DISTINCT FROM public.wl_report_staff_projection(payload),
            'versions', versions, 'generated_at', generated_at, 'delivery_status', delivery_status,
            'pdf_available', pdf_sha256 is not null AND payload IS NOT DISTINCT FROM public.wl_report_staff_projection(payload))
            from report_snapshots where site_id = p_site_id and tenant_id=v_tenant and report_date = v_date);
end $$;
revoke all on function public.wl_my_report_snapshot(uuid,date) from public, anon;
grant execute on function public.wl_my_report_snapshot(uuid,date) to authenticated, service_role;

create or replace function public.wl_my_latest_report_snapshot(p_site_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_tenant uuid := public.wl_assert_my_site(p_site_id);
begin
  return (
    select jsonb_build_object(
      'report_id',r.id,
      'report_date',r.report_date,
      'revision',r.revision,
      'site_id',r.site_id,
      'payload',public.wl_report_staff_projection(r.payload),
      'staff_privacy_projection',r.payload IS DISTINCT FROM public.wl_report_staff_projection(r.payload),
      'versions',r.versions,
      'generated_at',r.generated_at,
      'delivery_status',r.delivery_status,
      'coverage_ratio',r.coverage_ratio,
      'pdf_available',r.pdf_sha256 is not null AND r.payload IS NOT DISTINCT FROM public.wl_report_staff_projection(r.payload)
    )
    from public.report_snapshots r
    where r.site_id=p_site_id
      and r.tenant_id=v_tenant
    order by r.report_date desc, r.revision desc, r.generated_at desc
    limit 1
  );
end
$function$;

revoke all on function public.wl_my_latest_report_snapshot(uuid) from public, anon;
grant execute on function public.wl_my_latest_report_snapshot(uuid) to authenticated, service_role;
