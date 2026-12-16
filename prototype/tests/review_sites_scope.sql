\set ON_ERROR_STOP on
begin;
set local timezone='Asia/Kathmandu';
create role anon;
create role authenticated;
create role service_role;
create role watchlog_reviewer;
create table tenants(id uuid primary key, name text);
create table sites(id uuid primary key,tenant_id uuid,name text, timezone text);
create table ai_site_egress_policy(site_id uuid primary key,external_egress_allowed boolean);
create table site_business_context(site_id uuid primary key,tenant_id uuid,site_type text,open_time time,close_time time,overnight boolean,working_days int[]);
create table agents(site_id uuid,tenant_id uuid,last_seen_at timestamptz);
create table snapshots(site_id uuid,tenant_id uuid,captured_at timestamptz);
create table chatgpt_hourly_reviews(site_id uuid,tenant_id uuid,hour_start timestamptz);
create function public.wl_reporting_enabled(uuid) returns boolean language sql as 'select true';
create function public.wl_review_sites() returns jsonb language sql as 'select null::jsonb';
insert into tenants select md5(i::text)::uuid,'Fixture '||i from generate_series(1,4) i;
insert into sites select id,id,name,'UTC' from tenants;
insert into ai_site_egress_policy select id,name<>'Fixture 2' from sites;
insert into agents select id,id,now()-case when name='Fixture 3' then interval '15 days' else interval '1 minute' end from sites;
insert into snapshots select id,id,date_trunc('hour',now(),'UTC')-i*interval '1 hour' from sites cross join generate_series(1,49) i where name='Fixture 1';
insert into snapshots select id,id,now() from sites where name='Fixture 1';
insert into snapshots select id,id,now()+interval '1 day' from sites where name='Fixture 4';
insert into snapshots select id,md5('2')::uuid,now() from sites where name='Fixture 4';
insert into chatgpt_hourly_reviews select id,id,date_trunc('hour',now(),'UTC')-interval '48 hours' from sites where name='Fixture 1';
insert into chatgpt_hourly_reviews select id,md5('2')::uuid,date_trunc('hour',now(),'UTC')-interval '47 hours' from sites where name='Fixture 1';
\ir ../supabase/migrations/0319_review_site_window.sql
\ir ../supabase/migrations/0319_review_site_window.sql
set local role watchlog_reviewer;
do $test$
declare data jsonb:=public.wl_review_sites(); first_site jsonb:=data->0; other_site jsonb:=data->1;
begin
 if jsonb_array_length(data) is distinct from 2 or first_site->>'site' is distinct from 'Fixture 1' then raise exception 'scope or ordering'; end if;
 if jsonb_array_length(first_site->'missing_hours') is distinct from 24 or
 first_site#>>'{missing_hours,0}' is distinct from to_char((now() at time zone 'UTC')-interval '47 hours','YYYY-MM-DD"T"HH24:00:00"Z"') then raise exception 'oldest recovery'; end if;
 if first_site->>'stills_last_hour' is distinct from '1' or first_site->>'stills_last_24h' is distinct from '24' then raise exception 'window'; end if;
 if other_site->>'stills_last_24h' is distinct from '0' or other_site->'missing_hours' is distinct from '[]'::jsonb then raise exception 'foreign data'; end if;
 if has_function_privilege('anon','public.wl_review_sites()','execute') or has_function_privilege('authenticated','public.wl_review_sites()','execute') then raise exception 'privileges'; end if;
end $test$;
reset role;
rollback;
