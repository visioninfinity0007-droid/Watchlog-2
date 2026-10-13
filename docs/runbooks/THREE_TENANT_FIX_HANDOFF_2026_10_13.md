# WatchLog three-tenant corrective handoff — 13 October 2026

This branch contains reviewable changes; it has NOT migrated or deployed production. It is not evidence of field acceptance.

## Changes included
1. Platform owner/admin Activity page: /admin/activity/ — last recorded sign-in, per-tenant users, WatchLog AI prompt/reply history, and report/image recency.
2. Backend migration 0164: wl_platform_activity_summary; SECURITY DEFINER plus platform owner/admin gate. No user can bypass the database gate merely by editing frontend code.
3. Read-only SQL: tools/watchlog_three_tenant_acceptance.sql for three-site evidence, queue state and business/service-day windows.
4. Site LAN/cloud probe: tools/watchlog_field_ingestion_check.ps1, takes recorder LAN IP/port and uses no credentials.

## Current blockers this branch does NOT resolve
- HASCO and Al-Khalid recorder event streams were DOWN in the latest agent reports, with recorder LAN timeouts; Al-Khalid additionally showed HTTPS/TLS request errors. Read-only cloud DB checks cannot repair inaccessible site networking. Physical capture → outbound upload → DB arrival must be field retested.
- Private vision model/provider: thousands of "Signal timed out." reviews and no new successful completion after 29 September. Existing Edge inference timeout cap 110s while provider advertised timeout 300s. Do NOT shorten the timeout blindly. Validate model endpoint / health and sustained throughput on Coolify's private worker first; preserve tenant egress permissions and failed evidence.
- Al-Khalid camera attribution conflict: seven configured canonical cameras vs historical eight physical-camera context. Do not silently repair/reassign incidents/evidence without approved field mapping.
- Last login reflects auth.users.last_sign_in_at; it does not show whether a user is online right now. Historical page views and clickstream do not exist.
- Report analytics still need completed image reviews and truthful LIVE/RECOVERED/UNVERIFIED coverage. Never convert missing evidence into zero activity.

## Claude instructions
1. Read AGENTS.md, then ai-harness/WATCHLOG.md and the appropriate route. Follow _memory/STATE.md when available and compare against current Supabase/GitHub main.
2. Check this PR's diff and current main before considering merge. In portal run npm ci && npm run build. Confirm static /admin/activity/ path and navigation.
3. Audit SQL migration 0164 against schema and migration ledgers. Test normal tenant denied for summary and existing conversation RPC; test only platform_owner/platform_admin can access the new screen; role/tenant data isolation. Do not run migration until owner explicitly approves it.
4. Test admin UI with a signed-in platform owner AFTER separately approved migration and deployment. Verify all three tenants, timestamps in PKT, prompt searches, per-conversation transcript, pagination, and no cross-tenant leakage.
5. For HASCO and Al-Khalid, run the PS1 from the actual site PC (no credentials). Then diagnose local Agent↔NVR path and cloud TLS errors, capture a new real still, verify outbound upload/ack and new site-scoped snapshot row, retest coverage. Do not infer field success from a heartbeat.
6. For vision, inspect deployed Coolify worker/runtime, actual logs and provider. Run a bounded real-image test from a site with egress authorization, prove COMPLETED records and safe lease/retry handling. Fix actual root cause and retest sustained throughput before regenerating reports.
7. Daily report acceptance: Chai Wala 16:00–04:00 service-day, HASCO and Al-Khalid 08:00–19:00 configured weekdays. Validate reviewed image count, source ID/timestamps, correct camera mapping and saved report; never claim normal operation for UNVERIFIED time.
8. Request explicit owner approval separately for migrations, deploys, privacy changes, historical attribution corrections or customer report sends.

## Source facts as checked on 13 October
- Last stored image: Chai Wala 13 Oct 03:25 PKT; HASCO 9 Oct 13:19 PKT; Al-Khalid 8 Oct 18:45 PKT.
- Saved reports: Chai Wala latest 1 Oct; HASCO none; Al-Khalid latest 18 Sep.
- The admin conversation read RPCs already exist: wl_platform_ai_conversations and wl_platform_ai_conversation.
- This branch deliberately makes NO change to those existing functions, tenant permissions, or private vision provider settings.

Final acceptance requires code review, DB auth tests, successful live browser verification, and field evidence, not simply a green CI build.
