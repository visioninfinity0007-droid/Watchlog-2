# Phase 10 / WL36 report truth correction ? 2026-12-08

Base d171266e; isolated reporting worktree to preserve concurrent interpretation engineering.

- Frozen report renderers no longer convert absent, malformed or negative incident/severity and legacy people counts into zero. Explicit recorded zero remains zero. A contradictory zero and nonempty concern list is not a clear state.
- Saved qualitative concern titles and descriptions and operating observations appear in print HTML, PDF HTML and bounded WhatsApp text, without inventing an incident total, camera, timestamp or attendance. HTML escaping retained.
- Frozen numerical measurements with explicit mismatched site metadata are rejected; legacy payloads without site metadata retain compatibility. Invalid measurement collections fail closed.
- Focused tests: 43 passed, including actual PDF bytes, new provisional WL36 payload, unknown versus explicit zero, contradictory zero, qualitative observations, HTML escaping, legacy renderers and delivery contract. Python dependency path is the existing offline QA cache on G:. No external delivery or production mutation.
- Remaining: portal concern-state alignment, full frozen source parity/coverage, consolidated release testing, live pilot and authorized recipient delivery. Separate interpretation worktree has its own 0300 change; integrate without overwriting it.


## Combined candidate acceptance

- Merged interpretation entitlement commit cf74541d into the isolated reporting branch containing c0a3b993, merge 4455056e, with no conflicts. Preserved the separate active worktree. Migration 0300 and existing approved feature controls remain intact.
- The completed-day portal recognizes saved business-measurement or WL36 sources and refuses fallback to unrelated live/legacy figures on invalid scope; explicit top-level and metadata site mismatch rejected. Recorded concerns are separate from verified incident totals; missing or contradictory totals use the same status as HTML/PDF/WhatsApp, confirmed zero remains zero.
- Node regression: 151 passed, 1 optional skip, 0 failed. PG17.6 combined disposable integration 124/124, including real database-generated published receipt parity for both frozen measurements and saved concern/observation text across HTML, PDF HTML and WhatsApp. Commercial entitlement and quote integration passed; 296 migration files linted. Database fixture stopped after run. Evidence G:/Coding projects/Vision Infinity/clients/watchlog/qa/wl-v4-combined-report-pg-20261208/.
- Static portal production export generated; four targeted Chrome browser scenarios passed: unknown incident total and qualified zero, contradictory incident count, invalid scope without fallback or content disclosure, mobile. No runtime exceptions, unexpected RPCs, or horizontal overflow. First browser attempt lacked the site-context fixture; corrected and reran. Evidence G:/Coding projects/Vision Infinity/clients/watchlog/qa/wl-v4-report-truth-20261208/audit.json. Full cross-route visual acceptance remains separate.
- Historical Dec 5 ledger reconciliation for merge 4455056e: 296 candidate files, 261 ledger rows (260 matching, 1 retained historical exception), 36 pending, no checksum drift or missing before applied boundary. This is not a fresh live ledger or deployment authorization. No production mutations, schedule changes, or actual customer delivery. Combined branch ready for release integration review; main merge, fresh backup/restore, authorized production rollout and field acceptance still pending.
