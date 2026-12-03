-- Preserve completeness metadata from the agent result. Missing metadata remains null.
create or replace function public.wl_site_acceptance_result(
  p_command_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_cmd public.site_commands;
  v_run public.acceptance_runs;
  v_result jsonb;
begin
  select * into v_cmd from public.site_commands where id=p_command_id;
  if v_cmd.id is null then
    return null;
  end if;
  if public.wl_platform_role() is null
     and not public.wl_is_member(v_cmd.tenant_id)
  then
    raise exception 'not authorised' using errcode='42501';
  end if;
  if v_cmd.action <> 'run_full_acceptance_test' then
    raise exception 'not an acceptance test command' using errcode='22023';
  end if;

  select * into v_run from public.acceptance_runs where command_id=p_command_id;
  v_result := case when jsonb_typeof(v_cmd.result_after) = 'object'
                   then v_cmd.result_after else null end;

  return jsonb_build_object(
    'command_id', v_cmd.id,
    'site_id', v_cmd.site_id,
    'recorder_id', v_cmd.recorder_id,
    'all_recorders', lower(coalesce(v_cmd.params->>'all_recorders','')) = 'true',
    'status', case when v_cmd.status = 'queued' and v_cmd.expires_at <= now()
                   then 'expired' else v_cmd.status end,
    'error', v_cmd.error,
    'created_at', v_cmd.created_at,
    'claimed_at', v_cmd.claimed_at,
    'completed_at', v_cmd.completed_at,
    'expires_at', v_cmd.expires_at,
    'recorded', v_run.id is not null,
    'agent_version', coalesce(v_run.agent_version, v_result#>>'{summary,agent,version}'),
    'summary', coalesce(v_run.summary, v_result->'summary'),
    'checks', coalesce(v_run.checks, v_result->'checks'),
    'recorders', v_result->'recorders',
    'truncated', v_result->'truncated',
    'checks_omitted_pass', v_result->'checks_omitted_pass'
  );
end
$function$;

revoke all on function public.wl_site_acceptance_result(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.wl_site_acceptance_result(uuid)
  to authenticated,service_role;
