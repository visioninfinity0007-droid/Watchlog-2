# WL-30 warehouse and Z30 integration checkpoint — 1 December 2026

## Implemented scope
- Vendor-neutral normalized contract for stock movements, receipts, dispatches, loading schedules, adjustments, transactions, order statuses and exceptions. Exact decimal strings, timezone-aware timestamps, opaque source references and immutable revisions.
- Offline fixture adapter and transactional fixture store with scoped idempotency, cursor-cycle rejection, atomic correction history, bounded retry and sanitized failures.
- Migration 0268: audited platform configuration; service-only claim/commit/fail RPCs; exclusive bounded lease; exact scope and checkpoint; immutable normalized revisions; retry and block states; private grants; customer-safe health projection. No raw provider JSON, endpoints or credentials stored.
- Injected server RPC worker: explicit adapter registry, normalized page, exact claim scope and confirmed receipt; ambiguous commit outcome remains unknown.
- Scoped loading reconciliation preserves source and evidence lineage; unavailable sources and insufficient camera coverage remain unknown. Mismatch candidates require human review, not a determination of stock loss or employee performance.

## Local verification
- Offline contract, reconciliation and CI registration: 76 tests passed.
- Standalone disposable PostgreSQL 18 rehearsal: warehouse authorization/lease/atomicity contract passed, review interval 48/48, event review 15/15, clean shutdown.
- Migration 0268 depends on pending ticket migrations 0265–0267 in PR #238 for numbering continuity. Stack this branch on the exact ticket head, run all combined migrations and all four SQL suites. Do not deploy this independently before 0265–0267.

## Open acceptance
The implementation is vendor-neutral and not connected to any live warehouse API or Z30 device. The partner must provide the exact device model/function, documented protocol and API schema, approved access, sandbox or hardware sample, event mapping, business clock, permissions, source completeness guarantees, retention and licensing terms. No vendor behavior is guessed. Production adapter transport, credential vault, scheduler, portal integration, actual site mapping and signed partner acceptance remain open. No production write or hardware contact has occurred.

## Combined release rehearsal — 1 December 2026
Rebased onto the exact ticket branch head 9b33db6a, preserving both CI registrations. Migration lint passed (264 files, 0001..0268). Disposable PostgreSQL 18 combined rehearsal passed all four suites: warehouse persistence/authorization, operations ticket core, review interval 48/48 and event review 15/15. Clean database shutdown verified. No production write performed. Stacked PR must remain dependent on PR #238 until that release is independently accepted.

## 3 December 2026: customer warehouse record source status
- Home and Business Insights now consume the existing customer-scoped wl_my_warehouse_health RPC for warehouse and dark-store profiles only. Loading, empty, unavailable, disabled, initial contact, confirmed contact, retry and blocked states are distinguished. No provider references or credentials are rendered; a successful source contact never asserts record completeness, stock, order or dispatch totals. Refresh is site-scoped and stale responses are discarded.
- Six new presentation model tests, 56-page manual production-mode portal build and targeted synthetic Chrome workflow passed (office exclusion, warehouse Home and Insights, refresh, unavailable/disabled states, dark-store profile, mobile overflow, site scope). No new database migration. Existing 0268 authorization and persistence contract unchanged. Actual provider/Z30 transport and partner field acceptance still open.

## 3 December 2026: scoped platform source management
- Additive 0286 provides platform owner/admin scoped source inventory, disabled-only staging for warehouse/dark-store profiles, and an explicit audited pause for existing enabled sources. Tenant/site mismatch, duplicate staging, nonwarehouse staging, unauthorized actors and repeated pause are rejected. Pause invalidates active leases without deleting normalized records or resetting the previous state or checkpoint. No activation action, credentials, endpoints, provider transport or real site changes.
- PostgreSQL 18 isolated upgrade from 0285 and extended warehouse integration suite passed; clean shutdown verified. Migration lint passed (282 files). Six new model tests passed, as did combined portal Node tests and language contract. Manual Next.js export produced 56 pages with synthetic configuration. Targeted warehouse and full admin Chrome fixtures passed: scoped stage, pause, explicit approval, wrong-scope receipt and blocked further changes after uncertainty. Initial full fixture stopped at billing because it clicked before the authenticated commercial workspace loaded; corrected the fixture wait and full rerun passed. No production compatibility rehearsal, deployment, real vendor acceptance or visual inspection claimed.
