do $$
declare u uuid:=gen_random_uuid(); t uuid; s uuid; other_t uuid; other_s uuid; r jsonb; p jsonb;
begin
 insert into auth.users(id,email,email_confirmed_at,created_at,updated_at,aud,role) values(u,'rollback-discovery-'||u||'@example.invalid',now(),now(),now(),'authenticated','authenticated');
 insert into tenants(name) values('ROLLBACK ONLY') returning id into t;
 insert into memberships(user_id,tenant_id,role) values(u,t,'owner');
 insert into sites(tenant_id,name,timezone) values(t,'ROLLBACK ONLY','Asia/Karachi') returning id into s;
 insert into tenants(name) values('ROLLBACK SCOPE') returning id into other_t;
 insert into sites(tenant_id,name,timezone) values(other_t,'ROLLBACK SCOPE','Asia/Karachi') returning id into other_s;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform set_config('request.jwt.claim.role','authenticated',true);
 p:='{"industry":"restaurant","open_time":"16:00","close_time":"04:00","working_days":[1,2,3,4,5,6,7],"schedule_confirmed":true,"answers":{"priorities":"Understand service patterns"},"skipped":[]}'::jsonb;
 r:=wl_my_business_discovery(s);
 if r->>'revision'<>'0' or not (r->>'can_edit')::boolean then raise exception 'initial state';end if;
 r:=wl_save_business_discovery(s,0,p,false);
 if r->>'revision'<>'1' or r->'draft'<>p or r->'approved'<>'{}'::jsonb or (r->'context'->>'captured')::boolean then raise exception 'draft isolation';end if;
 begin perform wl_save_business_discovery(s,0,p,true);raise exception 'stale accepted';exception when serialization_failure then null;end;
 begin perform wl_my_business_discovery(other_s);raise exception 'cross tenant read';exception when insufficient_privilege then null;end;
 begin perform wl_save_business_discovery(other_s,0,p,true);raise exception 'cross tenant write';exception when insufficient_privilege then null;end;
 begin perform wl_save_business_discovery(s,1,p||'{"extra":true}',true);raise exception 'invalid field accepted';exception when invalid_parameter_value then null;end;
 r:=wl_save_business_discovery(s,1,p,true);
 if r->>'revision'<>'2' or r->'draft'<>'{}'::jsonb or r->'approved'->>'source'<>'customer_confirmed' or not (r->'context'->>'overnight')::boolean then raise exception 'approval';end if;
 if (select count(*) from site_discovery_versions where site_id=s)<>1 then raise exception 'version history';end if;
 update memberships set role='viewer' where tenant_id=t and user_id=u;
 r:=wl_my_business_discovery(s);
 if (r->>'can_edit')::boolean then raise exception 'viewer edit';end if;
 begin perform wl_save_business_discovery(s,2,p,false);raise exception 'viewer write';exception when insufficient_privilege then null;end;
 raise notice 'PASS discovery draft, approval, overnight, versioning, invalid inputs, scope, role and stale revision';
end $$;