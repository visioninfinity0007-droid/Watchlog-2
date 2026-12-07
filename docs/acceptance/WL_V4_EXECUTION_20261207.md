# WatchLog V4 execution checkpoint - 2026-12-07

## Scope and evidence

Baseline: 06d354e50dd290490bdd5b438fb7770e8859c19f, freshly fetched origin/main; local main clean, ahead/behind 0/0. Work is isolated in fix/wl-v4-portal-ci-coverage-20261207. Existing worktrees were inventoried and not modified. The December 5 meeting and the December 7 aligned backlog are requirements, not release evidence. The original WL-01 through WL-36 and WL-D05-01 through WL-D05-10 remain the governing task IDs; this checkpoint does not close them.

Open PRs #241, #243, #244, #245 and #246 have fetched branch heads already reachable from baseline main. Do not merge them again solely because their GitHub state is open. Other open branches require individual diff/ancestry and ownership reconciliation.

## Completed independent release repair

The consolidated portal CI command referenced seven portal model files at incorrect root paths. It omitted other existing root and portal model tests. Replace the enumerated commands with both complete *.test.mjs suites, preserving the governed industry measurement command and production build gate. Four stale regression assertions were reconciled with the accepted dashboard redesign: distinct occupancy key, one occupancy section, staff summary in shared content plus rail instead of redundant phone panel, and truthful People seen by area heading. Runtime files are unchanged. Assertions for evidence scope, zero/unknown, category selection and customer wording remain intact.

Baseline root Node run: 77 tests, 72 pass, 4 fail, 1 optional JSX parser skip. Corrected combined root/portal/WL36 run: 134 tests, 133 pass, 0 fail, 1 optional parser skip (mandatory production build is the parser gate). WL36 wrappers report 25 reducer assertions. Nine Python portal contract scripts exited 0; four governed industry/restaurant Node suites passed. No production records or migrations were written.

## Status register

| IDs / priority | Requirement | Status and evidence | Remaining |
| --- | --- | --- | --- |
| INFRA-07 / P0; WL-09 / P1 | Consolidated portal regression gate | LOCALLY_VERIFIED: corrected test suite; this branch | Hosted CI, full release acceptance |
| INFRA-01/02/03 / P0 | Recovery, ledger and versions | IN_PROGRESS; prior backup runbook records synthetic PG17.6 restore and historical 25 pending migrations; not a fresh production ledger | Actual target, fresh ledger, approved backup/restore, exact-schema migration rehearsal and runtime identifiers |
| WL-01/02/13/21/25/26/29 | Capture, recorder, installer and capacity | IN_PROGRESS; prior source and isolated tests retained | Field restart/IP-change and installer rollout; capture recovery; representative 300-camera benchmark |
| WL-03/04/05/07/22/36 / P0-P2; D05 interpretation/reporting | Governed capture to interpretation to output | MERGED foundations, production cutover not verified; fresh connector returns five scoped sites, three with recent evidence, 72 listed missing evidence-backed hours | Receipt-backed scheduling, bounded recovery, live pilot, canonical output and parity |
| WL-09 and D05 dashboard/People changes | Analytics-first experience, daily reporting | MERGED redesign foundation; locally verified regression checks | Current authenticated production UI and complete revised workflow acceptance |
| WL-14/15 and D05 pricing/entitlements | Commercial activation | MERGED provisional planning calculator, not approved checkout | Canonical entitlement scope and backend enforcement; commercial rules/payment approval |
| WL-24/27/28 | Goals, tickets, escalation, monitoring | MERGED ticket/notification/monitoring foundations | Goals integration, recipient and roster approval, live authorized acceptance |
| WL-06/08/10 | Reports and delivery | IN_PROGRESS; previous candidate evidence retained | Report parity, daily/monthly reconciliation, authorized real delivery receipt |
| WL-11/12/16/17/30/31/32/34/35 | Specialist integrations | MERGED contracts/profile foundations where evidenced | Vendor specifications, credentials and pilot feasibility; remaining independent integration work |
| WL-18/19/20/33 | Security, retention and feasibility | IN_PROGRESS; evidence remains limited | Retention/legal policy, security and licensing review, field acceptance |
| WL-23 | Pilot pipeline | IN_PROGRESS | Owner-approved pilot roster and adoption evidence |

The schedule audit found all five configured routines enabled, last recorded executions no_update, and latest published results dated December 3-4. This is not proof of successful write-back on December 7. The current hourly prompt still reads images; the three event schedules do not provide a dedicated fourth quarter trigger. Existing bounded hourly recovery is not equivalent to complete quarter coverage. No automation changes were made; shadow rollout and verified receipts are prerequisites for coordinated cutover.

Latest hosted main run 47506965325 reported failure with no executed job steps; historical repository documentation attributes hosted CI blockage to billing. The exact current failure reason has not been independently confirmed. Do not bypass branch protection.

## Release boundary

No production activation, database migration, customer-data mutation, notification, or deployment occurred. Full phase 0 reconciliation, complete acceptance, field dependencies and deployment are outstanding. No task is PRODUCTION_VERIFIED on the basis of this checkpoint.
## 2026-12-07 continuation: release and Home management priorities

- Candidate base de38da92; isolated branch retained. Main still 06d354e5 at fresh remote verification. PR #274 open; branch protection API reports protected=false. Hosted CI could not start due to account billing; no admin bypass requested.
- All 285 migration files passed lint (historical warnings retained). Offline comparison of the saved December 5 production ledger to the candidate: 260 matched, 25 pending (0265-0289), one documented historical exception, zero checksum drift or missing-before-boundary rows. This is not a fresh live export or deployment authorization.
- 26/26 release hygiene tests and 70/70 focused backend, ledger, POS and warehouse tests passed. Nine portal Python contract scripts passed. Combined root/portal/WL36 Node: 137 accounted for, 136 passed, 1 optional parser skip, zero failed. Mandatory Next production-mode build passed, exporting 56 pages.
- WL-D05-02 / WL-09: move the existing urgent/attention list directly after the lead, before analytics. Surface current-site customer-confirmed priorities and success criteria (bounded previews with a profile link), explicitly not measured goal results. Draft, malformed, stale or foreign-site context does not display a priority or falsely prompt setup. Existing evidence, metrics, and alert logic retained. This is not a configurable numeric goal/action engine.
- Targeted Chrome static-export acceptance with synthetic RPC responses, six industry dashboards (office, school, restaurant, retail, factory, warehouse), mobile confirmed/unconfirmed/mismatched scope. Nine captures, no runtime exceptions, no horizontal overflow, no unconfigured RPCs (platform authorization explicitly denied). Evidence on G: in qa/wl-v4-management-priorities-20261207. Targeted suite selectable by WL_PRIORITIES_ONLY=1; full existing suite remains default. No production customer records used.
- Read-only SSH attempt to documented production host failed public-key authentication with the available default identity. Actual runtime, current ledger, recovery and deployment evidence remain unverified. No production data, configuration, schedule, migrations or running service changed.
- Remaining: numeric goals and entitlement backend enforcement, full revised People workflow, complete consolidated release acceptance and safe production activation. No production closure assigned to the above tasks.

## 2026-12-07 continuation: per-camera commercial entitlement foundation (Phase 3)

- Migration 0290 adds a platform-owner-only commercial grant and enrollment RPC, tenant-scoped customer read RPC, effective dates, revocation, documented purchase/override source, and existing platform audit history. All direct table privileges and internal helper execution are revoked for client roles.
- Managed site enrollment is explicit, requires reconciliation of enabled legacy rules, and cannot be toggled by a tenant. No actual contract is assumed. Legacy sites remain unchanged until explicitly reconciled; core health is unaffected.
- Database rule trigger protects both RPC and direct configuration writes. Recorder configuration excludes inactive grants and uses a stable JSON-safe effective-state token so expiry changes config without constant reloads. Recorder event ingestion requires a currently authorized feature and a grant covering the event timestamp. Existing recorder authorization and deduplication preserved.
- Full fresh local PostgreSQL 17.6 migration rehearsal: 286/286 executed. New rolled-back integration test passed (platform role separation, cross-tenant denial, input validation, enrollment reconciliation, direct/RPC rule activation, customer read, dated token, expiry/revocation, independent camera grants, ingestion/deduplication). Existing config-governance suite passed, multi-recorder camera routing 24/24, CI coverage tests 4/4. New test included in mandatory CI. Fixture and migration logs in qa/wl-v4-entitlement-20261207 on G:.
- Phase 3/WL-14/15 remains PARTIAL. The implemented gate covers the existing monitoring-rule feature key catalog and recorder analytics paths, not every review, industry metric, report or external integration. Remaining: customer/platform UI and purchase reconciliation, package/bulk activation, new-tenant enrollment workflow, mapping higher-level feature catalog to review/output enforcement, commercial approval and live acceptance. A delayed event outside the current grant interval is conservatively rejected; explicit historical grant reconciliation remains open. Do not enroll a live tenant before review of these limitations.
- No production migrations, entitlement grants, enrollment, customer data mutations, release or deployment authorized by this synthetic checkpoint.
