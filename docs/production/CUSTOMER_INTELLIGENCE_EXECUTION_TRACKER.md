# WatchLog customer intelligence implementation — candidate tracker

Base: main 15b078aa (PR #222); isolated worktree feat/customer-intelligence-v2.
Release state: NOT APPROVED FOR PRODUCTION. Do not deploy this portal before 0243 is present and validated. No production mutation, test tenant deletion, or main merge was performed.

## Phase tracker

| Phase / requirement | Status | Evidence / outstanding acceptance |
|---|---|---|
| Current repo and audit review | Partial | Main verified, previous 56 captures and three planning documents located; source reviewed against earlier audit. Full page-by-page live re-audit remains. |
| P0 measurement truth | Candidate tested | 0243 separates per-view simultaneous count from identities; explicit zero vs unknown, duplicate and ambiguous mappings, directional custom counts. Legacy report/AI calculations not migrated. |
| Canonical metric registry | Inventory generated | 124 policy entries with source prerequisites, definitions where available, explicit unresolved fields. Full calculation, unit, calibration, coverage and placement approval remains. |
| Business-day windows | Partial | Reuses canonical business-day resolver; overnight ordering via UTC slots, bounded 7/30 configured days. Current schedule only, no historical schedule versions, school holidays, exceptional days or multiple shifts. Partial-hour boundaries excluded. |
| Office | Partial | Reception/workspace/meeting-room view peaks and trends. Attendance, visitor and room dwell require separate validation/integration. |
| School | Partial | Gate/classroom/common-area view peaks, existing directional custom counts where confirmed. No student identification. Teacher attendance requires authorized source. |
| Restaurant | Partial | Dining/kitchen/service-area view peaks and trends. Old combined totals no longer headline Insights. Reconciled session, utilization, service time, multi-site table map and pilot de-hardcoding remain. Existing historical reports and pilot navigation retained. |
| Retail | Partial | Sales-floor/product/checkout area view peaks; actual traffic, queue duration and POS integration remain. |
| Factory | Partial | Production/packing/dispatch area view peaks; shift calendar, quiet periods, validated PPE and machine/ERP integrations remain. |
| Warehouse | Partial | Receiving/loading/dispatch area view peaks; gate vehicle counts, dwell and complete journeys, WMS integration remain. |
| Clinic/other | Partial | General area observations only. No dedicated clinic policy, medical data or identity processing added. |
| People | Partial | UI distinguishes staff observed recently and presence spans from productivity/time worked; other historical report/AI semantics and permissions require audit. No new recognition. |
| Overview/Insights | Candidate | Shared view-specific daily and period UI with profile roles and explicit unavailable measurements. Existing legacy period calculation code retained for other consumers; full cleanup and redesign remain. |
| Navigation | Partial | Mobile direct Insights entry; final grouped desktop/mobile navigation and route compatibility audit remain. |
| Onboarding | Existing prior work, not complete | Adaptive AI context refinement, calibration and reporting preferences still need live testing and integration. |
| Safety/security | Partial | Empty reviewed items not an all-clear. Remaining workflows require complete visual and functional audit. |
| Reports | Pending | Canonical figures must be propagated through report generation, saved historical versions, actual delivery records and PDF. |
| Ask WatchLog | Pending | Use governed metric values with site/period validation; current report/AI consistency not verified. |
| My System/settings | Pending | Consolidation and access audit. |
| CRM/integrations | Pending | Authenticated idempotent sync only after confirming available integration and permissions; no outreach. |
| Test tenant cleanup | BLOCKED | Authorized server/database verification unavailable. No deletions. Must verify exact tenant IDs, exclusive dependencies, secure backup, rollback and preserved real Chai Wala. |
| Production migration/deployment | BLOCKED | No verified production ledger, authenticated live database or CI gate. Prior 0242 state unknown. Test 0243 in authorized staging/full schema first. |

## Candidate source

- prototype/supabase/migrations/0243_room_occupancy_truth.sql (additive, read-only RPCs; old RPCs unchanged)
- portal/app/owner/room-occupancy.js, industry-measurements.mjs, industry-period.js
- portal/app/home/customer-workspace.js, portal/app/analytics/page.js
- portal/app/people/customer-workspace.js, portal/app/owner/staff-today.js
- portal/app/shell.js
- docs/production/CUSTOMER_METRIC_REGISTRY.v1.json

## Validation

- Temporary isolated PostgreSQL 18 fixture: passed daily and 7-day window cases, known zero, missing/invalid counts, ambiguous camera mapping, duplicate custom entries, non-additive gauges, tenant rejection and anonymous denial. Minimal schema and test auth guard: this does not verify production permissions or full schema.
- Next.js static build: passed, 54 pages. Existing language/design-system checks corrected without weakening assertions.
- Node metric tests: all six profiles and general fallback passed.
- Browser fixture: see separate audit JSON and screenshots; no production data or credentials.
- Before release: full schema/staging regression, historical schedule/versioning and permissions audit, reporting + AI reconciliation, all industry and onboarding workflow tests, CI green, backup/rollback and authenticated live audit.

## Rollback / ordering

No production schema changed. The new portal depends on migration 0243. Apply only via reviewed migration ledger after verifying all predecessors and full staging tests. If the candidate is deployed in the future, roll back the dependent portal first; the additive read RPCs can remain unused or be revoked after dependency review. Do not drop historic tables, reports or customer records. Never deploy the browser test build (example URL and fixture key).

## Follow-up implementation and verification — 26 November 2026

This section supersedes the earlier tracker status where it conflicts. Release is still blocked.

- First candidate commit `6bb92a06` is confirmed on origin/feat/customer-intelligence-v2. Main remains separate.
- Shared navigation groups business intelligence, system management and settings, with scoped site links and mobile access. Setup uses approved business profile instead of duplicating questions; stale site responses are rejected.
- Discovery adds industry-specific guided questions, optional provider personalization of category/topic without transmitting raw answers, saved-answer summary, resume, review and explicit approval. Live provider and authenticated production workflow are not certified.
- Restaurant Home/Insights/AI now use qualified physical-table reconciliation RPC results and session denominators. The pilot-only dashboard link was removed; older saved reports are preserved. Unqualified live combined occupancy totals are withheld. Reports share the per-view occupancy module and separate people from vehicle episodes. Full generator/PDF/delivery reconciliation remains open.
- School shows separately confirmed gate entry/exit movements without calling them unique people. All six industries plus general fallback share per-view peak and historical widgets. No new person identification, payroll estimates, sales estimates or calibrated queue/production metrics are invented.
- Registry has 124 policy entries, 26 mapped source contracts, and explicit availability, prerequisites and release gates. Unmapped entries and validation requirements are not complete.
- Production database access was restored for read-only inventory and rollback-only full-schema tests. Ledger contains 0241 but not 0242 or 0243. Four actual site contexts accepted 0243 in a rollback-only transaction. Historical November 20 check matched 140 confirmed view-hours across three genuine sites (24 + 20 + 96), exactly matching eligible source rows. November 25 had no eligible view counts. No persistent migration, fixture records or other production writes were retained.
- Five genuine tenants and six genuine sites, 85 configured cameras. Real Chai Wala has eight configured cameras and was explicitly excluded from test cleanup. Five authorized test IDs matched inventory; no shared memberships, stored snapshots or AI attachments found. Deletion remains blocked because staging dependencies and recoverable backup scope could not be fully verified. No tenant was deleted and no cleanup backup is certified.
- 14 regression suites, six industry metric tests plus general fallback, restaurant qualification tests and migration lint passed (239 files; existing historical warnings). Earlier isolated browser audit: 15 screenshots, no runtime errors. Final static compile produced all 54 pages; first export encountered an environmental Windows file lock; a clean retry succeeded. Final expanded browser verification must be recorded separately.
- Remaining master acceptance criteria: all-page/role live audit; full metric definitions and calibration; historical business calendars/holidays/shifts; external source integrations (POS/HR/ERP/WMS); authorized CRM sync; complete report generator/PDF/delivery and provider runtime verification; full CI, backup/rollback and production release. Do not label the master prompt complete until these gates are satisfied.

Final expanded isolated browser audit: 23 screenshots, 0 runtime exceptions and 0 page-width overflows. Passed all six industry Overview/Insights routes, Clinic/Other fallback, school directional movements, qualified restaurant covers, discovery draft save/reload/review/approval, setup handoff, grouped navigation, unknown/zero and mobile checks. Inspected restaurant, school, discovery-review and mobile captures visually. Fixture output: worktrees/qa/customer-intelligence-v2-release-fixture/audit.json and PNG files. Provider response and RPCs are mocked for this browser fixture; live report generation, production roles, other routes and delivery are not certified. Final 54-page fixture export succeeded with the correct test environment.

## 27 November — operating calendars and report transport

- 0244 introduces approved, effective-dated site calendars, split operating shifts, overnight intervals, breaks and exceptional dates. New occupancy reads honor those calendars and skip closed days; unconfigured historical days retain explicitly limited legacy semantics. Settings provides an owner/admin editor, with viewer read-only behavior. Existing historical report payloads are untouched.
- 0245 exposes bounded site-scoped transport records without destination, provider identifier or raw error. Provider acceptance, recorded send, paused, failed, pending and superseded outcomes are distinct. The runner uses the existing frozen snapshot/outbox for both configured channels, rechecks authorization before claims, avoids legacy accepted duplicates, scopes --site drains and aggregates enabled endpoint outcomes. Provider acceptance is not recipient receipt; provider-side deduplication is not guaranteed. Concurrent recipient changes after a claim cannot retroactively recall an in-flight send.
- Existing report generation, legacy business-date selection and historical/AI date reconciliation have not all migrated to the new calendar. Those remain release requirements. No live transport sends were performed in testing.
- Final verification: 54-page isolated static build, 14 targeted regression suites, migration lint (241 files), complete disposable PostgreSQL occupancy/calendar/transport fixture (including shutdown), browser fixture 29 captures, no JS exceptions or page-width overflow; production rollback-only schema test of 0242–0245 passed on four actual site contexts, with 32 transport records found at Al-Khalid. Transaction rolled back. No persistent production migrations.
- Test cleanup: current database has 11 tenants (including Resource Linked, which is not a cleanup target). The five verified target IDs have 160 live test report snapshots and other scoped rows plus matching historical staging copies. No memberships shared with retained tenants; no storage object tables or scoped AI attachments were found. No deletion yet: recoverable backup and scoped rollback rehearsal still required. Preserve global authentication identities and audit history; never delete the genuine Chai Wala or newly observed tenant.
- Release remains blocked by unresolved master acceptance criteria and CI. Deploy compatible migrations before portal and reporter; rollback dependent app versions first and preserve additive tables and history.

## 28 November - completed business date checkpoint

- 0246 establishes one bounded completed business-date selector, respects effective schedules and closed days, and provides a service-role-only scheduled report date list. Portal report/insight reads and AI stop silently substituting calendar yesterday when the business date fails to resolve. The report runner selects completed dates and isolates failures by site. Existing historical report payloads are preserved.
- Report renderers no longer label mixed observation totals as people, time worked or an all-clear; missing evidence remains unknown. Verified fresh: isolated PostgreSQL occupancy/calendar/delivery/completed-date fixture passed and shut down, all 38 intelligence renderer tests passed with isolated reporter requirements, report pipeline 16/16, AI-first and customer language contracts passed. PDF engine reports a nonfatal unsupported CSS border-collapse property; visual verification remains required.
- Fetched current origin/main 15b078aa. Companion metric and CRM candidates discovered and need consolidated regression, real-schema rollback and live acceptance. No persistent migration or production deployment. Test cleanup still blocked: latest attempted backup is an incomplete 2.7 GB .partial dump with no verified restore. No deletion authorized without verified backup.

## 28 November - consolidated metrics, CRM and calendar monitoring

- Combined the companion CRM and registry/restaurant branches. Registry v2 validates all 124 policy identities/statuses and required contract fields; availability remains gated by real site evidence. 0248 CRM is opt-in, owner-only and revision-checked; sender remains disabled by default. 0249 uses separate qualifying cover/session day denominators and approved calendar windows. Historical report data is unchanged; full report-generator parity remains a release gate.
- 0247 adds calendar-scoped monitoring, excludes closed days and breaks, clips elapsed intervals, distinguishes wall-time and camera-time, withholds mixed/unknown aggregates. Ask WatchLog uses approved completed dates for monitoring; evidence retrieval fails closed for unavailable dates and split intervals until multi-window evidence retrieval is validated. Legacy saved reports and other historical period calculations still need reconciliation. Local branch scan found no existing 0247 file; verify production ledger before applying any migration.
- First consolidated pass: all 15 targeted regression suites, 124 registry contracts, 21 restaurant projection/parity assertions, six CRM sender tests, all disposable SQL fixtures, and a 54-page static export passed. Browser fixture captured 31 views, zero runtime exceptions and zero horizontal overflow. Visual inspection identified wasted chart space and unknown camera status; fixed and rebuilt all 54 pages. Second browser pass again captured 31 views with zero runtime exceptions and overflow; verified CRM pending/withdrawal, viewer gating, restaurant cover denominator, compact unknown charts and mobile camera status. Inspected corrected restaurant, mobile and CRM screenshots. Final SQL fixture passed split-window, camera-time, unknown/mixed, overnight, holiday and tenant-scope checks; cluster stopped. Migration lint passed 245 files (historical warnings remain); AI TypeScript syntax parsed with Node type stripping, not a Deno runtime check.
- Evidence path: worktrees/qa/customer-intelligence-v2-consolidated-fixture/audit.json and 31 PNGs. All browser and SQL fixture data is isolated; no production data or credentials were used. Do not deploy the fixture export.
- Remaining release gates: current real-schema validation for 0246-0249, complete all-page desktop/tablet/mobile/role and live audit, frozen report and AI parity, full CI, authenticated production tests, approved external integrations/calibration, verified recoverable backup and scoped deletion rehearsal. No production writes, CRM sends, tenant deletions or main merge performed. The prior backup remained incomplete; do not treat it as recoverable. Candidate work is not production approval.

### 2026-11-28 — frozen business report parity and CI diagnosis
- Added candidate migration 0250 to freeze governed business measurements and their confirmed denominators in newly generated reports. Existing completed historical snapshots remain unchanged. Restaurant reports now call the calendar-aware v2 RPCs; new saved reports, HTML/PDF/WhatsApp renderers and the saved-report AI fallback consume stored measurements rather than live recomputation. WhatsApp is intentionally bounded to eight measurement lines. Full live provider and legacy-report parity remains unverified.
- Local verification: 39 report renderer tests, 16 report-pipeline checks, 36 restaurant-report checks, AI syntax and harness contracts, customer language contract, migration lint (246 files), full disposable PostgreSQL fixture including 0250, and the 54-page fixture-credential portal build passed. Expanded browser fixture: 32 captures, zero runtime exceptions and horizontal overflow; saved business report screenshot inspected. Fixture audit is not an authenticated production audit.
- GitHub Actions for e09cf781: all four workflows failed before running any steps. Backend and Windows check annotations explicitly state recent account payments failed or the spending limit must be increased. Organization/account administrator must resolve billing and rerun required workflows. No CI gate waived.
- Release remains blocked: production-schema rollback rehearsal for 0246–0250, authenticated live all-category/role audit, real delivery/provider/CRM verification, applicable field calibration, verified backup and tenant cleanup, and passing CI. No production deployment, tenant deletion, or merge to main performed in this batch.

## Local CI continuation — 2026-11-28
- GitHub-hosted checks could not start because of the account billing/spending limit. Ran native workflow checks on the authorized Windows PC, with a detached baseline checkout, isolated Python dependencies, fixture credentials and separate ProgramData. No billing or branch protection settings changed.
- Corrected missing CI test coverage, room-count truth semantics, duplicate Insights occupancy, legacy demographic requests, staff observation wording and edge type declarations. All 18 original portal contract suites passed; four new measurement/registry/restaurant suites passed and are wired as an additional CI step. All 41 tests in the four initially failing portal suites and all 20 hygiene/CRM/review-budget tests passed. Deno type-check and 41 edge tests passed. Static export built 54 pages.
- Full disposable PostgreSQL 18 schema rehearsal applied all 246 migrations. Six of eight targeted full-schema integration suites passed: report snapshot, delivery, reporting truth, catch-up, site-period and viewer tenant scope. Two remain failed: legacy staff-name aggregate exposure and multi-recorder reporting coverage returning unknown where the test expects a number. Disposable cluster stopped. No production database access or mutation during this CI run.
- Native backend workflow diagnostics on ff176339 found a recorder enrollment latency assertion failure (0.704s against 0.5s); other steps still being evaluated. No assertion was disabled. GitHub-hosted CI, Linux/Windows-only checks that require unavailable runners, and complete production acceptance remain unverified. Initial browser attempt had a CDP timeout under concurrent load; retry evidence is stored with other local CI logs.
- Evidence directory: worktrees/qa/local-ci-ff176339. Release remains blocked; no main merge or production deployment authorized by these results.
