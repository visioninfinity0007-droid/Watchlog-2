-- WL-25: selected-site, read-only platform sampling telemetry.
-- Do not broaden the tenant membership gate in 0165 or expose raw runtime details.
-- Validate untrusted agent detail before it crosses the platform read boundary.
create function public.wl_sampling_safe_uint(p_value jsonb)
returns boolean language sql immutable set search_path=pg_catalog as $$
  select case when jsonb_typeof(p_value)='number' and p_value::text ~ '^[0-9]{1,16}$'
    then (p_value::text)::numeric <= 9007199254740991 else false end
$$;
revoke all on function public.wl_sampling_safe_uint(jsonb) from public,anon,authenticated,service_role;

create function public.wl_sampling_safe_window(p_window jsonb)
returns jsonb language plpgsql immutable set search_path=public,pg_temp as $$
declare
  fields constant text[] := array['capture_attempt','capture_bytes','capture_ms_total','capture_ms_max',
    'spooled','returned_to_collector','unavailable','recorder_unavailable','spool_paused',
    'delegated_to_server','optional_identical_omitted','optional_capture_budget_deferred'];
  k text; v jsonb; row_item jsonb; safe_row jsonb; label text;
  safe_rows jsonb := '[]'::jsonb; safe_totals jsonb := '{}'::jsonb;
  n integer; i integer; buckets integer; omitted integer;
begin
  if jsonb_typeof(p_window) is distinct from 'object'
    or p_window->>'schema' is distinct from 'sampling_window_v1'
    or p_window->>'state' is distinct from 'local_only'
    or p_window->'camera_fields' is distinct from to_jsonb(fields)
    or jsonb_typeof(p_window->'cameras') is distinct from 'array'
    or jsonb_typeof(p_window->'totals') is distinct from 'object' then return null; end if;
  foreach k in array array['age_s','duration_s','camera_count','omitted_buckets'] loop
    if not public.wl_sampling_safe_uint(p_window->k) then return null; end if;
  end loop;
  if (p_window->>'age_s')::numeric > 600 or (p_window->>'duration_s')::numeric > 86400
    or (p_window->>'camera_count')::numeric > 257 or (p_window->>'omitted_buckets')::numeric > 257
    then return null; end if;
  buckets := (p_window->>'camera_count')::integer;
  omitted := (p_window->>'omitted_buckets')::integer;
  n := jsonb_array_length(p_window->'cameras');
  if n>6 or buckets<>n+omitted then return null; end if;
  foreach k in array fields || array['recorder_connect_failed'] loop
    v := p_window->'totals'->k;
    if v is not null then
      if not public.wl_sampling_safe_uint(v) then return null; end if;
      safe_totals := safe_totals || jsonb_build_object(k,v);
    end if;
  end loop;
  for row_item in select value from jsonb_array_elements(p_window->'cameras') loop
    if jsonb_typeof(row_item) is distinct from 'array' then return null; end if;
    if jsonb_array_length(row_item)<>13 then return null; end if;
    label := case when jsonb_typeof(row_item->0)='string' and
      (row_item->>0 ~ '^[0-9]{1,10}$' or row_item->>0='_other')
      then row_item->>0 else 'bucket' end;
    safe_row := jsonb_build_array(label);
    for i in 1..12 loop
      if not public.wl_sampling_safe_uint(row_item->i) then return null; end if;
      safe_row := safe_row || jsonb_build_array(row_item->i);
    end loop;
    safe_rows := safe_rows || jsonb_build_array(safe_row);
  end loop;
  return jsonb_build_object('schema','sampling_window_v1','state','local_only',
    'age_s',p_window->'age_s','duration_s',p_window->'duration_s',
    'camera_fields',to_jsonb(fields),'camera_count',buckets,'omitted_buckets',omitted,
    'totals',safe_totals,'cameras',safe_rows);
end $$;
revoke all on function public.wl_sampling_safe_window(jsonb) from public,anon,authenticated,service_role;

create function public.wl_platform_sampling_telemetry(p_tenant_id uuid,p_site_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_rows jsonb;
begin
  perform public.wl_platform_require(array['platform_owner','platform_admin','platform_support']);
  if not exists(select 1 from public.sites where id=p_site_id and tenant_id=p_tenant_id) then
    raise exception 'Site access denied' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.agent_id,x.recorder_id),'[]'::jsonb)
  into v_rows from (
    select r.agent_id,r.recorder_id,r.reported_at,
      case when r.reported_at < now()-interval '180 seconds' then 'stale'
        when r.detail->'sampling'->>'schema' = 'sampling_window_v1'
          and r.detail->'sampling'->>'state' = 'stale' then 'stale'
        when checked.sample is null or r.reported_at>now() then 'unavailable'
        when (checked.sample->>'age_s')::numeric + extract(epoch from now()-r.reported_at)>600 then 'stale'
        else 'local_only' end as state,
      case when r.reported_at >= now()-interval '180 seconds'
        and r.reported_at<=now()
        and (checked.sample->>'age_s')::numeric + extract(epoch from now()-r.reported_at)<=600
        then checked.sample else null end as sampling
    from public.agent_runtime_recorders r
    cross join lateral (select public.wl_sampling_safe_window(r.detail->'sampling') as sample) checked
    where r.site_id=p_site_id and r.tenant_id=p_tenant_id
    order by r.agent_id,r.recorder_id limit 101
  ) x;
  return jsonb_build_object('tenant_id',p_tenant_id,'site_id',p_site_id,
    'server_time',now(),'truncated',jsonb_array_length(v_rows)>100,
    'recorders',case when jsonb_array_length(v_rows)>100 then v_rows-100 else v_rows end);
end $$;
revoke all on function public.wl_platform_sampling_telemetry(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.wl_platform_sampling_telemetry(uuid,uuid) to authenticated;
