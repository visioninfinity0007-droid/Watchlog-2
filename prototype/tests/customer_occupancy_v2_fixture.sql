-- Disposable minimal schema fixture only. Do not run on a real WatchLog database.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid $$;
create table tenants(id uuid primary key);
create table memberships(tenant_id uuid,user_id uuid,role text);
create table sites(id uuid primary key,tenant_id uuid not null,timezone text);
create table site_business_context(site_id uuid primary key,tenant_id uuid,open_time time,close_time time,overnight boolean,working_days int[]);
create table cameras(id uuid primary key,tenant_id uuid,site_id uuid,channel text,name text,purpose text,is_configured boolean,is_canonical boolean);
create table chatgpt_hourly_reviews(tenant_id uuid,site_id uuid,hour_start timestamptz,review jsonb,unique(site_id,hour_start));
create table site_review_metrics(tenant_id uuid,site_id uuid,key text,label text,active boolean,unique(site_id,key));
create function wl_assert_my_site(p_site_id uuid) returns uuid language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t uuid:=nullif(current_setting('fixture.tenant',true),'')::uuid;
begin
 if t is null or not exists(select 1 from sites where id=p_site_id and tenant_id=t) then raise exception 'not authorized' using errcode='42501';end if;
 return t;
end $$;
create function wl_camera_label(p_id uuid) returns text language sql stable as $$ select name from cameras where id=p_id $$;
\ir business-date-fixture.sql
\ir ../supabase/migrations/0130_business_day_evidence_window.sql
\ir ../supabase/migrations/0243_room_occupancy_truth.sql


insert into tenants values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
insert into memberships values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','cccccccc-cccc-4ccc-8ccc-cccccccccccc','owner');
insert into sites values
 ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Asia/Karachi'),
 ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Asia/Karachi');
insert into site_business_context values('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','16:00','04:00',true,array[1,2,3,4,5,6,7]);
insert into cameras values
 ('aaaaaaaa-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','1','Dining','dining',true,true),
 ('aaaaaaaa-2222-4222-8222-222222222222','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2','Kitchen','kitchen',true,true),
 ('aaaaaaaa-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2','Second kitchen','kitchen',true,true);
insert into site_review_metrics values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','people_entered','Entries',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','queue_length','Queue',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','disabled_metric','Disabled',false);
insert into chatgpt_hourly_reviews values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-24 11:00+00','{"occupancy":[{"camera":"Dining (ch 1)","people_max":0,"people_avg":0},{"camera":"Kitchen (ch 2)","people_max":50}],"metrics":[{"key":"people_entered","value":3},{"key":"queue_length","value":2},{"key":"disabled_metric","value":90}]}'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-24 20:00+00','{"occupancy":[{"camera":"Dining (ch 1)","people_max":4,"people_avg":2},{"camera_id":"aaaaaaaa-2222-4222-8222-222222222222","people_max":2}],"metrics":[{"key":"people_entered","value":5},{"key":"queue_length","value":4}]}'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-24 21:00+00','{"occupancy":[{"camera":"Dining (ch 1)","people_max":-1}],"metrics":[{"key":"people_entered","value":8},{"key":"people_entered","value":9}]}'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','2026-11-24 23:00+00','{"occupancy":[{"camera":"Dining (ch 1)","people_max":99}]}');
set fixture.tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
set role authenticated;
do $$
declare r jsonb; a jsonb; m jsonb;
begin
 r:=wl_my_room_occupancy_v2('11111111-1111-4111-8111-111111111111','2026-11-24');
 if r->>'schema'<>'room-occupancy-v2' or jsonb_array_length(r->'hour_slots')<>12 then raise exception 'window slots';end if;
 if r->'hour_slots'->0->>'key'<>'2026-11-24T11:00:00Z' or r->'hour_slots'->11->>'key'<>'2026-11-24T22:00:00Z' then raise exception 'overnight ordering';end if;
 select x into a from jsonb_array_elements(r->'rooms') x where x->>'room'='Dining';
 if a->'hours'->'2026-11-24T11:00:00Z'->>'max'<>'0' or a->'hours'->'2026-11-24T20:00:00Z'->>'max'<>'4' then raise exception 'confirmed occupancy';end if;
 if a->'hours' ? '2026-11-24T12:00:00Z' or a->'hours' ? '2026-11-24T21:00:00Z' or a->'hours' ? '2026-11-24T23:00:00Z' then raise exception 'missing/invalid/outside falsely measured';end if;
 if jsonb_array_length(r->'rooms')<>2 then raise exception 'ambiguous camera mapping';end if;
 select x into a from jsonb_array_elements(r->'rooms') x where x->>'room'='Kitchen';
 if a->'hours' ? '2026-11-24T11:00:00Z' or a->'hours'->'2026-11-24T20:00:00Z'->>'max'<>'2' then raise exception 'explicit mapping';end if;
 select x into m from jsonb_array_elements(r->'metrics') x where x->>'key'='people_entered';
 if m->>'total'<>'8' or m->>'confirmed_hours'<>'2' then raise exception 'directional count';end if;
 select x into m from jsonb_array_elements(r->'metrics') x where x->>'key'='queue_length';
 if m->'total'<>'null'::jsonb then raise exception 'gauge incorrectly summed';end if;
 if jsonb_array_length(r->'metrics')<>2 then raise exception 'disabled metric included';end if;
 begin perform wl_my_room_occupancy_v2('22222222-2222-4222-8222-222222222222','2026-11-24');raise exception 'cross tenant access allowed';exception when insufficient_privilege then null;end;
 raise notice 'PASS overnight business window, zero vs unknown, explicit/ambiguous mapping, invalid counts, qualified sums, duplicate metrics, inactive metrics and tenant rejection';
end $$;
reset role;
do $$ begin
 if has_function_privilege('anon','wl_my_room_occupancy_v2(uuid,date)','EXECUTE') then raise exception 'anon grant';end if;
 raise notice 'PASS anonymous grant denied';
end $$;

set role authenticated;
do $$
declare r jsonb; d jsonb; p jsonb;
begin
 r:=wl_my_room_occupancy_period_v2('11111111-1111-4111-8111-111111111111',7,'2026-11-24');
 if jsonb_array_length(r->'days')<>7 or r->'days'->0->>'date'<>'2026-11-18' then raise exception 'period eligible days';end if;
 d:=r->'days'->6;
 select x into p from jsonb_array_elements(d->'views') x where x->>'room'='Dining';
 if p->>'peak'<>'4' or p->>'confirmed_hours'<>'2' then raise exception 'period peak qualification';end if;
 if jsonb_array_length(r->'days'->0->'views')<>0 then raise exception 'period gaps';end if;
 begin perform wl_my_room_occupancy_period_v2('22222222-2222-4222-8222-222222222222',7,null);raise exception 'cross tenant period allowed';exception when insufficient_privilege then null;end;
 begin perform wl_my_room_occupancy_period_v2('11111111-1111-4111-8111-111111111111',300,null);raise exception 'unbounded period allowed';exception when invalid_parameter_value then null;end;
 raise notice 'PASS seven-day period, exact peak, gap, bounded range and tenant scope';
end $$;
reset role;

\ir ../supabase/migrations/0244_business_calendar.sql
\ir customer_calendar_fixture.sql

\ir customer_delivery_fixture.sql

\ir completed_business_dates_fixture.sql

\ir customer_calendar_monitoring_fixture.sql

\ir frozen_business_measurements_fixture.sql
