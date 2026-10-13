-- 0164 - Read-only platform customer activity summary
-- Authenticated platform_owner/platform_admin only. No clickstream is recorded.
-- Must be applied through the governed migration process after explicit approval.
CREATE OR REPLACE FUNCTION public.wl_platform_activity_summary(p_tenant_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text := public.wl_platform_require(ARRAY['platform_owner','platform_admin']);
  v_tenants jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.tenant_name), '[]'::jsonb)
    INTO v_tenants
    FROM (
      SELECT t.id AS tenant_id,t.name AS tenant_name,
        (SELECT count(*) FROM public.memberships m WHERE m.tenant_id=t.id) AS member_count,
        (SELECT max(u.last_sign_in_at) FROM public.memberships m JOIN auth.users u ON u.id=m.user_id WHERE m.tenant_id=t.id) AS last_successful_sign_in_at,
        (SELECT coalesce(jsonb_agg(jsonb_build_object(
          'user_id',u.id,'email',u.email,'role',m.role,'last_successful_sign_in_at',u.last_sign_in_at)
          ORDER BY u.last_sign_in_at DESC NULLS LAST), '[]'::jsonb)
          FROM public.memberships m JOIN auth.users u ON u.id=m.user_id WHERE m.tenant_id=t.id) AS members,
        (SELECT count(*) FROM public.ai_conversations c WHERE c.tenant_id=t.id) AS conversation_count,
        (SELECT count(*) FROM public.ai_messages msg WHERE msg.tenant_id=t.id AND msg.role='user') AS prompt_count,
        (SELECT max(msg.created_at) FROM public.ai_messages msg WHERE msg.tenant_id=t.id AND msg.role='user') AS last_prompt_at,
        (SELECT max(msg.created_at) FROM public.ai_messages msg WHERE msg.tenant_id=t.id AND msg.role='assistant') AS last_assistant_message_at,
        (SELECT max(sn.captured_at) FROM public.snapshots sn WHERE sn.tenant_id=t.id) AS last_stored_image_at,
        (SELECT max(r.report_date) FROM public.report_snapshots r WHERE r.tenant_id=t.id) AS last_saved_report_date,
        (SELECT max(a.last_seen_at) FROM public.agents a WHERE a.tenant_id=t.id) AS last_agent_contact_at
      FROM public.tenants t
      WHERE p_tenant_id IS NULL OR t.id=p_tenant_id
    ) q;
  RETURN jsonb_build_object('role',v_role,'tenants',v_tenants);
END;
$function$;
REVOKE ALL ON FUNCTION public.wl_platform_activity_summary(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.wl_platform_activity_summary(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.wl_platform_activity_summary(uuid) TO authenticated;
