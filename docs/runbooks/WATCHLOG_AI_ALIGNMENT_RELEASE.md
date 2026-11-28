# WatchLog AI alignment - release candidate handoff

## Scope
Candidate based on main 8d4dc997. Migrations 0255-0264 are additive and have not been applied to production as of the latest verified preflight. Existing customer report revisions are preserved. Account B schedules were updated in place to compatibility-aware v2 instructions; all five remain enabled, cadence unchanged. The actual running connector still needs to expose and validate the new tools.

## Local verification
- PostgreSQL 18 fresh database migrations and six focused integration suites, including event/interval/hour claims, stale tokens, camera and tenant scope, missing evidence, weighted interval aggregation, frozen report source parity, publication idempotency and provisional status.
- 76 Python connector/reporter/restaurant tests; five Node metric, registry, restaurant and saved-report suites.
- Next static export: 55 routes, including /admin/review-operations.
- Isolated desktop and mobile browser fixture: multiple sites, unknown telemetry, no runtime exceptions or document overflow. Screenshots under worktrees/qa/review-operations-v2.
- No production footage, credentials or customer data in QA fixtures.

## Master-plan acceptance ledger
| ID | Candidate | Remaining gate |
|---|---|---|
| AI-01 | Event-linked evidence diagnosed; queue selection filters and ranks references | Site capture outage and event-to-frame availability require live repair and recheck |
| AI-02 | Per-reference retrieval status and failure isolation, attributed telemetry | Live JPEG retrieval via updated connector |
| AI-03 | Authorized five-site scope and guarded DB reads | Confirm actual scheduled Account B writes |
| AI-04 | Evidence-aware queue and three-attempt delayed retries | Live backlog and normal-load target |
| AI-05 | Event, quarter-hour, hour claims and publication revision/idempotency guards | Concurrent production worker acceptance; legacy compatibility paths remain |
| AI-06 | Scoped camera/custom metrics/monitoring-rule/restaurant calibration manifest | Tenant-approved calendar conflicts and field readiness |
| AI-07 | Approved business-date resolver and monitoring scope | Verify HASCO calendar and overnight business dates |
| AI-08 | Counts-only prompts and staff projections | Live customer-render checks |
| AI-09 | Persistent quarter-hour sample occupancy, statuses, evidence and leases | Live saves; event verdicts remain separate; additional interval business metrics are not certified |
| AI-10 | Structured hourly occupancy and mandatory active metric value/reason | Live evidence and metrics |
| AI-11 | Per-camera and targeted metric samples; fixed budget; bounded claims | Capacity and high-density sequence validation under actual load |
| AI-12 | Reuse qualified restaurant session reconciliation and manifest; no summing table peaks | Live table-anchor coverage and session evidence validation |
| AI-13 | Non-overlapping weighted interval observations and governed frozen daily measurements | Live source-to-surface reconciliation |
| AI-14 | Provisional/eligible status, revision checks and missing-period wording | Daily compile and delivery receipt |
| AI-15 | Portal, PDF, WhatsApp renderer and Ask WatchLog use frozen numbers and provisional status | Live cross-surface parity, recipient/provider delivery acceptance |
| AI-16 | Operator-only review health page | Real retrieval/write telemetry and operator role acceptance |
| AI-17 | v2 runbook and all five updated scheduled instructions | Verify v2 connector capability activation and scheduled write receipts |
| AI-18 | Synthetic DB, profile, browser and output tests | Actual tenant-by-tenant visual acceptance |
| AI-19 | Candidate release branch | Deployment authorization and approved deployment procedure |
| AI-20 | Acceptance criteria documented | 24 hours of verified production operation and completed reporting cycle |

## Deployment order (authorized operator)
1. Confirm current main and migration ledger. Require clean local/hosted checks or an explicit recorded release decision; verify schema backup and rollback procedures. Do not reapply 0242-0254 or edit historical migrations.
2. Apply exact merged additive migrations in one reviewed transaction, verifying tenant/site counts and ledger. Keep the legacy connector compatible until upgraded.
3. Upgrade the existing WatchLog review connector using its authorized deployment procedure, preserving OAuth data and runtime secrets. Check /health and authenticated tool discovery. Confirm new tools are exposed before scheduling v2 writes.
4. Deploy exact merged edge function, report runner and portal via their established authenticated deployment procedures. Verify running revisions, public smoke, authenticated roles and no unrelated service changes.
5. Check all five sites: actual evidence retrieval, scoped event/interval/hour receipts, missing/partial and closing observations, active metric results, restaurant sample qualification and tenant-specific report parity. Resolve missing acquisition at affected sites; no fabricated zero or full coverage.
6. Observe one complete reporting cycle and at least 24 hours of sustained receipt-backed operation; close only verified items. Do not manually send customer messages or change calendar/calibration without approval.

Deployment access remains a blocker; no attempt to bypass authorization. Do not mark the master plan complete on a successful local build alone.

## Production follow-up ? 28 November 2026 (approximately 12:25 PKT)
- GitHub Actions job annotation explicitly states that the job was not started due to failed account payments or a spending-limit restriction. The runner name and steps are empty; there is no test execution log. PR 227 is mergeable but unstable. Do not bypass the release gate or change billing/branch protection without an explicit release decision.
- Authorized SSH access succeeded. Production portal is running main 8d4dc997; reporter is still running 51572a25. Existing review connector is healthy but only exposes the legacy tools. Production PostgreSQL 17 migration ledger: 251 entries through 0254, nine candidate migrations 0255?0263 pending, zero checksum drift, historical 0236 ledger-only entry retained and independently checksum-verified. No production schema changes performed.
- All five WatchLog scheduled tasks remain enabled with v2 compatibility instructions. No new scheduled v2 write receipt verified.
- Scoped production telemetry: Al-Khalid 158 views in the preceding hour, 121 of 147 recent events with linked views; HASCO 32 views, all 32 recent events linked, intermittent connectivity errors. Eden Agent fresh, 396 recent events and zero linked views; no fresh camera views, last periodic view 27 November 18:12 PKT, recorder health reports nvr_unreachable. Chai Wala 95 expired restaurant requests in the preceding 24 hours and none successfully completed; last recorder health unreachable. Resource Linked no fresh views, Agent stale and last recorder health unreachable; business schedule not configured. These are point-in-time observations, not continuous coverage. Exact physical connectivity causes still require field verification.
- Manual authorized connector acceptance: Al-Khalid 28 November 11:00?12:00 PKT, ten retrieved and inspected views; persisted hourly receipt 1322, independently read back. Reception maximum 5 in available views, both directional metrics null, two views affected by glare/black view, offline gap 11:00?11:22. This is not evidence of scheduled v2 operation.
- Local CI hygiene guard found four unregistered tests. Added all four to the proper workflow jobs, including a last-owner concurrency check only at the end of the disposable integration job. Eleven selected tests passed; migration lint and tracked secret scan passed. Hosted checks remain unexecuted until GitHub billing is restored.
- Field action: verify affected site collectors can reach the configured recorder over their approved LAN, confirm power/network/address and authentication using the authorized site operator, then obtain fresh successful captures and recheck queue processing. Do not change recorder address, credentials, enrollment or approved calendar merely to clear a status.

## Additional validation and corrective audit ? 28 November 2026
- PostgreSQL 17.6 (production image) rehearsal completed in a resource-bounded, network-isolated disposable container with no live data or mounted production volumes. All 259 migration files through 0263 applied with the repository's plain-Postgres compatibility shim; final migration ledger and interval-claim role ACL checks passed. This is a schema/ACL rehearsal, not a live data upgrade or full integration suite on PG17. The failed Windows PG17 initialization was caused by missing postgres.bki; an initial isolated-container startup was corrected and the repeat passed.
- HASCO 11:00?12:00 PKT manual legacy hourly recovery saved receipt 1323 using 14 inspected views across 7 camera views, partial hour monitoring and no staff identity/demographic estimates. Saturday structured schedule and historical context disagree; no after-hours classification or calendar change was made.
- Corrected the compiled incident guide to remove legacy name-recognition directions; projected out named historical seating notes and legacy hourly narrative data for the daily compiler; the legacy write path now drops demographic/identity fields. Fixed same-channel, same-name camera sampling across different recorders by grouping with stable camera ID. Added focused regressions.
- Hosted CI on fe478a93 still not started due to explicit GitHub billing/spending annotation. Release gate remains in effect. No changes to billing, production schema, service deployment, site configuration or branch protection.

## Manual merge and rollout checkpoint ? 28 November 2026
- Operator explicitly authorized a manual merge in place of unavailable hosted CI. PR #227 merged as ecacfbd583ff07d56146a2fba94ef1a9d2677496; tree identical to candidate ea632fef. Local 28 focused regressions, six PostgreSQL suites through 0264 (48/48 governed review checks), migration lint, generated rule check and secret scan passed. Hosted CI was not executed.
- Fresh production schema and affected-table backup verified with SHA256SUMS. Production migration execution was blocked by the execution environment. Read-only recheck confirms 251 ledger entries through 0254, no review_intervals table, legacy connector, portal 8d4dc997 and reporter 51572a25. No deployment or production upgrade claimed. Use the established authorized operator release procedure; do not bypass execution restrictions or replay historical migrations.
- Updated all four hourly/event schedules to accept actual matching legacy image blocks without a v2 status field, and discover recoverable intervals only if the new tool is exposed. Limit the pre-hour customer-request work to two. All five schedules remain enabled, unchanged cadence; v2 writes and post-update persistence not yet verified.

## Approved release continuation ? 28 November 2026

The project operator explicitly approved proceeding without GitHub hosted CI because its billing restriction cannot be resolved, and subsequently approved the production rollout. The approval does not mean that the deployment executed. PRs 227, 228 and 229 are merged; the verified main revision at this preflight is b4c9cdd91956e51bc246bb3c2b4e79e0aa64d214. The additional 0264 recovery contract passed the six isolated integration suites (48/48 contract steps). The explicit queue response correction passed 25 focused tests.

Latest read-only production preflight: 251 migration ledger entries through 0254; migrations 0255 through 0264 remain pending. Portal image f015246d is healthy. Reporter image 51572a25 and the legacy connector remain running; the edge runtime has not been updated. The existing pre-release schema and affected-table backup at /opt/watchlog-local/backups/pre-0255-0264-ea632fef passed SHA256SUMS verification. Recheck the current ledger and backup freshness at the actual deployment boundary. Preserve all historical ledger entries and customer report revisions.

Production migration execution was blocked by the assistant execution environment; approval is no longer the outstanding issue. No migration application receipt has been obtained. Use the authorized operator's normal deployment procedure and the database migration runbook; do not force, rehash, replay historical migrations, modify branch protection, or restart dependent services before their schema prerequisites are verified.

Acceptance remains open: verify the ten migrations and 261 ledger entries, then connector tool discovery and authenticated scope, reporter/portal/edge version alignment, scoped event/interval/hour write receipts, completed business-day publication, cross-surface numerical parity, and at least 24 hours of sustained operation. Field capture restoration and owner-approved calendar/calibration are separate prerequisites; do not invent observations or declare unmonitored sites healthy.
