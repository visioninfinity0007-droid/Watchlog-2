-- 0232 — Analytics: presence rule hits nobody was seen for are not counted (17 Nov 2026).
--
-- HASCO's "Private office after hours" rule fires on the recorder's motion alerts. On 11–13 Nov it counted
-- 152–485 hits a night while the hourly review saw 0 people on that camera in every night hour and the event
-- review called 132 of its moments false alarms, so Analytics showed "After hours: 485" for an empty office.
--
-- Same rule as 0205 for detections: an after-hours or zone hit on a camera in an hour where the hourly review
-- counted nobody at that camera, and no event review found a real moment there, is left out of the counts.
-- Hits in hours the review did not look at are kept (nothing contradicts them). Vehicle and line-crossing
-- counts are untouched (the review counts people only). The left-out number is returned as 'unconfirmed_hits'.

create or replace function public.wl_analytic_hit_unseen(p_site uuid, p_camera uuid, p_at timestamptz)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
           select 1
             from chatgpt_hourly_reviews r
             join cameras c on c.id = p_camera
             cross join lateral jsonb_array_elements(
               case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
            where r.site_id = p_site and r.hour_start = date_trunc('hour', p_at)
              and substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$') = c.channel
              and jsonb_typeof(o->'people_max') = 'number' and (o->>'people_max')::numeric = 0)
     and not exists (
           select 1 from event_review_moments m
            where m.site_id = p_site and m.camera_id = p_camera and m.verdict = 'real'
              and m.started_at < date_trunc('hour', p_at) + interval '1 hour'
              and coalesce(m.ended_at, m.started_at) >= date_trunc('hour', p_at))
$$;
revoke all on function public.wl_analytic_hit_unseen(uuid, uuid, timestamptz) from public, anon, authenticated;

create or replace function public.wl_daily_analytics(p_site_id uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_site sites; v_start timestamptz; v_end timestamptz;
begin
  select * into v_site from sites where id=p_site_id;
  if v_site.id is null then raise exception 'no such site' using errcode='22023'; end if;
  v_start:=(p_date::text||' 00:00:00')::timestamp at time zone v_site.timezone;
  v_end:=v_start+interval '1 day';
  return (
    with raw as (
      select a.*, (a.analytic_key in ('after_hours','zone_activity') and a.camera_id is not null
                   and public.wl_analytic_hit_unseen(a.site_id, a.camera_id, a.occurred_at)) unseen
        from analytic_events a
       where a.site_id=v_site.id and a.occurred_at>=v_start and a.occurred_at<v_end
    ), ae as (select * from raw where not unseen)
    select jsonb_build_object(
      'visitor_in',(select count(*) from ae where analytic_key='visitor_flow' and direction='in'),
      'visitor_out',(select count(*) from ae where analytic_key='visitor_flow' and direction='out'),
      'vehicles_in',(select count(*) from ae where analytic_key='vehicle_flow' and direction='in'),
      'vehicles_out',(select count(*) from ae where analytic_key='vehicle_flow' and direction='out'),
      'zone_entries',(select count(*) from ae where analytic_key='zone_activity'),
      'after_hours',(select count(*) from ae where analytic_key='after_hours'),
      'checkout_peak',coalesce((select max((metadata_json->>'count')::int) from ae
        where analytic_key='checkout_activity' and (metadata_json->>'count')~'^[0-9]+$'),0),
      'measurements',(select count(*) from ae),
      'unconfirmed_hits',(select count(*) from raw where unseen),
      'by_rule',coalesce((select jsonb_agg(to_jsonb(x) order by x.count desc) from (
        select r.id as rule_id,r.analytic_key,r.name,r.rule_type,count(*) as count
          from ae join monitoring_rules r on r.id=ae.monitoring_rule_id
         group by r.id,r.analytic_key,r.name,r.rule_type order by count(*) desc) x),'[]'::jsonb))
  );
end $$;

create or replace function public.wl_analytics_overview(p_days integer default 7, p_site_id uuid default null::uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_tenant uuid:=wl_my_tenant(); v_days int:=least(greatest(coalesce(p_days,7),1),90);
begin
  if v_tenant is null then return jsonb_build_object('summary','{}'::jsonb,'daily','[]'::jsonb,'by_rule','[]'::jsonb); end if;
  if p_site_id is not null and not exists(select 1 from sites where id=p_site_id and tenant_id=v_tenant) then
    raise exception 'not your site' using errcode='42501';
  end if;
  return (
    with raw as (
      select a.*, (a.analytic_key in ('after_hours','zone_activity') and a.camera_id is not null
                   and public.wl_analytic_hit_unseen(a.site_id, a.camera_id, a.occurred_at)) unseen
        from analytic_events a
       where a.tenant_id=v_tenant and (p_site_id is null or a.site_id=p_site_id)
         and a.occurred_at>=now()-make_interval(days=>v_days)
    ), ae as (select * from raw where not unseen)
    select jsonb_build_object(
      'window_days',v_days,
      'summary',jsonb_build_object(
        'visitor_in',(select count(*) from ae where analytic_key='visitor_flow' and direction='in'),
        'visitor_out',(select count(*) from ae where analytic_key='visitor_flow' and direction='out'),
        'vehicles_in',(select count(*) from ae where analytic_key='vehicle_flow' and direction='in'),
        'vehicles_out',(select count(*) from ae where analytic_key='vehicle_flow' and direction='out'),
        'zone_entries',(select count(*) from ae where analytic_key='zone_activity'),
        'after_hours',(select count(*) from ae where analytic_key='after_hours'),
        'checkout_peak',coalesce((select max((metadata_json->>'count')::int) from ae
          where analytic_key='checkout_activity' and (metadata_json->>'count')~'^[0-9]+$'),0),
        'unconfirmed_hits',(select count(*) from raw where unseen)
      ),
      'daily',coalesce((select jsonb_agg(to_jsonb(x) order by x.day) from (
        select (ae.occurred_at at time zone coalesce(s.timezone,'Asia/Karachi'))::date as day,
          count(*) filter(where ae.analytic_key='visitor_flow' and ae.direction='in') as visitor_in,
          count(*) filter(where ae.analytic_key='visitor_flow' and ae.direction='out') as visitor_out,
          count(*) filter(where ae.analytic_key='vehicle_flow' and ae.direction='in') as vehicles_in,
          count(*) filter(where ae.analytic_key='vehicle_flow' and ae.direction='out') as vehicles_out,
          count(*) filter(where ae.analytic_key='zone_activity') as zone_entries,
          count(*) filter(where ae.analytic_key='after_hours') as after_hours,
          coalesce(max((ae.metadata_json->>'count')::int) filter(where ae.analytic_key='checkout_activity' and (ae.metadata_json->>'count')~'^[0-9]+$'),0) as checkout_peak
          from ae join sites s on s.id=ae.site_id
         group by 1 order by 1) x),'[]'::jsonb),
      'by_rule',coalesce((select jsonb_agg(to_jsonb(x) order by x.count desc) from (
        select r.id as rule_id,r.analytic_key,r.name,r.rule_type,c.name as camera,s.name as site,count(*) as count
          from ae join monitoring_rules r on r.id=ae.monitoring_rule_id
          join cameras c on c.id=ae.camera_id join sites s on s.id=ae.site_id
         group by r.id,r.analytic_key,r.name,r.rule_type,c.name,s.name order by count(*) desc limit 20) x),'[]'::jsonb))
  );
end $$;
