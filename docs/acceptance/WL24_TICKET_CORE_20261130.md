# WL-24 / WL-27 release checkpoint — 2026-11-30

## Implementation
- Migration 0265 (not applied in production): incident-linked tickets, guarded lifecycle, row locking and revision checks; duplicate incident promotion prevented. Explicit site-scoped operator and supervisor roles, with platform administration kept separate. Staff grant/revoke is audited. Assignment, acknowledgment, progress, submission, rejection, independent verification, closure, reopening, manual escalation, deferral and owner cancellation.
- Retention: an incident expiry does not delete its ticket or history (nullable incident link and immutable original incident ID). Account deletion does not block on ticket actor references; current staff/assignment links are revoked or nulled, and historical actor IDs remain internal until ticket/tenant retention. Explicit site/tenant deletion still cascades tickets/history. This is not tamper-resistant external archival; retention requirements must be confirmed.
- Admin ticket workspace, scoped staff entry after login, customer incident-page status projection, site and state filtering, SLA deadlines, audited actions, history and staff access management. Customer projection excludes assignee identity, internal reasons and staff records.
- Migration 0266: internal recipient-scoped alerts for assignment, urgent creation, resolution submission, manual escalation and SLA breaches; bounded scanner, per-recipient deduplication and rerouting after supervisor assignment changes. Site supervisors first, platform owner fallback. Stale assignment/acknowledgment alerts suppressed and access checked again on read. Alert read is not ticket acknowledgment. Original SLA deadlines remain unchanged on reassignment and reopen; no automatic closure.
- Conditional minute scheduler in pg_cron, pending real production activation check. The existing native NVR push bridge is incoming recorder alarm transport, not outbound device push. No mobile provider or device delivery is implemented or claimed.

## Tests and release gates
- Full migration rehearsal in disposable PG18, synthetic ticket lifecycle, scoped authorization, history, customer projection, alert routing/deduplication and existing review interval/event regressions. No customer data used. A preliminary test instance exceeded its 20-second shutdown timeout; logs and pg_ctl verified clean shutdown after its disk checkpoint. Final rehearsal uses a 60-second shutdown allowance.
- Portal static export and browser fixture cover operator assignment with exact RPC receipt, site switching, scoped staff entry, responsive overflow, internal alert acknowledgment, runtime errors and no production API access. Browser test is synthetic, not actual customer or device acceptance.
- Production release still requires final verified test results, production ledger/backup and role/cron preflight, actual authenticated portal deployment, browser/device acceptance, retention sign-off and recorded rollback. The draft migrations have not been applied to production.
- Remaining WL-24 scope: non-incident ticket sources, evidence attachments, customer-visible resolution notes, configurable SLA policy/routing/teams and full operational acceptance. WL-27: actual outbound push subscriptions/provider, retry/delivery status and device acceptance. No claim of either task being fully completed.

## Previous production connector deployment
PR 237 merged as f024aa99. On 30 Nov 2026, connector-only release deployed with existing compose procedure after matching prior deployed file hashes to dc2076f5. Verified backup, prior image tag, healthy container, exact merged server.py/review_budget.py hashes and successful authenticated site/event queue queries. Portal/reporter unchanged. Backup: /opt/watchlog-local/connector/backup-pre-f024aa99-20261130T082139Z. Rollback image: watchlog-review-connector-rollback:20261130T082139Z.

## Production field diagnosis — 30 Nov 2026 13:45 PKT
Read-only production database transaction, rolled back, with no customer images accessed:
| Site | Latest agent contact (PKT) | Latest received still (PKT) | Latest recorder health | Configured cameras |
|---|---|---|---|---:|
| Al-Khalid | 30 Nov 13:45 | 30 Nov 13:45 | 1 of 1 reachable | 5 |
| HASCO | 30 Nov 13:45 | 30 Nov 13:45 | 1 of 1 reachable | 8 |
| Resource Linked | 30 Nov 12:12 | 30 Nov 12:12 | 2 of 3 reachable; 3 unhealthy workers, 1 critical | 16 |
| Eden College | 30 Nov 10:22 | 27 Nov 18:12 | nvr_unreachable | 32 |
| Chai Wala | 29 Nov 20:38 | 16 Nov 08:36 | nvr_unreachable; 1 critical unhealthy worker | 8 |

Recorder statuses are latest reported observations, not current reachability guarantees. Eden's recent upload success was not proof of camera image ingestion. Field intervention must establish PC power/network, configured recorder reachability and valid authorized authentication, then verify fresh image capture and upload without changing identity or credentials simply to clear a dashboard state. Resource Linked requires per-recorder LAN verification and controlled restart/IP-change acceptance. No physical site changes performed.

The live review connector remains healthy. Scheduled hourly run at 08:14 UTC and :40 event run at 08:41 UTC ended with no_update in about one second, with no new task result. Latest saved hour remains 29 Nov 21:00 UTC. Prompt correctness alone has not restored scheduled execution. Do not mark scheduled operation or 24-hour acceptance complete.
