-- Direct tenant access only. Keep service grants and the underlying workflows intact.
do $$
declare f record;
begin
 for f in select oid::regprocedure as signature,has_function_privilege('service_role',oid,'execute') as service_access
 from pg_proc where pronamespace='public'::regnamespace and proname in (
 'wl_my_recent_people','wl_my_warehouse_health','wl_my_people_settings','wl_set_people_module','wl_add_person',
 'wl_update_person','wl_add_person_photo','wl_remove_person','wl_my_people','wl_my_attendance','wl_my_people_productivity',
 'wl_set_people_strictness','wl_create_people_invite','wl_my_person_photos','wl_my_people_invites','wl_revoke_people_invite',
 'wl_people_invite_info','wl_people_invite_submit','wl_my_people_period','wl_my_visit_day','wl_register_visit','wl_depart_visit',
 'wl_close_visit_day','wl_my_people_checks','wl_my_people_accuracy','wl_my_people_recognition','wl_my_people_intelligence',
 'wl_my_staff_attendance_day','wl_approve_staff_attendance_source','wl_record_staff_attendance_day','wl_my_warehouse_record_day')
 loop
  execute format('revoke execute on function %s from public,anon,authenticated',f.signature);
  if f.service_access then execute format('grant execute on function %s to service_role',f.signature);end if;
  if has_function_privilege('authenticated',f.signature,'execute') or has_function_privilege('anon',f.signature,'execute')
    then raise exception 'indirect module grant remains';end if;
 end loop;
end $$;
-- Prevent new tenant rules from bypassing module setup. Preserve existing security rules and allow disabling.
create function public.wl_limit_unreleased_rules() returns trigger language plpgsql set search_path=pg_catalog,public,pg_temp as $$
begin
 if current_setting('role',true) in ('authenticated','anon') and
   (new.analytic_key not in ('after_hours','boundary_monitoring','site_health') or new.analytic_key is null) and
   (tg_op='INSERT' or new.enabled or old.analytic_key is distinct from new.analytic_key) then
  raise exception 'Module not available for setup' using errcode='42501';
 end if;
 return new;
end $$;
revoke all on function public.wl_limit_unreleased_rules() from public,anon,authenticated;
create trigger wl_limit_unreleased_rules before insert or update on public.monitoring_rules for each row execute function public.wl_limit_unreleased_rules();
