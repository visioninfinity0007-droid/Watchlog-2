# WatchLog three-tenant corrective handoff — 13 October 2026

This branch contains reviewable changes; it has NOT migrated or deployed production. It is not evidence of field acceptance.

## Changes included
1. Platform owner/admin Activity page: /admin/activity/ — last recorded sign-in, per-tenant users, WatchLog AI prompt/reply history, and report/image recency.
2. Backend migration 0169: wl_platform_activity_summary; SECURITY DEFINER plus platform owner/admin gate. No user can bypass the database gate merely by editing frontend code.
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
3. Audit SQL migration 0169 against schema and migration ledgers. Test normal tenant denied for summary and existing conversation RPC; test only platform_owner/platform_admin can access the new screen; role/tenant data isolation. Do not run migration until owner explicitly approves it.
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

## Claude verification — 13 October (read-only against production; nothing applied or deployed)

**Migration number.** The branch's `0164` collided with production: `0164_recording_storage_truth`
(and 0159, 0160, 0165-0168) were applied on 7-8 October from `release/5.1.2`, which is not on
main. Renumbered to **`0169_platform_activity_summary`**; 0159, 0160 and 0164-0168 are reserved
in `tools/reserved_migrations.json` (migration lint failed on main without them).

**Database permissions (local Postgres, full migration chain):** `e2e_platform_activity_summary_pg.py`
14/14 — platform_owner and platform_admin read every tenant; platform_support, a tenant owner, a
signed-in user with no role and anon are refused (42501); counts and member lists never cross
tenants; an empty tenant and a never-signed-in user report nothing (no invented activity).
Existing `wl_platform_ai_conversation(s)` also allow platform_support (unchanged here; a privacy
decision for the owner).

**GitHub Actions.** Every job on this PR has zero steps: "The job was not started because recent
account payments have failed or your spending limit needs to be increased" (Alkalid-security
billing). No test ran on GitHub; results above and below are local runs of the same jobs.

**Private vision (proven from the Ollama server log).** Production frame prompts are 7.3k-8.1k
tokens against gemma3:4b's 4096-token context: Ollama logs `truncating input prompt limit=4096
prompt=7273 keep=4`, so the reviewer instructions are cut away. Two edge invocations overlap every
~1m53s on a CPU-only, Parallel:1 server, both are aborted at 1m49s (HTTP 500), and nothing has
completed since 29 September (6,794 "Signal timed out."). Uncontended frames historically took
20-40 s. Fix in `watchlog-vision-worker`: frame-only bounded context (`frame_prompt.ts`; report-time
definitions are no longer sent with each frame), `num_ctx` 5120, `num_predict` 600, `keep_alive`
30m, and one frame at a time on the private model (no claim while another lease is live).
Not yet proven in production: needs the approved edge-function deploy, then a bounded run.
A clean on-server benchmark was not possible while the production cron keeps the model busy.

**HASCO and Al-Khalid images.** Both 5.1.3 Agents heartbeat but report `event_stream down`,
`nvr_reachable false`, "timed out - no reply at all (wrong address, different network, or a
firewall)" since 9 October (HASCO: last frame 08:23 UTC, five minutes after the 5.1.3 Repair;
Al-Khalid: since the PC's 9 October start), plus intermittent cloud TLS/connection resets.
`tools/watchlog_field_ingestion_check.ps1` now reads the recorder address the Agent uses, tests
the recorder ports, lists the PC's adapters/subnets/gateway and route, and reports PC clock skew
(a TLS cause) and recent Agent log errors.

**Reports.** Saved reports are written only when the vision worker finishes a day
(`maybeFinalizeDay`), so all three tenants are blocked behind vision; HASCO/Al-Khalid also need
images. Last completed day 12 Oct: Chai Wala 1,015 images / 0 reviewed; HASCO and Al-Khalid 0 images.

**Pre-existing main test failures (not caused by this PR).** `test_reports_preview_truth` and
`test_tenant_reporting_governance` were stale against main's own changes and are aligned here.
`test_restaurant_reports_contract` still fails 3/36: main's 6 October report rework (fa9235e9,
340f56b5) removed "Served table sessions", "Median observed time to food", "Analytics coverage"
and the `chaiwala_restaurant_ops_v1` layout check. Those labels guard report honesty; the owner
must confirm whether the removal was intended before the contract is changed.
