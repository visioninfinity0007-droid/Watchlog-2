-- Keep the reviewer contract and bound recovery to 24 missing completed UTC hours.
-- Scan one recent window instead of probing the snapshot history for every slot.
-- Apply as the existing function owner. No scheduled work or report writes.
create or replace function public.wl_review_sites()
returns jsonb language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $sites$
with active as materialized (
 select s.id,s.tenant_id,s.name,s.timezone,t.name tenant,bc.site_type,bc.open_time,bc.close_time,bc.overnight,bc.working_days,a.last_agent_seen
 from public.sites s
 join public.tenants t on t.id=s.tenant_id
 join public.ai_site_egress_policy p on p.site_id=s.id and p.external_egress_allowed
 left join public.site_business_context bc on bc.site_id=s.id and bc.tenant_id=s.tenant_id
 cross join lateral (select max(last_seen_at) last_agent_seen from public.agents where site_id=s.id and tenant_id=s.tenant_id) a
 where a.last_agent_seen > now()-interval '14 days'
), bounds as (
 select date_trunc('hour',now(),'UTC') stop
), recent as materialized (
 select n.tenant_id,n.site_id,date_trunc('hour',n.captured_at,'UTC') bucket,
 count(*) filter(where n.captured_at>now()-interval '1 hour') last_hour,
 count(*) filter(where n.captured_at>now()-interval '24 hours') last_day
 from public.snapshots n join active s on s.id=n.site_id and s.tenant_id=n.tenant_id
 cross join bounds b where n.captured_at>=b.stop-interval '48 hours' and n.captured_at<=now()
 group by n.tenant_id,n.site_id,date_trunc('hour',n.captured_at,'UTC')
), payload as materialized (
 select jsonb_build_object(
 'site_id',s.id,'tenant',s.tenant,'site',s.name,'timezone',s.timezone,
 'site_type',s.site_type,'open_time',s.open_time,'close_time',s.close_time,
 'overnight',s.overnight,'working_days',s.working_days,
 'reporting_enabled',public.wl_reporting_enabled(s.tenant_id),
 'last_agent_seen',s.last_agent_seen,
 'stills_last_hour',coalesce((select sum(last_hour) from recent where site_id=s.id and tenant_id=s.tenant_id),0),
 'stills_last_24h',coalesce((select sum(last_day) from recent where site_id=s.id and tenant_id=s.tenant_id),0),
 'last_hour_reviewed',(select max(hour_start) from public.chatgpt_hourly_reviews where site_id=s.id and tenant_id=s.tenant_id),
 'missing_hours',coalesce((
   select jsonb_agg(to_char(q.bucket at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') order by q.bucket)
   from (select n.bucket from recent n cross join bounds b
         where n.site_id=s.id and n.tenant_id=s.tenant_id and n.bucket<b.stop
         and not exists(select 1 from public.chatgpt_hourly_reviews r
                        where r.tenant_id=s.tenant_id and r.site_id=s.id and r.hour_start=n.bucket)
         order by n.bucket limit 24) q
 ),'[]'::jsonb)) item from active s
)
select coalesce(jsonb_agg(item order by item->>'tenant',item->>'site'),'[]'::jsonb) from payload;
$sites$;

revoke all on function public.wl_review_sites() from public, anon, authenticated;
grant execute on function public.wl_review_sites() to watchlog_reviewer, service_role;
