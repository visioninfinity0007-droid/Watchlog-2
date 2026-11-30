# WL-24 ticket core release checkpoint — 2026-11-30

## Implemented and tested
- Additive migration 0265: incident-linked internal ticket and append-only history through guarded RPCs.
- Explicit manual promotion of an open or acknowledged incident; candidates rejected. Duplicate create is idempotent.
- Existing platform owner/admin roles only. No new operator privileges, customer writes or automatic incident changes.
- Assignment to eligible platform operators, optimistic revision check and row locking.
- Acknowledgment, start, submit, reject, independent verify, close, reopen, defer, escalate and owner cancellation.
- Configured per-ticket acknowledgment and resolution deadlines; no automatic escalation runner yet.
- Disposable PG18: all 261 migration files applied, ticket lifecycle and authorization regression passed; existing review interval (48/48) and event review (15/15) passed. CI registration checks 4/4. Hosted CI unavailable because of account billing.

## Release gates still open
This is a backend foundation, not a complete operational ticket system. Do not deploy migration 0265 before fresh production ledger/backup checks, review of retention and user-deletion interaction, and a complete release gate. Internal platform admin authority is not a substitute for tenant/site-scoped monitoring staff membership. The next package must add site/team-scoped operator roles, staff coverage, UI, customer-safe projections, ticket evidence/notes, notification outbox and SLA escalation, and non-incident ticket sources. Current history cascades on ticket deletion and is not a tamper-resistant archival record. Verify deletion/retention policy before production use.

## Previous merged release
PR 237 merged as f024aa99. On 30 Nov 2026, connector-only release deployed with the established compose procedure after matching the previous deployed file hashes to dc2076f5. Verified backup, previous image tag, healthy container, exact merged server.py and review_budget.py hashes, and successful authenticated list_sites/list_event_queue after restart. Portal/reporter were not changed. Backup: /opt/watchlog-local/connector/backup-pre-f024aa99-20261130T082139Z. Rollback image: watchlog-review-connector-rollback:20261130T082139Z. This proves the connector release, not scheduled execution or complete reporting coverage.

Post-deployment snapshot: Al-Khalid 5297 stills/24h and 24 missing hours; HASCO 3996 and 24; Resource Linked 2236 and 4; Eden College and Chai Wala zero received stills, coverage unknown. Last saved hourly review for all five sites still 29 Nov 21:00 UTC. The 30 Nov 08:10 UTC scheduled hourly run recorded no_update in under one second despite the corrected saved prompt. Scheduler execution and physical capture restoration remain open.
