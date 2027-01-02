-- Disposable postgres fixture only.
begin;
do $$begin if not exists(select from pg_roles where rolname='anon') then create role anon;end if;end$$;
do $$begin if not exists(select from pg_roles where rolname='authenticated') then create role authenticated;end if;end$$;
do $$begin if not exists(select from pg_roles where rolname='service_role') then create role service_role;end if;end$$;
create schema auth;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000002'::uuid$$;
create table tenants(id uuid primary key,subscription_status text);
create table sites(id uuid primary key,tenant_id uuid,operations_runtime_enabled bool);
create table recorders(id uuid primary key,tenant_id uuid,site_id uuid,is_configured bool);
create table cameras(id uuid primary key,tenant_id uuid,site_id uuid,recorder_id uuid,is_configured bool,is_canonical bool,image_review_excluded bool,analytics_enabled bool);
insert into tenants values(md5('tenant')::uuid,'trialing');
insert into sites select md5('site')::uuid,id,false from tenants;
insert into recorders select md5('recorder')::uuid,tenant_id,id,true from sites;
insert into cameras select md5(i::text)::uuid,tenant_id,site_id,id,false,true,i=11,false from recorders cross join generate_series(1,11)i;
create function wl_visit_register_scope(uuid) returns uuid language plpgsql as $$
begin if $1<>md5('site')::uuid or current_setting('test.manager',true) is distinct from 'yes' then raise insufficient_privilege;end if;return md5('tenant')::uuid;end $$;
alter table sites add column timezone text default 'Asia/Karachi';
create table monitoring_rules(id uuid primary key,tenant_id uuid,site_id uuid,camera_id uuid,enabled bool,analytic_key text,updated_at timestamptz);
create table operations_incidents(id bigint,tenant_id uuid,site_id uuid,camera_id uuid,rule_id uuid,sensitive bool,evidence_json jsonb);
create table analytic_events(id bigint,tenant_id uuid,site_id uuid,camera_id uuid,recorder_id uuid,monitoring_rule_id uuid,analytic_key text,object_class text,event_type text,occurred_at timestamptz);
create function wl_camera_feature_allowed(uuid,uuid,text,timestamptz) returns boolean language sql as $$select true$$;
create function wl_my_people(uuid) returns boolean language sql as $$select true$$;
create function wl_register_visit(uuid) returns boolean language sql as $$select true$$;
revoke execute on function wl_register_visit(uuid) from public;
grant execute on function wl_register_visit(uuid) to authenticated;
grant insert on monitoring_rules to authenticated;
