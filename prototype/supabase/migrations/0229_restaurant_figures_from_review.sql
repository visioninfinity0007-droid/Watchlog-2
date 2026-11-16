-- 0229 — Restaurant figures from the hourly review (16 Nov 2026).
-- Chai Wala's restaurant figures (diners, tables, kitchen) were empty in every report: they come only from
-- camera analysis by a vision service, and none is configured. When a service day has no camera analysis,
-- wl_restaurant_day now takes the hourly review's people counts on the dining-floor cameras (and the
-- kitchen camera), marks data_quality.source = 'hourly_review', and explains what the figures are.

CREATE OR REPLACE FUNCTION public.wl_restaurant_day(p_site_id uuid, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_tenant uuid:=public.wl_assert_my_site(p_site_id);
  v_site public.sites;
  v_ctx public.site_business_context;
  v_type text; v_date date; v_local_now timestamp; v_start timestamptz; v_end timestamptz;
  v_hourly jsonb; v_floors jsonb; v_tables jsonb; v_sessions jsonb; v_camera_coverage jsonb;
  v_observations integer; v_table_observations integer; v_business_coverage numeric;
  v_source text := 'camera_analysis'; v_review_hours integer := 0;
begin
  select * into v_site from public.sites where id=p_site_id and tenant_id=v_tenant;
  if v_site.id is null then raise exception 'not authorized for this site' using errcode='42501'; end if;
  select * into v_ctx from public.site_business_context where site_id=p_site_id and tenant_id=v_tenant;
  v_type:=coalesce(v_ctx.site_type,v_site.site_type,'other');
  if v_type<>'restaurant' then return jsonb_build_object('enabled',false,'site_type',v_type); end if;

  v_local_now:=now() at time zone v_site.timezone;
  v_date:=p_date;
  if v_date is null then
    v_date:=v_local_now::date;
    if coalesce(v_ctx.overnight,false) and v_ctx.close_time is not null and v_ctx.open_time is not null
       and v_ctx.close_time<=v_ctx.open_time and v_local_now::time<v_ctx.open_time then
      v_date:=v_date-1;
    end if;
  end if;
  v_start:=(v_date+coalesce(v_ctx.open_time,'00:00'::time)) at time zone v_site.timezone;
  if coalesce(v_ctx.overnight,false) and v_ctx.close_time is not null and v_ctx.open_time is not null
     and v_ctx.close_time<=v_ctx.open_time then
    v_end:=((v_date+1)+v_ctx.close_time) at time zone v_site.timezone;
  else
    v_end:=(v_date+coalesce(v_ctx.close_time,'23:59:59'::time)) at time zone v_site.timezone;
    if v_end<=v_start then v_end:=v_start+interval '1 day'; end if;
  end if;

  select count(*) into v_observations from public.restaurant_visual_observations o
   where o.site_id=p_site_id and o.tenant_id=v_tenant and o.captured_at>=v_start and o.captured_at<v_end;
  select count(*) into v_table_observations from public.restaurant_table_observations o
   where o.site_id=p_site_id and o.tenant_id=v_tenant and o.captured_at>=v_start and o.captured_at<v_end;

  with hours as (
    select generate_series(v_start,v_end-interval '1 hour',interval '1 hour') hour_start
  ), latest_floor as (
    select distinct on (o.camera_id,date_trunc('minute',o.captured_at))
      date_trunc('minute',o.captured_at) bucket,
      o.camera_id,o.visible_customers,o.occupied_tables
    from public.restaurant_visual_observations o
    where o.site_id=p_site_id and o.tenant_id=v_tenant
      and o.camera_role='dining_floor'
      and o.captured_at>=v_start and o.captured_at<v_end
    order by o.camera_id,date_trunc('minute',o.captured_at),o.captured_at desc
  ), site_minute as (
    select f.bucket,
      sum(f.visible_customers) as visible_customers,
      sum(f.occupied_tables) as occupied_tables,
      count(*) as floor_cameras_observed
    from latest_floor f
    group by f.bucket
    having count(*)=(
      select count(*) from public.restaurant_camera_profiles p
      where p.site_id=p_site_id and p.tenant_id=v_tenant
        and p.enabled and p.analytics_role='dining_floor'
    )
  ), agg as (
    select h.hour_start,
      count(sm.bucket) samples,
      round(avg(sm.visible_customers)::numeric,1) avg_visible_customers,
      max(sm.visible_customers) peak_visible_customers,
      round(avg(sm.occupied_tables)::numeric,1) avg_occupied_tables,
      max(sm.occupied_tables) peak_occupied_tables,
      (
        select round(avg(o.kitchen_load)::numeric,3)
        from public.restaurant_visual_observations o
        where o.site_id=p_site_id and o.tenant_id=v_tenant
          and o.camera_role='kitchen'
          and o.captured_at>=h.hour_start and o.captured_at<h.hour_start+interval '1 hour'
      ) avg_kitchen_load,
      (
        select round(avg(o.handoff_load)::numeric,3)
        from public.restaurant_visual_observations o
        where o.site_id=p_site_id and o.tenant_id=v_tenant
          and o.camera_role='service_handoff'
          and o.captured_at>=h.hour_start and o.captured_at<h.hour_start+interval '1 hour'
      ) avg_handoff_load
    from hours h
    left join site_minute sm
      on sm.bucket>=h.hour_start and sm.bucket<h.hour_start+interval '1 hour'
    group by h.hour_start
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'hour_start',a.hour_start,
    'local_hour',to_char(a.hour_start at time zone v_site.timezone,'HH24:MI'),
    'samples',a.samples,
    'avg_visible_customers',a.avg_visible_customers,
    'peak_visible_customers',a.peak_visible_customers,
    'avg_occupied_tables',a.avg_occupied_tables,
    'peak_occupied_tables',a.peak_occupied_tables,
    'avg_kitchen_load',a.avg_kitchen_load,
    'avg_handoff_load',a.avg_handoff_load,
    'site_total_requires_all_dining_floors',true
  ) order by a.hour_start),'[]'::jsonb) into v_hourly from agg a;

  select coalesce(jsonb_agg(jsonb_build_object(
    'camera_id',f.camera_id,
    'floor',f.floor,
    'samples',f.samples,
    'avg_visible_customers',f.avg_visible_customers,
    'peak_visible_customers',f.peak_visible_customers,
    'avg_occupied_tables',f.avg_occupied_tables,
    'peak_occupied_tables',f.peak_occupied_tables,
    'avg_confidence',f.avg_confidence
  ) order by f.floor),'[]'::jsonb)
  into v_floors
  from (
    select o.camera_id,c.name as floor,count(*) samples,
      round(avg(o.visible_customers)::numeric,1) avg_visible_customers,
      max(o.visible_customers) peak_visible_customers,
      round(avg(o.occupied_tables)::numeric,1) avg_occupied_tables,
      max(o.occupied_tables) peak_occupied_tables,
      round(avg(o.confidence)::numeric,3) avg_confidence
    from public.restaurant_visual_observations o
    join public.cameras c on c.id=o.camera_id
    where o.site_id=p_site_id and o.tenant_id=v_tenant
      and o.camera_role='dining_floor'
      and o.captured_at>=v_start and o.captured_at<v_end
    group by o.camera_id,c.name
  ) f;

  -- 0229: no camera analysis for this service day (no vision provider): the hourly review's people counts
  -- on the dining-floor and kitchen cameras give the hourly figures. They are people seen at most at once
  -- (staff on the floor included), so the source is marked and the report says so.
  if v_observations = 0 then
    with dining as (
      select c.channel, c.id, c.name from public.restaurant_camera_profiles p join public.cameras c on c.id = p.camera_id
       where p.site_id = p_site_id and p.tenant_id = v_tenant and p.enabled and p.analytics_role = 'dining_floor'
    ), kitchen as (
      select c.channel from public.restaurant_camera_profiles p join public.cameras c on c.id = p.camera_id
       where p.site_id = p_site_id and p.tenant_id = v_tenant and p.enabled and p.analytics_role = 'kitchen'
    ), rv as (
      select r.hour_start, substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$') ch,
             (o->>'people_max')::numeric pm, coalesce((o->>'people_avg')::numeric, (o->>'people_max')::numeric) pa
        from public.chatgpt_hourly_reviews r
        cross join lateral jsonb_array_elements(case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
       where r.site_id = p_site_id and r.hour_start >= v_start and r.hour_start < v_end and jsonb_typeof(o->'people_max') = 'number'
    ), hours as (
      select generate_series(v_start, v_end - interval '1 hour', interval '1 hour') hour_start
    ), agg as (
      select h.hour_start,
             (select count(distinct rv.ch) from rv where rv.hour_start = h.hour_start and rv.ch in (select channel from dining)) floors_seen,
             (select sum(rv.pm) from rv where rv.hour_start = h.hour_start and rv.ch in (select channel from dining)) peak_people,
             (select round(sum(rv.pa), 1) from rv where rv.hour_start = h.hour_start and rv.ch in (select channel from dining)) avg_people,
             (select sum(rv.pm) from rv where rv.hour_start = h.hour_start and rv.ch in (select channel from kitchen)) kitchen_people
        from hours h
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'hour_start', a.hour_start,
             'local_hour', to_char(a.hour_start at time zone v_site.timezone, 'HH24:MI'),
             'samples', case when a.floors_seen > 0 and a.floors_seen = (select count(*) from dining) then 1 else 0 end,
             'avg_visible_customers', case when a.floors_seen = (select count(*) from dining) then a.avg_people end,
             'peak_visible_customers', case when a.floors_seen = (select count(*) from dining) then a.peak_people end,
             'avg_occupied_tables', null, 'peak_occupied_tables', null,
             'avg_kitchen_load', null, 'avg_handoff_load', null,
             'kitchen_people', a.kitchen_people,
             'source', 'hourly_review',
             'site_total_requires_all_dining_floors', true) order by a.hour_start), '[]'::jsonb),
           count(*) filter (where a.floors_seen > 0 and a.floors_seen = (select count(*) from dining))
      into v_hourly, v_review_hours
      from agg a;
    with dining as (
      select c.channel, c.id, c.name from public.restaurant_camera_profiles p join public.cameras c on c.id = p.camera_id
       where p.site_id = p_site_id and p.tenant_id = v_tenant and p.enabled and p.analytics_role = 'dining_floor'
    ), rv as (
      select substring(o->>'camera' from '\(ch\s*(\d+)\)\s*$') ch,
             (o->>'people_max')::numeric pm, coalesce((o->>'people_avg')::numeric, (o->>'people_max')::numeric) pa
        from public.chatgpt_hourly_reviews r
        cross join lateral jsonb_array_elements(case when jsonb_typeof(r.review->'occupancy') = 'array' then r.review->'occupancy' else '[]'::jsonb end) o
       where r.site_id = p_site_id and r.hour_start >= v_start and r.hour_start < v_end and jsonb_typeof(o->'people_max') = 'number'
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'camera_id', f.id, 'floor', f.name, 'samples', f.samples,
             'avg_visible_customers', f.avg_people, 'peak_visible_customers', f.peak_people,
             'avg_occupied_tables', null, 'peak_occupied_tables', null, 'avg_confidence', null, 'source', 'hourly_review')
             order by f.name), '[]'::jsonb)
      into v_floors
      from (select d.id, d.name, count(rv.*) samples, round(avg(rv.pa), 1) avg_people, max(rv.pm) peak_people
              from dining d join rv on rv.ch = d.channel group by d.id, d.name) f;
    if v_review_hours > 0 then v_source := 'hourly_review'; end if;
  end if;

  with coverage as (
    select p.camera_id,c.name as camera,p.analytics_role,p.sampling_mode,p.interval_seconds,
      count(o.event_id) as observed_samples,
      case when p.sampling_mode in ('interval','hybrid') and p.interval_seconds is not null
        then greatest(1,ceil(greatest(0,extract(epoch from (least(now(),v_end)-v_start)))/p.interval_seconds)::integer)
        else null end as expected_samples
    from public.restaurant_camera_profiles p
    join public.cameras c on c.id=p.camera_id
    left join public.restaurant_visual_observations o
      on o.camera_id=p.camera_id and o.site_id=p_site_id and o.tenant_id=v_tenant
     and o.captured_at>=v_start and o.captured_at<v_end
    where p.site_id=p_site_id and p.tenant_id=v_tenant and p.enabled
    group by p.camera_id,c.name,p.analytics_role,p.sampling_mode,p.interval_seconds
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'camera_id',camera_id,'camera',camera,'role',analytics_role,
      'sampling_mode',sampling_mode,'interval_seconds',interval_seconds,
      'observed_samples',observed_samples,'expected_samples',expected_samples,
      'coverage_ratio',case when expected_samples is null then null
        else round(least(1.0,observed_samples::numeric/expected_samples),3) end
    ) order by analytics_role,camera),'[]'::jsonb),
    round(avg(case when expected_samples is null then null
      else least(1.0,observed_samples::numeric/expected_samples) end)::numeric,3)
  into v_camera_coverage,v_business_coverage
  from coverage;

  with per_table as (
    select t.id,t.table_key,t.label,t.camera_id,t.capacity,t.sort_order,count(o.event_id) samples,
      count(o.event_id) filter(where o.occupied is true) occupied_samples,
      count(o.event_id) filter(where o.food_present is true) food_samples,
      round(avg(o.customer_count) filter(where o.occupied is true)::numeric,1) avg_party_when_occupied,
      max(o.customer_count) peak_party,round(avg(o.confidence)::numeric,3) avg_confidence
    from public.restaurant_tables t left join public.restaurant_table_observations o
      on o.table_id=t.id and o.captured_at>=v_start and o.captured_at<v_end
    where t.site_id=p_site_id and t.tenant_id=v_tenant and t.active
    group by t.id,t.table_key,t.label,t.camera_id,t.capacity,t.sort_order
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'table_id',p.id,'table_key',p.table_key,'label',p.label,'camera_id',p.camera_id,'capacity',p.capacity,
    'samples',p.samples,'occupied_samples',p.occupied_samples,
    'occupancy_pct',case when p.samples=0 then null else round(100.0*p.occupied_samples/p.samples,1) end,
    'food_present_samples',p.food_samples,'avg_party_when_occupied',p.avg_party_when_occupied,
    'peak_party',p.peak_party,'avg_confidence',p.avg_confidence
  ) order by p.sort_order,p.table_key),'[]'::jsonb) into v_tables from per_table p;

  with ordered as (
    select o.*,lag(o.occupied) over(partition by o.table_id order by o.captured_at) prev_occupied,
      lag(o.captured_at) over(partition by o.table_id order by o.captured_at) prev_at
    from public.restaurant_table_observations o
    where o.site_id=p_site_id and o.tenant_id=v_tenant and o.captured_at>=v_start and o.captured_at<v_end
  ), flagged as (
    select o.*,case when o.occupied is true and (
      coalesce(o.prev_occupied,false)=false or o.prev_at is null or o.captured_at-o.prev_at>interval '20 minutes'
    ) then 1 else 0 end session_start from ordered o
  ), tagged as (
    select f.*,sum(f.session_start) over(partition by f.table_id order by f.captured_at rows unbounded preceding) session_no
    from flagged f
  ), session_rows as (
    select t.table_id,t.session_no,min(t.captured_at) started_at,max(t.captured_at) last_occupied_at,
      min(t.captured_at) filter(where t.food_present is true) first_food_at,max(t.customer_count) peak_party,
      bool_or(t.food_present is true) served,round(avg(t.confidence)::numeric,3) confidence
    from tagged t where t.occupied is true and t.session_no>0 group by t.table_id,t.session_no
  ), named as (
    select s.*,rt.table_key,rt.label,
      extract(epoch from (s.first_food_at-s.started_at))/60.0 time_to_food_min,
      extract(epoch from (s.last_occupied_at-s.started_at))/60.0 observed_dwell_min
    from session_rows s join public.restaurant_tables rt on rt.id=s.table_id
  )
  select jsonb_build_object(
    'count',count(*),'estimated_covers',coalesce(sum(coalesce(n.peak_party,0)),0),
    'served_sessions',count(*) filter(where n.served),
    'avg_observed_time_to_food_minutes',round((avg(n.time_to_food_min) filter(where n.time_to_food_min is not null))::numeric,1),
    'median_observed_time_to_food_minutes',round((percentile_cont(0.5) within group(order by n.time_to_food_min) filter(where n.time_to_food_min is not null))::numeric,1),
    'median_minimum_observed_dwell_minutes',round((percentile_cont(0.5) within group(order by n.observed_dwell_min) filter(where n.observed_dwell_min is not null))::numeric,1),
    'items',coalesce(jsonb_agg(jsonb_build_object(
      'table_key',n.table_key,'label',n.label,'session_no',n.session_no,'started_at',n.started_at,
      'last_occupied_at',n.last_occupied_at,'first_food_at',n.first_food_at,'served',n.served,'peak_party',n.peak_party,
      'observed_time_to_food_minutes',case when n.time_to_food_min is null then null else round(n.time_to_food_min::numeric,1) end,
      'minimum_observed_dwell_minutes',round(n.observed_dwell_min::numeric,1),'confidence',n.confidence
    ) order by n.started_at) filter(where n.table_id is not null),'[]'::jsonb)
  ) into v_sessions from named n;

  return jsonb_build_object(
    'enabled',true,'schema','restaurant-day-v3','service_date',v_date,'timezone',v_site.timezone,
    'window',jsonb_build_object('start',v_start,'end',v_end),
    'hourly',coalesce(v_hourly,'[]'::jsonb),
    'floors',coalesce(v_floors,'[]'::jsonb),
    'tables',coalesce(v_tables,'[]'::jsonb),
    'sessions',coalesce(v_sessions,jsonb_build_object('count',0,'estimated_covers',0,'served_sessions',0,'items','[]'::jsonb)),
    'analytics_quality',public.wl_restaurant_quality_summary(p_site_id,v_start,v_end),
    'data_quality',jsonb_build_object(
      -- 0229: hours the hourly review counted every dining floor stand in for camera-analysis samples
      'camera_observations',case when v_source = 'hourly_review' then v_review_hours else v_observations end,
      'source',v_source,
      'table_observations',v_table_observations,
      'business_analytics_coverage_ratio',v_business_coverage,
      'camera_coverage',coalesce(v_camera_coverage,'[]'::jsonb),
      'has_table_calibration',exists(select 1 from public.restaurant_tables t where t.site_id=p_site_id and t.tenant_id=v_tenant and t.active),
      'measurement_notes',case when v_source = 'hourly_review' then jsonb_build_array(
        'From the hourly review: the most people seen at once on the dining floors in each hour, staff on the floor included.',
        'Each floor''s highest count in the hour is added up, so the site figure can be a little above the true number at one moment.',
        'Occupied tables, covers and time to food need table analysis, which is not set up for this site.')
      else jsonb_build_array(
        'Visible customers are concurrent visible diners, not unique footfall.',
        'Estimated covers sum peak party size across observed table sessions and may be imperfect under occlusion or table movement.',
        'Observed time to food is seated-to-first-food-visible, not POS order-to-serve time.',
        'Minimum observed dwell uses the last occupied observation and can understate the true departure time.',
        'Site-level diner/table totals require a complete same-minute composite across all configured dining-floor cameras.'
      ) end
    )
  );
end $$;
