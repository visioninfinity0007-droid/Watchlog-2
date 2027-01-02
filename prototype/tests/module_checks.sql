set local role authenticated;
do $$
declare s uuid:=md5('site')::uuid; selection jsonb; result jsonb;
begin
 begin perform wl_module_plan(s,'vehicles');raise exception 'member access';exception when insufficient_privilege then null;end;
 perform set_config('test.manager','yes',true);
 begin perform wl_module_plan(md5('other')::uuid,'vehicles');raise exception 'tenant';exception when insufficient_privilege then null;end;
 begin perform wl_module_plan(s,'production');raise exception 'module';exception when insufficient_privilege then null;end;
 begin perform 1 from module_plans;raise exception 'table';exception when insufficient_privilege then null;end;
 select jsonb_agg(jsonb_build_object('camera',md5(i::text)::uuid,'area','loading')) into selection from generate_series(1,2)i;
 result:=wl_module_plan(s,'dispatch',0,selection);
 assert result->>'state'='coming' and result->'choices'=selection;
 begin perform wl_module_plan(s,'dispatch',0,selection);raise exception 'version';exception when serialization_failure then null;end;
 begin perform wl_module_plan(s,'dispatch',1,selection||selection);raise exception 'duplicate';exception when insufficient_privilege then null;end;
 begin perform wl_module_plan(s,'vehicles',0,selection);raise exception 'wrong area';exception when insufficient_privilege then null;end;
 select jsonb_agg(jsonb_build_object('camera',md5(i::text)::uuid,'area','parking')) into selection from generate_series(1,11)i;
 begin perform wl_module_plan(s,'vehicles',0,selection);raise exception 'excluded';exception when insufficient_privilege then null;end;
 result:=wl_module_plan(s,'vehicles',0,selection-10);
 assert jsonb_array_length(result->'choices')=10;
end $$;
reset role;
select 'module tests passed' where not exists(select 1 from cameras where is_configured or analytics_enabled);
update tenants set subscription_status='active';
update module_plans set saved_at=now()-interval '1 hour';
insert into module_catalog(module,available) values ('dispatch',true);
insert into monitoring_rules select md5('rule')::uuid,tenant_id,site_id,id,true,'vehicle_activity',now()-interval '1 hour' from cameras where id=md5('1')::uuid;
insert into module_licenses(tenant_id,site_id,module,camera_id,starts_at,suspended,approved_revision,rule_id)
 select tenant_id,site_id,'dispatch',camera_id,now()-interval '1 hour',false,1,id from monitoring_rules;
insert into analytic_events select i,r.tenant_id,r.site_id,r.camera_id,c.recorder_id,r.id,r.analytic_key,'car','vehicle_activity',now() from monitoring_rules r join cameras c on c.id=r.camera_id cross join generate_series(1,3)i;
set local role authenticated;
do $$
declare s uuid:=md5('site')::uuid;d date:=(now() at time zone 'Asia/Karachi')::date;
begin
 assert jsonb_array_length(wl_module_activity(s,'dispatch',d)->'periods')=1;
 assert jsonb_array_length(wl_module_activity(s,'dispatch',d-1)->'periods')=0;
 assert jsonb_array_length(wl_module_activity(s,'vehicles',d)->'periods')=0;
 begin perform wl_module_activity(s,'production',d);raise exception 'lock';exception when insufficient_privilege then null;end;
end $$;
reset role;
update module_licenses set suspended=true;
do $$begin assert not (wl_module_activity(md5('site')::uuid,'dispatch',(now() at time zone 'Asia/Karachi')::date)->>'configured')::boolean;end$$;
select 'activity tests passed';
set local role authenticated;
do $$begin
 assert not has_function_privilege('authenticated','wl_my_people(uuid)','execute');
 assert not has_function_privilege('anon','wl_my_people(uuid)','execute');
 assert has_function_privilege('service_role','wl_my_people(uuid)','execute');
 assert not has_function_privilege('service_role','wl_register_visit(uuid)','execute');
 begin insert into monitoring_rules(id,analytic_key,enabled)values(gen_random_uuid(),'visitor_flow',true);raise exception 'rule bypass';exception when insufficient_privilege then null;end;
 insert into monitoring_rules(id,analytic_key,enabled)values(gen_random_uuid(),'after_hours',true);
end$$;
select 'permission tests passed';
rollback;
