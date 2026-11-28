# WatchLog AI alignment - release candidate handoff

## Scope
Candidate based on main 8d4dc997. Migrations 0255-0263 are additive and have not been applied to production. Existing customer report revisions are preserved. Account B schedules were updated in place to compatibility-aware v2 instructions; all five remain enabled, cadence unchanged. The actual running connector still needs to expose and validate the new tools.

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
