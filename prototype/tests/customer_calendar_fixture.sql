-- Isolated synthetic fixtures only; real customer schedules are never edited.
-- Historical approved version seeded directly to exercise deterministic dates.
INSERT INTO site_calendar_versions(site_id,tenant_id,revision,effective_from,timezone,weekly,exceptions,approved_by)
VALUES('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,'2026-11-23','Asia/Karachi',
'{"1":[{"start":480,"end":720,"label":"Morning"},{"start":780,"end":1020,"label":"Afternoon"}],"2":[{"start":960,"end":1680,"label":"Night"}],"3":[{"start":480,"end":720,"label":"Morning"}],"4":[{"start":480,"end":720,"label":"Morning"}],"5":[{"start":480,"end":720,"label":"Morning"}]}',
'{"2026-11-25":[],"2026-11-26":[{"start":540,"end":600,"label":"Exceptional opening"}]}',
'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
SET ROLE authenticated;
DO $$
DECLARE id uuid:='11111111-1111-4111-8111-111111111111';r jsonb; d date;
BEGIN
 r:=wl_my_business_day_v2(id,'2026-11-22');
 IF r->>'source'<>'legacy_weekly_schedule' THEN RAISE EXCEPTION 'legacy history rewritten';END IF;
 r:=wl_my_business_day_v2(id,'2026-11-23');
 IF jsonb_array_length(r->'windows')<>2 OR r->>'source'<>'approved_calendar' THEN RAISE EXCEPTION 'multiple shifts';END IF;
 r:=wl_my_room_occupancy_v2(id,'2026-11-23');
 IF jsonb_array_length(r->'hour_slots')<>8 OR EXISTS(SELECT 1 FROM jsonb_array_elements(r->'hour_slots') h WHERE h->>'key'='2026-11-23T07:00:00Z') THEN RAISE EXCEPTION 'break included';END IF;
 r:=wl_my_room_occupancy_v2(id,'2026-11-24');
 IF jsonb_array_length(r->'hour_slots')<>12 OR r->'hour_slots'->11->>'key'<>'2026-11-24T22:00:00Z' THEN RAISE EXCEPTION 'overnight shift';END IF;
 r:=wl_my_room_occupancy_v2(id,'2026-11-25');
 IF r->'window'->>'state'<>'closed' OR jsonb_array_length(r->'hour_slots')<>0 OR jsonb_array_length(r->'rooms')<>0 THEN RAISE EXCEPTION 'holiday treated as monitored day';END IF;
 r:=wl_my_business_day_v2(id,'2026-11-26');
 IF r->'windows'->0->>'label'<>'Exceptional opening' OR (r->>'to')::timestamptz-(r->>'from')::timestamptz<>interval '1 hour' THEN RAISE EXCEPTION 'exception ignored';END IF;
 r:=wl_my_business_dates_v2(id,7,'2026-11-26');
 IF jsonb_array_length(r->'days')<>7 OR jsonb_array_length(r->'previous_days')<>7 OR EXISTS(SELECT 1 FROM jsonb_array_elements(r->'days') x WHERE x->>'date'='2026-11-25') THEN RAISE EXCEPTION 'period holiday or comparison';END IF;
 r:=wl_my_room_occupancy_period_v2(id,7,'2026-11-26');
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(r->'days') x WHERE x->>'date'='2026-11-25') THEN RAISE EXCEPTION 'occupancy period holiday';END IF;
 BEGIN PERFORM wl_my_business_calendar('22222222-2222-4222-8222-222222222222');RAISE EXCEPTION 'cross tenant calendar allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM wl_my_business_day_v2('22222222-2222-4222-8222-222222222222',NULL);RAISE EXCEPTION 'cross tenant day allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 d:=(now() AT TIME ZONE 'Asia/Karachi')::date+2;
 r:=wl_save_business_calendar(id,1,d,'{"1":[{"start":480,"end":720},{"start":780,"end":1020}]}','{}');
 IF r->>'revision'<>'2' THEN RAISE EXCEPTION 'calendar save';END IF;
 BEGIN PERFORM wl_save_business_calendar(id,1,d,'{}','{}');RAISE EXCEPTION 'stale save allowed';EXCEPTION WHEN serialization_failure THEN NULL;END;
 BEGIN PERFORM wl_save_business_calendar(id,2,d,'{"1":[{"start":960,"end":1800}],"2":[{"start":120,"end":240}]}','{}');RAISE EXCEPTION 'overlap allowed';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
 BEGIN PERFORM wl_save_business_calendar(id,2,d-20,'{}','{}');RAISE EXCEPTION 'retroactive edit allowed';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
 BEGIN PERFORM wl_save_business_calendar(id,2,d,'{"1":[{"start":"480","end":720}]}','{}');RAISE EXCEPTION 'string time allowed';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
 RAISE NOTICE 'PASS versioned calendar, shifts and breaks, overnight, holiday, exception, previous period, tenant isolation, revision and validation';
END $$;
RESET ROLE;
UPDATE memberships SET role='viewer';
SET ROLE authenticated;
DO $$ BEGIN
 IF (wl_my_business_calendar('11111111-1111-4111-8111-111111111111')->>'can_edit')::boolean THEN RAISE EXCEPTION 'viewer edit flag'; END IF;
 BEGIN PERFORM wl_save_business_calendar('11111111-1111-4111-8111-111111111111',2,current_date+3,'{}','{}');RAISE EXCEPTION 'viewer write allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF has_function_privilege('anon','wl_my_business_day_v2(uuid,date)','EXECUTE') OR has_function_privilege('authenticated','wl_calendar_day_raw(uuid,uuid,date)','EXECUTE') OR has_table_privilege('authenticated','site_calendar_versions','SELECT') THEN RAISE EXCEPTION 'private calendar privilege'; END IF;
 RAISE NOTICE 'PASS calendar permissions';
END $$;
