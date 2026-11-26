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
