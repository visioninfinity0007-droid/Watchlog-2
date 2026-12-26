-- Separate, short-lived anonymous estimates. Never write review receipts.
create table public.factory_estimate_periods(
 tenant_id uuid not null, site_id uuid not null references public.sites(id),
 period_start timestamptz not null,
 business_date date not null,
 estimate_peak integer check(estimate_peak between 1 and 500),
 views integer not null check(views between 0 and 9),
 reason text not null check(reason in ('estimated','no_evidence','uncertain')),
 saved_at timestamptz not null default now(),
 primary key(site_id,period_start),
 check(period_start=date_bin('15 minutes',period_start,'2000-01-01 UTC'::timestamptz)),
 check((estimate_peak is not null and views>0 and reason='estimated') or
       (estimate_peak is null and views=0 and reason<>'estimated'))
);
alter table public.factory_estimate_periods enable row level security;
revoke all on public.factory_estimate_periods from public,anon,authenticated,service_role;

create function public.wl_factory_estimate_day(p_site uuid,p_date date)
returns jsonb language plpgsql stable security definer
set search_path=pg_catalog,public,pg_temp as $$
declare t uuid:=public.wl_visit_register_scope(p_site); result jsonb;
begin
 if auth.uid() is null or not exists(select from public.sites where id=p_site and tenant_id=t and site_type='manufacturing')
 then raise exception 'factory unavailable' using errcode='42501'; end if;
 with periods as (
   select e.* from public.factory_estimate_periods e
   where e.tenant_id=t and e.site_id=p_site and e.business_date=p_date
     and e.period_start>=now()-interval '48 hours'
     and not exists(select from public.review_intervals r where r.site_id=e.site_id and r.tenant_id=t
         and r.interval_start=e.period_start and r.reviewed_at is not null and r.status in ('complete','partial'))
 ), hours as (
   select date_trunc('hour',period_start,'UTC') as start_at,count(*) as periods,
     count(estimate_peak) as estimated,max(estimate_peak) as peak
   from periods group by 1
 )
 select jsonb_build_object('site_id',p_site,'date',p_date,'source','local_estimate',
   'periods',coalesce(sum(periods),0),'estimated',coalesce(sum(estimated),0),
   'peak',max(peak),'hours',coalesce(jsonb_agg(to_jsonb(h) order by start_at),'[]'::jsonb))
 into result from hours h;
 return result;
end $$;
revoke all on function public.wl_factory_estimate_day(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.wl_factory_estimate_day(uuid,date) to authenticated;
notify pgrst,'reload schema';
