# WL-31 / WL-34 / WL-35 industry profile checkpoint — 1 December 2026

## Implemented
- Added separate dark_store, security_company and site_association business profiles with independent camera roles, guided business discovery, area labels, customer view peak measurements and report focus. Existing profiles and their data remain unchanged.
- Expanded business-context type acceptance in customer and platform configuration, approved discovery and site-neutral period RPC. Aligned backend camera-purpose validation with existing Setup vocabulary and new explicit purposes. No camera mapping is inferred from a name; no migration reclassifies existing sites or enables rules.
- Generated the semantic catalogue and customer-safe policy from nine industry source files (141 metric entries). New supported view peaks describe the maximum people seen at once in one configured camera view. Missing measurements remain unknown; do not aggregate overlapping views or treat samples as continuous occupancy.
- Queue length, duration, calibrated entrance counts, checkout readiness, shelf exceptions, order handover, stock reconciliation, guard-post occupancy rate, uniform/equipment criteria and association incident categories require specific configuration, evidence and field acceptance. No automatic disciplinary action, identity tracking, theft inference, individual attendance, productivity or stock estimation.
- Site association scope is authorized common areas only. The eight-camera proposal is not a live deployment.

## Local verification
- 18 existing Python site-profile/CI contract tests passed; Node measurement suite passed all ten profiles/fallback cases, including confirmed zero, absent measurements, overlapping views and wrong roles.
- Migration lint passed: 265 files, 0001..0269.
- Disposable PG18 combined migration and five SQL suites executed: extended profile configuration, warehouse integration, ticket core, interval review (48/48), event review (15/15). New contract checks customer and platform configuration, approved discovery, tenant isolation, purpose validation, period schema and no automatic monitoring-rule creation.
- Release stack: PR #238 (0265–0267), PR #241 (0268), then this branch (0269). None of the new migrations applied to production here.

## Outstanding
- The new profiles are configuration and reporting foundations, not dedicated full retail, dark-store, security or association products. Calibrated metrics, authoritative vendor integration, dedicated exception workflow and reviewer-approved evidence-to-ticket linking still need implementation and field verification.
- Review routine field metrics need explicit site-specific enabled definitions, valid scope and test receipts. No live site configuration changed. Complete browser workflow acceptance, customer approval, production-compatible rehearsal, backup, deployment and 24-hour acceptance remain release gates.

The production-mode portal build completed successfully using synthetic endpoint settings and the lockfile-identical existing dependency directory: Next.js 15.5.24, all 56 static pages generated. No browser or production acceptance claimed. The catalogue now has 141 entries; the existing versioned 124-metric measurement contract test passes unchanged, but new specialized measurement contracts are not yet implemented.
