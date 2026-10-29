-- =====================================================================
-- 0179 - Close server-only SECURITY DEFINER functions to the public API.
--
-- Audit 2026-10-28: each public function executable by anon was called as anon (in a
-- rolled-back transaction) with real ids. These functions ran with owner rights and
-- returned other tenants' data or performed server jobs for an anonymous caller:
--   * wl_get_update_signing_key returned the PRIVATE agent-update signing key;
--   * billing/outbox writers (wl_billing_apply_event, wl_outbox_*), retention and
--     derive/prune/finalize/sweep jobs ran for anon;
--   * fleet/analytics/health views and site-scoped report helpers returned any
--     tenant's data (wl_fleet, wl_analytics, wl_site_health, wl_get_report_snapshot,
--     coverage/day-state/journeys/people/analytics helpers);
--   * wl_prune_snapshots deleted camera stills, incident/archive writers changed any
--     incident or scan by id, and the update-key store functions accepted a key.
-- None is called by the portal, the site agent, or the push bridge. Their callers are
-- pg_cron (supabase_admin), the report runner and billing service (DB login), edge
-- functions (service_role) and other SECURITY DEFINER functions (owner rights), so
-- those keep working. EXECUTE stays with service_role.
-- =====================================================================

do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public'
       and p.prosecdef
       and p.proname in (
         'wl_get_update_signing_key','wl_create_update_init_guard',
         'wl_billing_apply_event','wl_outbox_enqueue','wl_outbox_claim','wl_outbox_mark',
         'wl_set_report_pdf','wl_set_report_delivery_status','wl_get_report_snapshot',
         'wl_enforce_retention','wl_derive_activities','wl_derive_entity_inferences',
         'wl_derive_episodes','wl_derive_journeys','wl_agent_watchdog_sweep','wl_sweep_faults',
         'wl_reconcile_site_faults','wl_prune_incident_clips','wl_prune_incident_evidence',
         'wl_finalize_stale_incident_stills','wl_finalize_stale_incident_clips',
         'wl_finalize_stale_operations_incidents','wl_finalize_all_stale_operations_incidents',
         'wl_advance_operations_incident_evidence','wl_advance_all_operations_incident_evidence',
         'wl_restaurant_schedule_snapshot_requests','wl_expire_stale_snapshot_requests',
         'wl_promote_incidents','wl_bridge_health_to_incidents','wl_claim_alerts','wl_mark_alert_sent',
         'wl_analytics_bump_site','wl_fleet','wl_analytics','wl_site_health','wl_monthly_rollup',
         'wl_demo_preflight','wl_effective_site_coverage','wl_site_coverage_report',
         'wl_site_coverage_legacy_classes','wl_site_recorder_coverage_facts','wl_site_day_state',
         'wl_site_entity_inferences','wl_site_journeys','wl_people_intelligence_core',
         'wl_daily_analytics','wl_overlay_camera_truth','wl_overlay_recorder_camera_truth',
         -- unguarded writers reached by id, and update-key initialisation
         'wl_prune_snapshots','wl_create_incident_clip_request','wl_create_incident_still_request',
         'wl_end_operations_incident','wl_touch_operations_incident','wl_emit_operations_incident',
         'wl_record_archive_result','wl_set_archive_scan_status','wl_upsert_monitoring_rule',
         'wl_store_update_signing_key','wl_store_update_signing_key_guarded')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
