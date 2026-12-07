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


## 2026-12-08 saved daily report period comparison

- Migration 0301 adds a read-only authenticated tenant/site-scoped seven- or thirty-calendar-date comparison from existing saved daily report snapshots. Default ends yesterday in the site timezone; explicit future/current dates rejected. Scheduled dates checked against approved operating calendar and actual window finish. Every date retains report ID/revision, missing/provisional/unqualified/reviewed state and allowlisted qualified measurement rows. No raw events/images, no sum of peaks or means, no coverage inferred from report counts. Existing legacy period report remains separate.
- Customer Reports weekly/monthly includes explicit saved-report comparison, date selection, exact values and denominators, link to original report and scope/data validation. Invalid or failed responses clear prior results. No replacement data used in this component. No automatic publishing or delivery.
- Disposable PG17.6 applied 0301; 132/132 WL36 integration checks, including eight new real saved-report period checks. Migration lint 297 files; combined Node 153 passed, one optional skip, zero failures; static production build completed; synthetic Chrome five captures (weekly, missing date, monthly, foreign response rejection, mobile), zero runtime exceptions/unexpected RPCs/horizontal overflow. Evidence G:/Coding projects/Vision Infinity/clients/watchlog/qa/wl-v4-saved-period-20261208/; database fixture stopped.
- Remaining: unify legacy period analytics and PDF/monthly export with governed sources, broader People and goals report composition, live receipt and release acceptance. No actual report or production data changed.


## 2026-12-08 frozen reception register report integration

- Migration 0302 snapshots a counts-only reception-register summary on qualified report creation, including the WL36 explicit release. Five approved categories, recorded/open visit counts, reviewed/incomplete/not-confirmed states. Missing closure is unknown, not zero; no personal details or attendance inference. Completed snapshots preserve the original summary on later payload edits; partial-to-final revision refresh can capture a newly closed register. Existing historical completed reports are not backfilled.
- Portal, print HTML, PDF and WhatsApp use the saved block; validate site/date, status, categories, count consistency, and reviewed/open constraint. Invalid/unconfirmed data shows unknown, without a false zero.
- Disposable PG17.6 0302 applied, visit register end-to-end passed including historical immutability and partial refresh, WL36 integration 134/134, migration lint 298 files. Focused reporting 36/36, Node 156 passed/one optional skip, Next production static pages 56/56. Five Chrome scenarios passed (reviewed zero, incomplete, unknown, wrong site, mobile), zero runtime exceptions/unexpected RPCs/horizontal overflow. Evidence G:/Coding projects/Vision Infinity/clients/watchlog/qa/wl-v4-visit-report-20261208/.
- Limitations: closed register counts are recorded entries, not unique individuals or actual staff attendance. Closure after completed report generation does not silently change that report. Existing report delivery truncation limits apply. No production data or schedule changes.


## 2026-12-08 frozen management-goal report integration

- 0303 captures date-specific approved historical goal revisions effective by the completed operating day's end. The two supported register-closeout metrics use the same completed operating-day selector as management goals; incomplete periods stay collecting, calendar unavailable remains unconfirmed, no retroactive new targets. Closeouts reflect records available at report creation, not necessarily records available at operating-day end. No ticket creation or new automation in report generation.
- Portal, PDF HTML, print HTML and WhatsApp validate and display the same saved goal results, including confirmed zero, below-target, met and collecting. No staff productivity or attendance claims. Saved completed blocks are retained on later edits; partial-to-final refresh is allowed. Existing historical completed reports are not backfilled.
- Disposable PG17.6 applied 0303; management-goals regression and frozen report contract passed, WL36 134/134. Migration lint 299 files. Focused reporting 37/37, Node 159 passed/one optional skip/zero failures, static production build 56/56, Chrome five cases (below, met, collecting, foreign scope, mobile), zero runtime exceptions/unexpected RPCs/horizontal overflow. Evidence G:/Coding projects/Vision Infinity/clients/watchlog/qa/wl-v4-goal-reports-20261208/.
- Remaining: canonical governed period PDF and legacy source reconciliation, additional People/attendance source integrations, commercial lifecycle and external pilot/release gates. No production changes.


## 2026-12-08 governed saved-period printable export

- Seven- and thirty-calendar-date saved report comparison now opens a self-contained printable document for the selected site, with every date, saved revision, report status, exact measurement and denominator, missing days and explicit report-count limitations. Browser Print > Save as PDF; no external network resources, scripts, or live event recomputation. Escaped content, restricted document CSP, no opener and object URL cleanup. Invalid scope cannot produce a printable export.
- Node 160 passed/one optional skip, zero failures; Next production static export completed; five Chrome period scenarios passed, no runtime exceptions, unexpected RPCs or horizontal overflow. Actual Chrome-generated PDF 81,542 bytes and valid PDF header, verified monthly date counts, zero, denominator and all 29 missing dates. Evidence G:/Coding projects/Vision Infinity/clients/watchlog/qa/wl-v4-period-print-20261208/ (audit.json, saved-period-month.html, saved-period-month.pdf).
- Customer-initiated print/PDF only; no scheduled monthly delivery or replacement of legacy raw-detection reporting. No database migration, customer data or production schedule change.
