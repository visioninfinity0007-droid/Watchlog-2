-- =====================================================================
-- 0175 — After-hours is "verified" only when the whole day was monitored.
--
-- wl_site_day_state (0081) reported after_hours.verified=true with count 0 for a day the site PC
-- was offline (coverage 0%), so reports told the customer "verified: no after-hours activity"
-- for hours nothing watched. Now: 0% coverage -> not asserted (count null); partial coverage ->
-- count of monitored time with verified=false; full coverage -> verified as before.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.wl_site_day_state(p_site_id uuid, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_site sites; v_tz text; v_date date; v_start timestamptz; v_end timestamptz; v_to timestamptz;
  v_ent uuid[]; v_int uuid[]; v_open time; v_close time; v_overnight boolean; v_wdays int[];
  v_quiet int; v_minact int; v_minopen int; v_has_ent boolean; v_working boolean;
  v_ratio numeric; v_first_arrival timestamptz; v_open_at timestamptz; v_close_at timestamptz;
  v_model text; v_conf numeric; v_open_basis text; v_state text; v_after jsonb; v_now timestamptz := now();
begin
  select * into v_site from sites where id = p_site_id;
  if v_site.id is null then raise exception 'no such site' using errcode = '22023'; end if;
  v_tz := v_site.timezone;
  v_date := coalesce(p_date, (v_now at time zone v_tz)::date);
  v_start := (v_date::text||' 00:00:00')::timestamp at time zone v_tz;
  v_end := v_start + interval '1 day';
  v_to := least(v_end, greatest(v_start, v_now));

  select coalesce(entrance_camera_ids,'{}'), coalesce(internal_camera_ids,'{}'),
         open_time, close_time, coalesce(overnight,false), coalesce(working_days,'{1,2,3,4,5}'),
         coalesce(quiet_period_minutes,30), coalesce(min_activity,2), coalesce(min_open_minutes,15)
    into v_ent, v_int, v_open, v_close, v_overnight, v_wdays, v_quiet, v_minact, v_minopen
    from site_business_context where site_id = p_site_id;
  if v_wdays is null then v_wdays := '{1,2,3,4,5}'; end if;
  v_has_ent := coalesce(array_length(v_ent,1),0) > 0;
  -- internal defaults to "every camera that isn't an entrance" when entrances are mapped
  if coalesce(array_length(v_int,1),0) = 0 and v_has_ent then
    select coalesce(array_agg(id),'{}') into v_int from cameras where site_id = p_site_id and not (id = any(v_ent));
  end if;
  v_working := (extract(isodow from (v_start at time zone v_tz))::int = any(v_wdays));

  v_ratio := coalesce((wl_site_coverage_report(p_site_id, v_start, v_to)->>'coverage_ratio')::numeric, 1);

  -- activity SESSIONS (quiet-period-separated) over the relevant camera set; a qualifying
  -- session is genuinely sustained (>= min_activity detections AND >= min_open_minutes long).
  -- Opening = first qualifying session start; closing = last qualifying session end.
  select min(start_at), max(end_at) into v_open_at, v_close_at
    from (
      with base as (
        select ep.started_at, ep.ended_at, ep.detection_count
          from episodes ep
         where ep.site_id = p_site_id and ep.episode_type = 'presence'
           and ep.started_at >= v_start and ep.started_at < v_end
           and (case when v_has_ent then ep.camera_id = any(v_int) else true end)
      ),
      marked as (
        select *, case when extract(epoch from (started_at - lag(ended_at) over (order by started_at)))
                            > v_quiet*60 or lag(ended_at) over (order by started_at) is null then 1 else 0 end ng
          from base
      ),
      grp as (select *, sum(ng) over (order by started_at rows unbounded preceding) g from marked)
      select min(started_at) start_at, max(ended_at) end_at, sum(detection_count) det,
             extract(epoch from (max(ended_at)-min(started_at)))/60.0 dur_min
        from grp group by g
    ) sess
   where det >= v_minact and dur_min >= v_minopen;

  if v_has_ent then
    v_model := 'state_machine';
    select min(started_at) into v_first_arrival from episodes
      where site_id=p_site_id and episode_type='presence' and camera_id = any(v_ent)
        and started_at >= v_start and started_at < v_end;
    if v_open_at is not null and v_first_arrival is not null and v_first_arrival <= v_open_at then
      v_open_basis := 'entrance arrival then sustained internal activity'; v_conf := 0.9;
    elsif v_open_at is not null then
      v_open_basis := 'sustained internal activity (no entrance arrival observed)'; v_conf := 0.7;
    else
      v_open_basis := 'no sustained internal session'; v_conf := 0.4;
    end if;
  else
    v_model := 'fallback_sustained_presence';
    v_open_basis := 'fallback: sustained activity session (entrance cameras not configured)'; v_conf := 0.55;
  end if;
  v_conf := round(v_conf * v_ratio, 2);

  -- open/closed state at report time (quiet period since last activity)
  if v_close_at is null then v_state := 'closed';
  elsif v_date = (v_now at time zone v_tz)::date and v_close_at > v_now - make_interval(mins => v_quiet)
    then v_state := 'open'; v_close_at := null;   -- still open; closing not yet determined
  else v_state := 'closed'; end if;

  -- after-hours truth (item 6): assert only when we actually know the schedule
  if v_open is null then
    v_after := jsonb_build_object('verified', false, 'count', null,
                 'reason', 'business schedule incomplete — after-hours not asserted');
  elsif v_ratio <= 0 then
    -- 0175: nothing was monitored, so there is no after-hours count to report.
    v_after := jsonb_build_object('verified', false, 'count', null,
                 'reason', 'not monitored — after-hours not asserted');
  elsif v_ratio < 1 then
    -- 0175: partial monitoring: the count covers monitored time only, not a verified total.
    v_after := jsonb_build_object('verified', false,
      'count', (select count(*) from episodes ep where ep.site_id=p_site_id
                  and ep.started_at>=v_start and ep.started_at<v_end
                  and not ((extract(isodow from (ep.started_at at time zone v_tz))::int = any(v_wdays))
                           and (case when v_overnight then ((ep.started_at at time zone v_tz)::time >= v_open or (ep.started_at at time zone v_tz)::time < v_close)
                                     else ((ep.started_at at time zone v_tz)::time >= v_open and (ep.started_at at time zone v_tz)::time < v_close) end))),
      'reason', 'monitoring had gaps — count covers monitored time only');
  else
    v_after := jsonb_build_object('verified', true,
      'count', (select count(*) from episodes ep where ep.site_id=p_site_id
                  and ep.started_at>=v_start and ep.started_at<v_end
                  and not ((extract(isodow from (ep.started_at at time zone v_tz))::int = any(v_wdays))
                           and (case when v_overnight then ((ep.started_at at time zone v_tz)::time >= v_open or (ep.started_at at time zone v_tz)::time < v_close)
                                     else ((ep.started_at at time zone v_tz)::time >= v_open and (ep.started_at at time zone v_tz)::time < v_close) end))),
      'reason', null);
  end if;

  return jsonb_build_object(
    'model', v_model,
    'opening_at', to_char(v_open_at at time zone v_tz, 'HH24:MI'),
    'closing_at', to_char(v_close_at at time zone v_tz, 'HH24:MI'),
    'state_at_report', v_state,
    'opening_basis', v_open_basis,
    'confidence', v_conf,
    'low_confidence', v_conf < 0.7,
    'working_day', v_working,
    'after_hours', v_after,
    'notes', (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from (
        select case when v_ratio < 1 then 'monitoring had gaps; opening/closing may fall inside an unobserved window' end x
        union all select case when not v_has_ent then 'entrance cameras not configured — lower-confidence fallback model' end
        union all select case when not v_working then 'non-working day for this site' end
        union all select case when v_open is null then 'business hours not configured' end) z where x is not null));
end $function$;
