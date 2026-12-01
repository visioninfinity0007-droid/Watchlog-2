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
