CREATE OR REPLACE FUNCTION public.wl_my_last_completed_business_date(p_site_id uuid, p_reference timestamp with time zone DEFAULT now())
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid:=public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_local timestamp;
  v_candidate date;
  v_end_local timestamp;
  v_days integer[];
  v_open time;
  v_close time;
  v_overnight boolean;
  i integer;
begin
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;
  v_local:=p_reference at time zone coalesce(v_site.timezone,'UTC');
  v_days:=coalesce(v_ctx.working_days,array[1,2,3,4,5,6,7]);
  v_open:=coalesce(v_ctx.open_time,'00:00'::time);
  v_close:=coalesce(v_ctx.close_time,'23:59:59'::time);
  v_overnight:=coalesce(v_ctx.overnight,false) or v_close<=v_open;
  for i in 0..31 loop
    v_candidate:=v_local::date-i;
    if extract(isodow from v_candidate)::integer=any(v_days) then
      if v_overnight then v_end_local:=(v_candidate+1)::timestamp+v_close;
      else v_end_local:=v_candidate::timestamp+v_close; end if;
      if v_end_local<=v_local then return v_candidate; end if;
    end if;
  end loop;
  return null;
end $function$;

revoke execute on function public.wl_my_last_completed_business_date(uuid,timestamptz) from public,anon;
grant execute on function public.wl_my_last_completed_business_date(uuid,timestamptz) to authenticated,service_role;

CREATE OR REPLACE FUNCTION public.wl_site_report_config(p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tenant uuid:=public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
begin
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;
  return jsonb_build_object(
    'site_id',p_site_id,
    'site_type',coalesce(v_ctx.site_type,v_site.site_type,'other'),
    'timezone',v_site.timezone,
    'report_layout_profile',v_ctx.reporting_prefs->>'report_layout_profile',
    'open_time',v_ctx.open_time,
    'close_time',v_ctx.close_time,
    'overnight',coalesce(v_ctx.overnight,false),
    'working_days',coalesce(to_jsonb(v_ctx.working_days),'[]'::jsonb),
    'last_completed_business_date',public.wl_my_last_completed_business_date(p_site_id,now()),
    'office_intelligence_context',coalesce(v_ctx.reporting_prefs->'office_intelligence_context','{}'::jsonb),
    'restaurant_intelligence_context',coalesce(v_ctx.reporting_prefs->'restaurant_intelligence_context','{}'::jsonb)
  );
end $function$;

revoke execute on function public.wl_site_report_config(uuid) from public,anon;
grant execute on function public.wl_site_report_config(uuid) to authenticated,service_role;
