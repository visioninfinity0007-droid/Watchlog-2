# WatchLog: system architecture

Verified on **26 October 2026** from git (`main` at `225c00d1`), the Coolify API and live HTTP
checks. This is the single current architecture reference. It replaces the system description in
`PROJECT.md` (31 August 2026), which is kept only as history.

**29 October 2026 update:** the database moved from the Supabase cloud project to a self-hosted
Supabase stack on the Coolify box (26 Oct). Sections 2, 3.3, 5 and 8 are updated for that. The
week's changes and the live site map are in `docs/production/CURRENT_LIVE_CONTEXT_2026-10-29.md`.

When this file and the code disagree, the code and the live database win. Update this file in the
same PR as any change to a service, a deployment, the security model or the data flow.

Related, narrower references:

| Topic | File |
|---|---|
| Multi-recorder invariants | `docs/architecture/MULTI_RECORDER_CONTRACT.md` |
| AI layer | `docs/ai/AI_ARCHITECTURE.md`, `ai-harness/WATCHLOG.md` |
| Operational intelligence design (Sep 2026 gap analysis) | `docs/design/OPERATIONAL_INTELLIGENCE_ARCHITECTURE.md` |
| Windows installer release authority | `docs/release/WINDOWS_INSTALLER_SOURCE_OF_TRUTH.md` |
| Live operations handoff (current, 29 Oct 2026) | `docs/production/CURRENT_LIVE_CONTEXT_2026-10-29.md` |
| Live operations handoff (history, 28 Sep 2026) | `docs/production/CURRENT_LIVE_CONTEXT_2026-09-28.md` |
| Deployment, migrations, key rotation | `docs/runbooks/` |

---

## 1. What WatchLog is

A multi-tenant service that connects to the CCTV recorders a business already owns, filters the
noise, verifies the estate is actually recording, and turns activity into evidence-backed reports
(portal, WhatsApp, email).

Three rules shape everything below:

1. **Outbound only.** No port forwarding, no VPN, no inbound route to a site. Recorder credentials
   never leave the building. Video is never streamed to the cloud; only event records, selected
   stills and on-request incident clips are uploaded.
2. **Authorization lives in Postgres.** Every table has RLS with no client policies. All access goes
   through `SECURITY DEFINER` RPCs. No model, worker or UI is the security boundary.
3. **Customers never see internals.** Customer-facing text describes what was seen, when, and how
   certain it is, never how WatchLog works. Enforced by the AI harness and by database triggers.

---

## 2. System map

```
                         CUSTOMER SITE (LAN)                          |     WATCHLOG SERVER (161.97.175.15)
                                                                      |
  Hikvision / Dahua / ONVIF recorders                                 |   Self-hosted Supabase (watchlog-local-*)
        ^  ISAPI / CGI / ONVIF (local only)                           |   supa.watchlog.161.97.175.15.sslip.io
        |                                                             |   - 106 tables, RLS, no client policies
  +-----+------------------------------+        HTTPS, outbound       |   - ~380 wl_* SECURITY DEFINER RPCs
  | WatchLog Site Connector (Windows)  | ---------------------------> |   - pg_cron + pg_net schedules
  | agent service + setup UI           |   enroll, heartbeat, events, |   - Edge Functions:
  | SQLite spool, local filter         |   stills, clips, health,     |       watchlog-ai (customer chat)
  +------------------------------------+   claims commands/updates    |       watchlog-vision-worker
                                                                      |            ^
  OR (no always-on PC):                                               |            | anon / authenticated / service RPCs
  recorder alarm HTTP POST  ------------> push bridge (Coolify) ----> |            |
                                                                      |   Coolify on 161.97.175.15
                                                                      |   - watchlog-portal-git   (static Next.js)
                                                                      |   - watchlog-push-bridge
                                                                      |   - watchlog-report-runner <- pg_cron 02:15/06:15 UTC
                                                                      |   - ChatGPT review connector (MCP)
                                                                      |   - watchlog-billing
                                                                      |   - watchlog-website-git  (WordPress)
                                                                      |   - Evolution API (WhatsApp), n8n
                                                                      |
  Owner / operator browser  ---- static portal ---- supabase-js ----> |   (browser calls Supabase directly)
```

---

## 3. Components

### 3.1 Site Connector (Windows agent): `prototype/agent/`

- **Runtime:** Python 3, frozen with PyInstaller into `watchlog-agent.exe` + `watchlog-setup-ui.exe`,
  installed by NSIS (`prototype/installer/nsis/`) as a Windows service. Version is defined once in
  `wl_version.py` (currently **5.1.0**); a contract test enforces that no other version constant exists.
- **Install and upgrade:** `WatchLog-Setup.exe` for new sites; a separate staged
  `WatchLog-Repair-Upgrade.exe` for enrolled sites (validates the candidate and the recorder before
  replacing files, then requires fresh heartbeat + recorder observation + update polling before
  commit). Signed remote updates are claimed through `wl_agent_claim_update_request`.
- **Enrollment:** one-time code (`enrollment_codes`) consumed by `wl_enroll`, which issues the agent key.
  Secrets are kept locally (`credential_store.py`, `windows_secret.py`), never in Supabase.
- **One agent authority per site, many recorders** (`recorder_registry.py`,
  `multi_recorder_orchestrator.py`, `multi_recorder_fanout.py`). Fencing uses site agent leases
  (`lease_client.py`, `wl_agent_acquire_lease` / `wl_agent_is_fenced_authority`).
- **Recorder drivers:** `agent/drivers/` for Hikvision ISAPI, Dahua CGI, ONVIF (SOAP + WS-Discovery),
  plus a mock. Discovery is bounded across NICs (`discover.py`, `wsdiscovery.py`) after the Build 74
  field failure.
- **What it does on site:**

  | Area | Modules |
  |---|---|
  | Event collection (recorder-native alerts) | `native_event_collector.py`, `native_verification.py`, `recorder_analytics.py` |
  | False-alarm filter (YOLOv8n via onnxruntime, fails open) | `vision.py`, `prototype/models/yolov8n.onnx` |
  | Capability probe (read-only) | `recorder_probe.py`, `vendor_capabilities.py` |
  | Camera, recorder, recording and storage health | `camera_health.py`, `nvr_health.py`, `recording_health.py`, `health_model.py`, `config_drift.py` |
  | Coverage truth (live / recovered / unverified time) | `monitoring_coverage.py`, `recovery.py`, `backfill.py` |
  | Archive recovery from recorder footage (bundled FFmpeg) | `archive_runtime.py`, `hikvision_archive.py`, `dahua_archive.py` |
  | Periodic stills, incident stills and clips | `periodic_stills.py`, `incident_evidence.py` |
  | Remote commands (Site Control) | `site_control.py`, `action_runtime.py` |
  | Outage tolerance | `spool.py` (SQLite) |
  | Support | `support_bundle.py`, `site_status_gui.py` |

### 3.2 Recorder-push bridge (PC-free sites): `prototype/bridge/`

Python stdlib HTTP service. A recorder POSTs its native alarm to the bridge with a per-site push token
(`push_sources`); the bridge parses it (`alarm_parsing.py`) and calls `wl_ingest_push` as a virtual
agent. Still outbound only from the site. No on-site filtering ("lite" path).

### 3.3 Database: self-hosted Supabase on the Coolify box (since 26 Oct 2026)

- **Primary:** `/opt/watchlog-local/stack`, containers `watchlog-local-*`, gateway
  `https://supa.watchlog.161.97.175.15.sslip.io`. Report runner and billing reach Postgres through
  the HAProxy `watchlog-local-dbproxy`.
- **Former cloud project `oyvgubyxmjlijiczjona`:** down since 27 Oct, cron paused, wiped to a
  backup copy; it lacks migrations 0171 to 0179. Do not point anything at it.
- **Migrations through `0180`** are applied on the server; the next free number is `0181`.
  `apply_migrations.py` currently fails closed on the server: the recorded checksums of 0172,
  0173, 0174 and 0177 differ from the files in `main` (applied from earlier branch versions).
  0180 was applied alone (one transaction, checksum recorded). Resolve the four before the next
  bulk apply; do not `--rehash` without comparing the live function bodies first.
- **Camera connection status (0180):** `wl_camera_signal_status` is the one per-camera status
  (working / disconnected / no_camera / not_confirmed / site_offline / not_monitored) behind every
  owner count, Needs attention item and notification; `portal/lib/camera-status.js` reads it.
- **Public API rule (0178, 0179):** server-only `SECURITY DEFINER` functions are granted to
  `service_role` only. Only agent/push RPCs that authenticate inside the body may be granted to
  `anon`.

- **Migrations:** `prototype/supabase/migrations/`, 162 files, `0001` to `0163`. Numbers `0115` and
  `0142` each have two files (historical; do not repeat). Reserved numbers for open branches are in
  `tools/reserved_migrations.json`; `tools/lint_migrations.py` checks them. Every migration applied to
  production is recorded in `public.schema_migrations`.
- **Extensions:** `pg_cron`, `pg_net`, `pgcrypto`.
- **Tables (106), by domain:**

  | Domain | Tables |
  |---|---|
  | Tenancy and access | `tenants`, `sites`, `memberships`, `invitations`, `platform_admins`, `platform_admin_audit`, `platform_support_sessions`, `platform_support_notes`, `site_onboarding`, `site_business_context` |
  | Agents and recorders | `agents`, `enrollment_codes`, `site_agent_leases`, `agent_update_requests`, `site_commands`, `site_managed_actions`, `recorders`, `push_sources`, `cameras`, `camera_topology`, `camera_inventory`, `camera_inventory_transitions`, `camera_config_snapshots` |
  | Capability truth | `recorder_capabilities`, `recorder_capability_sources`, `recorder_field_evidence`, `site_capability_provenance` |
  | Health and coverage | `camera_health(_transitions)`, `nvr_health(_transitions)`, `recorder_health(_transitions)`, `recording_transitions`, `storage_transitions`, `monitoring_coverage`, `recorder_coverage_intervals`, `agent_coverage_gaps`, `agent_unreachable_intervals`, `unverified_intervals`, `recovery_intervals`, `local_monitoring_checkpoints`, `operational_faults` |
  | Events and evidence | `events`, `analytic_events`, `snapshots`, `camera_snapshot_requests`, `camera_snapshot_signals`, `incident_clip_requests`, `incident_clip_chunks`, `archive_scans`, `archive_scan_results`, `evidence_deletion_audit` |
  | Semantic layers | `activities`, `journeys`, `episodes`, `entity_inferences`, `intel_incidents`, `incident_policies`, `monitoring_rules`, `monitoring_rule_versions`, `monitoring_schedules` |
  | Operations | `operations_incidents`, `operations_incident_actions`, `operations_incident_evidence`, `operations_incident_lifecycle_events`, `control_room_layouts` |
  | Vision and visual review | `snapshot_visual_reviews`, `visual_day_summaries`, `vision_worker_status`, `inference_config` |
  | Restaurant vertical | `restaurant_camera_profiles`, `restaurant_tables`, `restaurant_table_observations`, `restaurant_visual_observations`, `restaurant_service_actor_observations`, `restaurant_security_observations` |
  | AI | `ai_providers`, `ai_models`, `ai_modes`, `ai_site_egress_policy`, `ai_conversations`, `ai_messages`, `ai_evidence`, `ai_route_audit`, `ai_usage_events`, `customer_vocabulary_rules` |
  | Reporting and notifications | `report_recipients`, `report_deliveries`, `report_snapshots`, `report_review_feedback`, `report_recommendation_feedback`, `delivery_outbox`, `alert_dispatches`, `notification_reads` |
  | Billing and commercial | `billing_plans`, `billing_customers`, `billing_checkouts`, `billing_webhook_events`, `payment_transactions`, `subscriptions`, `customer_billing_profiles`, `commercial_contracts`, `commercial_invoices`, `commercial_invoice_items`, `commercial_manual_payments` |

- **Security model:**
  - RLS on every table, no policy granting `anon` or `authenticated` direct table access.
  - **Agent and push paths** call `anon`-granted RPCs (`wl_enroll`, `wl_heartbeat`, `wl_ingest_events`,
    `wl_ingest_push`, `wl_sync_recorders`, `wl_sync_cameras`, `wl_agent_claim_*`, `wl_agent_upload_*`,
    ...) that authenticate by agent key or push token **inside the function body**.
  - **Humans** call `wl_portal_*` / `wl_*` RPCs granted to `authenticated` only, scoped by
    `wl_my_tenant()`. Platform admins are a separate table and audit trail.
  - **Workers** (vision, reporting, billing) use service-role-only RPCs.
  - The tenant isolation gate (`prototype/tests/test_tenant_isolation.py`) runs over HTTP against the
    live deployment and is proven to fail if a cross-tenant leak reopens.
  - Cloud-AI permission (full / text-only / local-only) is a per-tenant setting
    (`ai_site_egress_policy`, migrations 0106 and 0140), never switched to clear a backlog.
- **Scheduled jobs (`pg_cron`):** `watchlog-agent-watchdog`, `watchlog-fault-sweep`, `watchlog-retention`
  (per-plan snapshot pruning), `watchlog-evidence-retention`, `watchlog-prune-incident-clips`,
  `watchlog-vision-worker` (every minute, one image per call via `pg_net`, migration 0163).
- **Customer wording at the source:** migration 0141 triggers rewrite internal wording on every
  report or visual-summary save using `customer_vocabulary_rules`, and stamp an internal audit.

### 3.4 Edge Functions: `prototype/supabase/functions/`

- **`watchlog-ai`** (customer chat). Receives the compiled harness brief for the caller's tenant only
  (`harness_brief.generated.ts`). The router (`providers/router.ts`) resolves a mode
  (Instant / Thinking / Hive) to providers stored in the DB (`ollama`, `openai_compat`, `openai`,
  `anthropic`, `gemini`), then applies the site's egress policy **after** resolution so an admin-set
  cloud model can never override a local-only site. Endpoint locality is decided by address, not by
  port. Invalid config fails closed. The floor is a deterministic answer built from verified data.
  Every call writes `ai_route_audit`; the browser never receives the audit.
- **`watchlog-vision-worker`** (cloud vision reviewer). Invoked by `pg_cron`; reviews claimed snapshots
  under the compiled owner-text rules (`harness_rules.generated.ts`).

### 3.5 Private vision worker: `prototype/vision_worker/`

Long-running Python worker designed for a Coolify Docker Compose app: claims snapshot jobs through
service-role RPCs, mirrors JPEGs into a private MinIO bucket (no public port, 30-day lifecycle), runs a
local Ollama multimodal model (default `gemma3:4b`), writes `snapshot_visual_reviews` and
`ai_evidence`, and writes `visual_day_summaries` when a site-day is complete. It refuses to start
without `harness_rules.generated.json`.

**Deployment status (26 Oct 2026):** not deployed as a Coolify application, and no Ollama or MinIO
container runs on `161.97.175.15`. Where the private Ollama endpoint used by the vision pipeline is
hosted is **not verified** in this document.

### 3.6 Reporting: `prototype/reporter/` and `automation/n8n/`

- `watchlog-report-runner` (Coolify) exposes `POST /run/<token>` and calls `daily_report.run()`, the
  single report implementation shared with the operator CLI.
- n8n (`automation/n8n/watchlog-daily-report.json`) triggers it daily at **07:15** and checks delivery.
- Report modules: daily, office (`office_reporting.py`), restaurant/analytics
  (`analytics_reporting.py`, `report_metrics.py`), monthly intelligence with PDF
  (`intelligence_monthly.py`, `intelligence_pdf.py`).
- Channels: WhatsApp through Evolution API (live), email template present. Delivery proof and
  idempotency in `report_deliveries` / `delivery_outbox`.
- Business-day windows come from the database so reports, visual summaries and evidence use the
  same service day (harness non-negotiable 6).

### 3.7 Billing: `prototype/billing/`

`watchlog-billing` (Coolify) hosts the checkout page and a signed webhook receiver. The only path to
paid state is `wl_billing_apply_event()`, which no client role can call. Providers: `mock` (sandbox,
gated by `BILLING_ALLOW_MOCK`, off by default) and `switch` (real gateway, returns 501 until the
provider's signing contract is supplied: client-blocked). Manual contracts and invoices are managed
from the admin portal (`commercial_*` tables).

### 3.8 Customer portal: `portal/`

- Next.js 15 / React 19, `output: "export"`, served by nginx (`portal/Dockerfile`, `nginx.conf`).
  No Node server in production; the browser talks to Supabase with `supabase-js` (`portal/lib/supabase.js`).
- **Owner and operator routes:** `/home`, `/dashboard`, `/executive`, `/incidents`,
  `/incidents/evidence`, `/reports`, `/reports/delivery`, `/analytics`, `/analytics/studio`,
  `/analytics/schedules`, `/ai`, `/site-health`, `/site-control`, `/control-room`,
  `/control-room/advanced`, `/control-room/reports`, `/operations`, `/archive`, `/notifications`,
  `/team`, `/settings`, `/settings/account`, `/setup`, `/onboarding`.
- **Auth routes:** `/login`, `/signup`, `/forgot-password`, `/auth/confirm`, `/auth/reset`, `/invite`,
  `/account-suspended`.
- **Platform admin:** `/admin`, `/admin/tenants`, `/admin/admins`, `/admin/ai`, `/admin/audit`,
  `/admin/billing`, `/admin/contracts`, `/admin/invoices`, `/admin/operations`, `/admin/support`,
  `/admin/feedback`.
- Design source: `03_Design/BRAND_GUIDELINES.md`, `03_Design/DESIGN_STANDARDS.md`, `design-tokens/`.

### 3.9 Marketing site: `deploy/`

WordPress 6 / PHP 8.3 custom theme with MariaDB, Docker Compose (`deploy/wordpress.coolify.yml`).
`tools/check_no_emdash.py` guards public copy.

### 3.10 AI harness: `ai-harness/`

The product rules for every AI (runtime and coding assistants): customer language and vocabulary,
truth and confidence, retention, site types (office, restaurant, warehouse, factory, retail), tenant
context, counting / recognition / incident-clip methods, and a graded capability registry for 47
Dahua and Hikvision models (`device-knowledge/`).

`python prototype/scripts/compile_harness_brief.py` compiles it into:

| Output | Consumer |
|---|---|
| `functions/watchlog-ai/harness_brief.generated.ts` | customer chat |
| `functions/watchlog-vision-worker/harness_rules.generated.ts` | cloud vision reviewer |
| `vision_worker/harness_rules.generated.json` | private vision worker |
| `supabase/sql/customer_vocabulary_seed.generated.sql` | database wording triggers |

Governance tests fail if any output is stale. Active tenants: `ai-harness/tenants/README.md`.

---

## 4. Main data flows

1. **Enroll:** installer + one-time code, then `wl_enroll` issues the agent key; the agent registers
   recorders and cameras (`wl_sync_recorders`, `wl_sync_recorder_cameras`, `wl_sync_cameras`) and
   capabilities (`wl_agent_report_capabilities`).
2. **Monitor:** heartbeat and health (`wl_report_health`, `wl_report_camera_health`); coverage gaps and
   recovery intervals are reported so unmonitored time is never shown as "nothing happened".
3. **Events:** recorder alert, local filter, SQLite spool, then `wl_ingest_events` (deduped on
   `(tenant_id, dedupe_key)`) with stills in `snapshots`. PC-free sites go through the push bridge.
4. **Evidence on request:** the cloud queues still / clip / archive / command requests; the agent claims
   them (`wl_agent_claim_*`) over its outbound connection and uploads results.
5. **Vision:** `pg_cron` calls `watchlog-vision-worker` each minute; reviews land in
   `snapshot_visual_reviews` and roll up into `visual_day_summaries` and vertical observations.
6. **Report:** n8n, report runner, `daily_report`, then WhatsApp; wording is rewritten by the database
   on save.
7. **Ask:** owner asks in the portal, `watchlog-ai` answers from governed RPC facts within the tenant's
   brief and egress policy.

---

## 5. Hosting and deployment

| Coolify resource | Source | Public URL | Status (26 Oct 2026) |
|---|---|---|---|
| `watchlog-portal-git` | `/portal`, Dockerfile | https://watchlog.161.97.175.15.sslip.io | running:healthy |
| `watchlog-push-bridge` | `/prototype/bridge`, Dockerfile | https://watchlog-push.161.97.175.15.sslip.io | running:healthy |
| `watchlog-report-runner` | `/prototype/reporter`, Dockerfile | https://watchlog-report.161.97.175.15.sslip.io | running:healthy |
| `watchlog-billing` | `/prototype/billing`, Dockerfile | https://watchlog-billing.161.97.175.15.sslip.io | running:healthy |
| `watchlog-website-git` | `/deploy`, Docker Compose | https://watchlogsite.161.97.175.15.sslip.io | running:healthy |
| Evolution API, n8n | Coolify services (shared) | internal | running:healthy |
| `watchlog-local-*` (not a Coolify app) | `/opt/watchlog-local/stack`, Docker Compose | https://supa.watchlog.161.97.175.15.sslip.io | primary database since 26 Oct |
| ChatGPT review connector | `/opt/watchlog-local/connector`, Compose + Traefik | https://mcp.watchlog.161.97.175.15.sslip.io/mcp | live since 27 Oct |

- All Coolify resources build from `main` of `Alkalid-security/Watchlog`.
- **No auto-deploy on push:** deploys are triggered from Coolify or its API. Edge Functions and
  migrations are deployed to Supabase separately (`docs/runbooks/DEPLOYMENT.md`,
  `docs/runbooks/DATABASE_MIGRATIONS.md`).
- Public hostnames are still on `sslip.io`; see `docs/runbooks/DOMAIN_CUTOVER.md`.
- Read-only checks: `tools/watchlog_deployment_smoke.py`, `tools/watchlog_production_preflight.py`.

---

## 6. Build, test and release

| Workflow | Trigger | Covers |
|---|---|---|
| `ci.yml` | every push, PRs to `main` | Python suites (238 `prototype/tests/test_*.py`), harness governance, migration lint, secret scan |
| `portal-ci.yml` | PRs touching portal / design / harness core | portal build and contract tests |
| `portal-visual-qa.yml` | portal changes, manual | visual QA screenshots |
| `testlab.yml` | `testlab/` changes | virtual CCTV devices (`testlab/`: Dahua, Hikvision, ONVIF on macvlan) |
| `windows-release.yml` | manual (production flag needs a signing cert), push | Windows exe + installer build |
| `windows-security-gate.yml` | PRs to `main`, manual | installer security checks |

Windows builds also run on the public `visioninfinity0007-droid/Watchlog-2` copy for free runners.
Release authority is `docs/release/WINDOWS_INSTALLER_SOURCE_OF_TRUTH.md` (enforced by
`test_release_version_contract.py`); the field-proven installer baseline is also recorded in
`docs/production/CURRENT_LIVE_CONTEXT_2026-09-28.md`. A build is promoted only after physical
Hikvision and Dahua field acceptance (`docs/runbooks/WINDOWS_RECORDER_FIELD_ACCEPTANCE.md`), not
because packaging is green.

---

## 7. Repository layout

```
ai-harness/        product rules for every AI (see 3.10)
portal/            customer + admin portal (Next.js static export)
prototype/
  agent/           Windows Site Connector
  bridge/          recorder-push bridge
  reporter/        report runner + report modules
  billing/         checkout + signed webhook service
  vision_worker/   private vision worker (Ollama + MinIO)
  supabase/        migrations, Edge Functions, apply/mint helpers
  installer/       NSIS + PowerShell install, service, repair-upgrade
  server/          shared coverage / fault / inventory / reconcile models
  advisor/         site configuration advisor
  sim/, mock_nvr/  Hikvision / Dahua simulators
  models/          yolov8n.onnx
  tests/           Python test suites
  viewer/          retired prototype dashboard (not deployed)
automation/n8n/    daily report schedule
deploy/            WordPress marketing site
testlab/           virtual CCTV lab for installer testing
tools/             release, preflight, smoke, lint, asset and eval tools
docs/              architecture, AI, design, production, runbooks, security, reports
03_Design/, design-tokens/, brand-assets/   brand and design system
```

Deliberately not committed: `_memory/`, `.env` files, keys, build output, `dist-installer/`.

---

## 8. Known gaps (26 Oct 2026)

- Coolify does not redeploy on push.
- Public URLs are on `sslip.io`, not a real domain.
- The private vision worker is not deployed on the Coolify box; the private Ollama host is unverified here.
- The real payment gateway adapter (`switch`) is blocked on the provider's signing contract.
- Email delivery is templated but not confirmed live; the self-hosted auth service has no SMTP, so
  sign-up and password-reset emails do not send (29 Oct).
- Agent remote updates still point at the cloud function `watchlog-update-manifest`, whose source is
  in no repository (29 Oct).
- The agent-update signing key was readable through the public API until 0179 and must be rotated
  (29 Oct).
