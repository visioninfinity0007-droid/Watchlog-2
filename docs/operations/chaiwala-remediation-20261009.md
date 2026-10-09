# Chai Wala T0 remediation — review-only patch

Status: code branch and pull request proposal only; no merge, deployment, data correction or replay.

## Delivered in this PR

- Chai Wala Home UI correction for available report days, inspectable unknown demand, clear date semantics, and removal of nonfunctional selectors.
- Deterministic restaurant fact eligibility helper (not yet wired into all views).
- Pure 16:00–04:00 service-day helper, with standalone regression tests. **Important: the production vision Edge Function integration is NOT applied in this PR**; integration and deployment require separate review and authorization.
- Read-only vision diagnostics. No production mutation SQL or credential material included.

## Unresolved release blockers

1. Real private vision worker smoke test has not succeeded. Existing connected tools cannot invoke the secret-protected worker. Candidate event 57780 (Floor 1, 8 October) is eligible at preflight, but its current status must be rechecked.
2. Vision provider configured timeout (300s) exceeds Edge request cap (110s); source mismatch suggests an issue but does not establish a runtime cause.
3. Backlog recovery of failed jobs, including attempts at cap, has not been authorized.
4. The full Next.js static export and authenticated production browser QA have not been run.
5. No physical-table-session reconciliation or complete restaurant daily metrics have been implemented.

## Acceptance gates

Run local Node.js 22+ tests with:
`node --test tests/fact-contract.test.mjs tests/frontend-contract.test.mjs tests/service-day.test.mjs`

Then a full `portal/` production build, authenticated Chai Wala interaction tests, and a single-event authorized private-model smoke test. No report publication, tenant egress change, retry reset, schema migration, merge or production deployment without subsequent approval.
