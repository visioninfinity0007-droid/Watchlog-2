-- Bounded atomic repeat of explicit shift windows. Existing single-shift rules remain authoritative.
create function public.wl_monitoring_shift_repeat(p_site uuid,p_label text,p_windows jsonb,p_required integer,p_escalation text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare w jsonb; out_rows jsonb := '[]'::jsonb; r jsonb;
begin
 if coalesce(public.wl_ticket_role(p_site,auth.uid()),'') not in ('platform','supervisor') then
  raise exception 'Monitoring supervisor required' using errcode='42501';end if;
 if jsonb_typeof(p_windows) is distinct from 'array' then
  raise exception 'Explicit shift windows required' using errcode='22023';end if;
 if jsonb_array_length(p_windows) not between 2 and 14 then
  raise exception 'Choose 2 to 14 shift windows' using errcode='22023';end if;
 -- Same site lock as the single shift writer; no partial writes on any exception.
 perform 1 from public.sites where id=p_site for update;
 for w in select value from jsonb_array_elements(p_windows) loop
  if jsonb_typeof(w) is distinct from 'object' or jsonb_typeof(w->'from') is distinct from 'string'
   or jsonb_typeof(w->'to') is distinct from 'string'
   or (w->>'from') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{3})?Z$'
   or (w->>'to') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{3})?Z$' then
   raise exception 'Explicit UTC shift windows required' using errcode='22023';end if;
  r:=public.wl_monitoring_shift_create(p_site,p_label,(w->>'from')::timestamptz,(w->>'to')::timestamptz,p_required,p_escalation,p_reason);
  out_rows:=out_rows||jsonb_build_array(r);
 end loop;
 return jsonb_build_object('site_id',p_site,'shifts',out_rows);
end $$;
revoke all on function public.wl_monitoring_shift_repeat(uuid,text,jsonb,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.wl_monitoring_shift_repeat(uuid,text,jsonb,integer,text,text) to authenticated;
