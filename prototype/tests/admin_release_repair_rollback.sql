-- Run after candidate migration in a transaction on a disposable or explicitly authorized database; roll back. Never print enrollment codes.

DO $$ DECLARE a uuid; t uuid; s uuid; x jsonb; bad_t uuid; u uuid:=gen_random_uuid(); e text; new_t uuid; new_s uuid;
BEGIN
 IF has_function_privilege('anon','wl_platform_setup_customer(text,text,text,text,text)','EXECUTE') OR has_function_privilege('anon','wl_platform_site_code(uuid,uuid,text)','EXECUTE') OR has_function_privilege('anon','wl_platform_installer_inventory()','EXECUTE') OR has_function_privilege('anon','wl_platform_recurring_rates()','EXECUTE') OR has_function_privilege('anon','wl_platform_set_site_profile(uuid,uuid,text,time,time,boolean,integer[],text)','EXECUTE') THEN RAISE EXCEPTION 'anon grants'; END IF;
 IF has_table_privilege('authenticated','platform_recurring_charges','SELECT') OR has_table_privilege('authenticated','platform_recurring_charges','UPDATE') THEN RAISE EXCEPTION 'direct price access'; END IF;
 SELECT user_id INTO a FROM platform_admins WHERE role IN ('platform_owner','platform_admin') LIMIT 1;
 SELECT si.tenant_id,si.id INTO t,s FROM sites si JOIN tenants te ON te.id=si.tenant_id WHERE te.account_status='active' LIMIT 1;
 SELECT id INTO bad_t FROM tenants WHERE id<>t LIMIT 1;
 PERFORM set_config('request.jwt.claim.sub','',true);
 BEGIN PERFORM wl_platform_installer_inventory(); RAISE EXCEPTION 'nonadmin allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM wl_platform_site_code(t,s,'Test denial'); RAISE EXCEPTION 'nonadmin code allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM wl_platform_recurring_rates(); RAISE EXCEPTION 'nonadmin rates allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 x:=wl_platform_installer_inventory(); RAISE NOTICE 'Installer inventory returned % registrations',x->>'total';
 BEGIN PERFORM wl_platform_site_code(bad_t,s,'Test mismatch'); RAISE EXCEPTION 'wrong tenant accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 x:=wl_platform_site_code(t,s,'Rollback-only test'); IF NOT EXISTS(SELECT 1 FROM enrollment_codes WHERE code=x->>'code' AND tenant_id=t AND site_id=s) THEN RAISE EXCEPTION 'code scope'; END IF;
 BEGIN PERFORM wl_platform_setup_customer('no-such-owner@example.invalid','Rollback test','Test site','Asia/Karachi','Rollback-only test'); RAISE EXCEPTION 'unverified owner accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 e:='test-'||u::text||'@example.invalid';
 INSERT INTO auth.users(id,email,email_confirmed_at,created_at,updated_at,aud,role) VALUES(u,e,now(),now(),now(),'authenticated','authenticated');
 x:=wl_platform_setup_customer(e,'Rollback test '||u::text,'Test site','Asia/Karachi','Rollback-only test'); new_t:=(x->>'tenant_id')::uuid; new_s:=(x->>'site_id')::uuid;
 IF NOT EXISTS(SELECT 1 FROM memberships WHERE user_id=u AND tenant_id=new_t AND role='owner') THEN RAISE EXCEPTION 'owner scope'; END IF;
 IF NOT EXISTS(SELECT 1 FROM enrollment_codes WHERE code=x->>'code' AND tenant_id=new_t AND site_id=new_s) THEN RAISE EXCEPTION 'new code scope'; END IF;
 BEGIN PERFORM wl_platform_setup_customer(e,'Rollback test second','Test site','Asia/Karachi','Rollback-only test'); RAISE EXCEPTION 'duplicate accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 x:=wl_platform_set_recurring_rate(new_t,123456,'PKR','Rollback-only test'); IF x->>'amount_minor'<>'123456' THEN RAISE EXCEPTION 'rate mismatch'; END IF;
 x:=wl_platform_recurring_rates(); IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(x->'items') r WHERE r->>'tenant_id'=new_t::text AND r->>'amount_minor'='123456') THEN RAISE EXCEPTION 'rate not returned'; END IF;
 BEGIN PERFORM wl_platform_set_recurring_rate(new_t,-1,'PKR','Rollback-only test'); RAISE EXCEPTION 'negative rate allowed'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 x:=wl_platform_set_site_profile(new_t,new_s,'restaurant','16:00'::time,'04:00'::time,true,ARRAY[1,2,3,4,5,6,7],'Rollback-only test'); IF x->>'site_type'<>'restaurant' OR x->>'overnight'<>'true' THEN RAISE EXCEPTION 'site profile mismatch'; END IF;
 BEGIN PERFORM wl_platform_set_site_profile(t,new_s,'office','08:00'::time,'19:00'::time,false,ARRAY[1,2,3,4,5],'Rollback-only test'); RAISE EXCEPTION 'wrong tenant profile accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM wl_platform_set_site_profile(new_t,new_s,'restaurant','16:00'::time,'04:00'::time,false,ARRAY[1,2,3,4,5],'Rollback-only test'); RAISE EXCEPTION 'invalid hours accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 RAISE NOTICE 'PASS setup, code, inventory, recurring rate, business profile, denial and duplicate protection (rollback only)';
END $$;
