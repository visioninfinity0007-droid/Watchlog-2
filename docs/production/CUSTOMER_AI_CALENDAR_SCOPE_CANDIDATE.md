# Customer AI calendar scope and Overview truth — candidate follow-up

Base: customer-intelligence-v2 at 695d5574227352f3897d92888d18a92bfea36e6f (draft PR 223).
Status: isolated candidate; NOT approved for production.

## Corrections
- Ask WatchLog selects completed business dates through wl_my_business_dates_v2 and accepts only the matching site, ordered unique completed dates, and configured schedule.
- Each monitoring result must match the requested site/date and have a numeric known ratio in the declared camera-time or wall-time unit. Average only verified daily ratios with a common basis; preserve fractional percentages, confirmed zero and unknown separately; expose selected and verified day denominators.
- Daily fallback does not fabricate a zero attention count. It does not present two calendar days as an isolated overnight interval.
- Business-period questions no longer attach a single day's report or raw legacy calendar-date rollup as a period total. Legacy APIs remain available; explicit calendar-date requests carry a limitation. Reliable canonical incident/operational period comparisons still require further validation.
- People date selection follows the selected named/completed date and explicitly identifies the legacy site-local calendar-date sighting basis. No claim of worked time or continuous presence. Explicit this/last month ranges use actual calendar months. A contiguous calendar span cannot substitute for a set of selected business dates.
- Overview tracks a successfully loaded attention list independently. Unavailable attention is not an all-clear. Historical report coverage is visibly scoped; current monitoring status uses only current coverage.

## Evidence
- Executed the new calendar_scope.mjs and customer_ai_calendar_scope_test.mjs in Node 22.16.0: 29 assertions passed. Verified exact Git blob hashes f3bb3a12f863e71cae8773b5aeb1ece23a1d5dd6 and ac942d2befdd390250226c458c00359b84da287a.
- Executed three month-boundary assertions using the exact people_intent.ts blob fffa4f6c1074f7c90699afa710f54bc1786d14a4 under Node 22 TypeScript stripping; passed.
- Added CI execution of calendar assertions to the existing edge job and a negative-state browser fixture for failed attention plus 100% historical report coverage. The new full edge typecheck, portal build, and browser matrix have NOT been run.
- Desktop Commander started an isolated per-migration coverage ACL retest of 695d5574, with a longer timeout. PC stopped returning results before the receipt; both subsequent remote requests timed out. Do not claim that test passed. Original historical known intermediate 0153/0154 ACL exposure exclusions are not changed.
- Hosted PR 223 CI remains failed/unstable; no billing or protection changes. Browser extension session unavailable. No changes to live database, deletion, external provider, CRM activation, deployment or main.

## Next acceptance
Fetch this companion branch when the PC reconnects. Verify exact diff, run Deno typecheck and existing tests, run portal build, browser matrix and local contract suites, fix any findings before combining with PR 223. Recheck the isolated ACL run receipt and complete production gates. Preserve the existing test-tenant backup; no retry of blocked deletion operation. Do not certify unavailable measurements or external integrations.
