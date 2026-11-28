# WatchLog AI review release — production rollout and acceptance tracker

Release: main `3b291d72` (PRs #227–#230), follow-ups `dc2076f5` (PR #231) and `5904e4a9` (PR #232).
Rollout: 28 November 2026. Times are PKT (UTC+5) unless marked UTC. Hosted GitHub CI did **not** run
(billing restriction); every result here is from local test runs or live production checks.

## 1. Status at a glance

| Area | Status |
|---|---|
| Migrations 0255–0264 | **Applied** 09:30:52–09:31:00 UTC; ledger 261; rehearsed on a restored copy first |
| Review connector | **Deployed** `dc2076f5`; 18 required tools exposed; ChatGPT tool list refreshed 09:39 UTC |
| Edge functions | **Deployed** `watchlog-ai` and `watchlog-vision-worker` from `3b291d72` (unchanged since) |
| Report runner | **Deployed** `dc2076f5` via Coolify (10:15 UTC) |
| Portal and admin workspace | **Deployed** `5904e4a9` (review-operations headline fix), verified live |
| ChatGPT routines | v2.1 on all five tasks; manual run saved receipts 1326–1329; cause found: shared task thread. All five recreated with a new chat per run on 29 Nov 00:10–00:38 PKT; first hourly and event runs saved for all five sites (section 7) |
| 24 h sustained operation, reporting cycle | **Open**: observation restarted 29 Nov 00:10 PKT, when scheduled runs first worked; first v2 daily compile due 29 Nov 06:30 PKT |

## 2. Commits and pull requests
- Before this rollout: #227 `ecacfbd5`, #228 `f015246d`, #229 `b4c9cdd9`, #230 `3b291d72`.
- PR #231 (merge `dc2076f5`), all found during the rollout:
  - `f6c54646` connector: Hikvision snapshots end `FFD9` + 1–4 NUL bytes; `get_stills` rejected every
    Hikvision view (HASCO 0 of 6 in the first live claim). Trailing NULs are trimmed; truncated JPEGs are
    still refused. After deploy the same six HASCO views returned `available`.
  - `6d352fb3` reporter: the shipped PDF (`render_pdf_html`, xhtml2pdf) lacked the provisional status line
    that HTML, WhatsApp, the portal and Ask show.
  - `9c5ee1bd` test: governance assertion still expected the old "Yesterday" tab label.
- This PR: routines v2.1 runbook and this tracker.

## 3. Migration ledger
- Before: 251 entries through `0254_historical_report_staff_projection.sql`; runner `--status` 250 applied,
  10 pending, **0 drift**. `0236_agent_update_channel.sql` is ledger-only (no file on main); the runner
  ignores it and it is still recorded. 0242–0254 were not replayed; nothing was rehashed or forced.
- Applied with `prototype/supabase/apply_migrations.py` (fail-closed, normalized checksums) from a git
  bundle of `3b291d72`, in a throwaway container on the database network.
- After: **261 entries**, last `0264_review_interval_recovery.sql`, 0236 present.
- Post-checks: tenants 11, sites 12, reports 346, cameras 176 (unchanged); all 23 new or replaced functions
  present; `review_event_claims`, `review_frame_hourly`, `review_hour_claims`, `review_intervals` have RLS on
  and owner-only grants; no `wl_review_*` function executable by `anon`; `authenticated` only on
  `wl_review_request_create` and `wl_review_self_enrolment` (intended); `wl_generate_daily_report` revoked from
  `authenticated`, kept for `service_role` (the runner is its only caller); `wl_platform_review_operations`
  works for a platform admin and refuses a customer account ("Platform operator access required").
  PostgREST schema cache reloaded.

## 4. Backup and rollback verification
- Existing `/opt/watchlog-local/backups/pre-0255-0264-ea632fef`: SHA256SUMS OK.
- Fresh full backup `/opt/watchlog-local/backups/pre-0255-0264-full-20261128T090705Z`: roles (no passwords),
  full custom-format dump 6.1 GB, ledger and counts before; SHA256SUMS OK; 142 public tables.
- **Restore proven**: the dump was restored into an isolated, internal-network copy of
  `supabase/postgres:17.6.1.136` (public schema). Counts matched production. The only 22 restore errors were
  foreign keys to `auth.users`, whose schema was deliberately not restored.
- **Rehearsal**: 0255–0264 applied to that copy in 13 s with identical post-checks before production.
- Rollback paths: database `pg_restore` of `postgres.dump`, or re-apply previous function definitions (new
  tables are additive); connector `app.bak-pre-3b291d72-20261128T093144Z`, `app.bak-pre-dc2076f5-20261128T100656Z`
  and `connector-data.bak-pre-*.tgz` (OAuth store); edge functions
  `/opt/watchlog-local/backups/functions-pre-3b291d72-20261128T093551Z`; runner: redeploy `51572a25` in Coolify.

## 5. Deployed versions (read from running containers)
| Component | Running |
|---|---|
| PostgreSQL | 17.6 (`supabase/postgres:17.6.1.136`) |
| Review connector | files from `dc2076f5`, healthy, `/health` 200, unauthenticated `/mcp` 401 |
| Edge runtime | `supabase/edge-runtime:v1.76.2`; `watchlog-ai` boots and answers `not_authenticated` without a user session; live-only `watchlog-update-manifest` (unmerged PR #218) left untouched |
| Report runner | `jrnhfklw01a27mz9xm145fz2:dc2076f5a1b3e0aed696b571f7a7b1aa784377a0`, public 200 |
| Portal | `u10fp0bsvkwjmj8kpty5zk40:5904e4a9…`, `/admin/review-operations` headline shows 74% |
| Push bridge, billing | `8e934b27` (not part of this release) |

The saved Coolify API token was revoked (401); the runner was deployed from the Coolify UI by the operator's
signed-in session. Store a new token in the AKSS portal `.env` for API deploys.

## 6. Connector capability verification
Run inside the running container as the restricted `watchlog_reviewer` database role:
- 26 tools exposed; all 18 required present.
- Scope: `list_sites` returns exactly Al-Khalid, Chai Wala Chota Bukhari, Eden College, HASCO Head Office and
  Resource Linked; the demo tenant is out of scope.
- Queue envelopes: `list_request_queue` `{ok:true,count:0,sites:0}`; `list_event_queue` `{ok:true,count:3}`;
  `list_requests(site)` `{ok:true,count:0,requests:[]}`.
- `get_rules` returns `business_calendar` (business-day-v2), `analytics_manifest`, `custom_metrics`; Resource
  Linked returns `source: unconfigured, state: unknown` (no invented hours).
- `get_pending_events` reports `offered_without_evidence` and `selected_without_evidence` (Eden 10 of 10 at the
  time, matching its capture outage).
- Negative cases: malformed and out-of-scope site IDs → "unknown or not permitted site"; nonexistent site →
  "unknown site"; unknown frame IDs → `status: unavailable` with no image.

## 7. Scheduled routines and receipts
Before: the routines called the connector 300–450 times a day but saved almost nothing (hourly reviews 49 on
20 Nov, 0 on 25–27 Nov). After the v2 connector went live, the v2.0 runs listed every tool as available and
still saved nothing ("Account B's identity was not independently verified"; "image content returned but not
visually inspected").

Change: all five task instructions replaced with v2.1 (`docs/runbooks/CHATGPT_REVIEW_ROUTINES_V2.md`);
schedules unchanged (hourly :10, events :25/:40/:55, daily 06:30).

First receipts (28 Nov, production database):
- Hourly 14:00–15:00 PKT: receipts 1326 Chai Wala (unavailable), 1327 Eden (unavailable, both metrics null with
  reasons), 1328 Resource Linked (unavailable), 1329 HASCO (8 camera occupancy rows from 16 inspected views).
  Al-Khalid's claim was refused because the scheduled 15:10 run still held it (duplicate protection).
- Quarter-hour: 14:15–14:30 saved as unavailable for Chai Wala, Eden, Resource Linked; Resource Linked
  26 Nov 17:15 recovered as partial with 3 camera observations.
- Events: 16 claims completed (Al-Khalid 15, HASCO 1), event reviews saved.
- Retrieval telemetry: HASCO 23 available / 0 unavailable after the fix (6 unavailable before it);
  Al-Khalid 14 / 0; Eden 12 / 0 (26 Nov recovery); Resource Linked 5 / 13.
- Open: several quarter-hour claims stayed `pending` and expired without a save; they are retried with bounded
  attempts. Watch the completion rate over the 24-hour window.
- Correction (16:20–16:30 PKT): the first v2.1 edit had inserted the new text in front of the old v2.0 text
  instead of replacing it (stored lengths 8,645 / 6,459 / 4,367 characters), so scheduled runs between 15:20
  and 16:20 still followed the old instructions and stopped early (the 16:10 hourly made 2 calls; "Run now"
  had used the new text and saved four hours). All five tasks were cleared and re-saved with v2.1 only and
  re-read from the editor: hourly 2,653, each event task 2,528, daily 2,146 characters, no v2.0 text.
- **Open blocker (17:17 PKT):** scheduled runs still stop after about two connector calls even with the clean
  v2.1 text (16:45 event run, 17:10 hourly run: no claims, no saves), while a manual "Run now" of the same
  hourly task saved four site-hours within minutes. The connector, tools and database accept the work; the
  remaining fault is in how the scheduled ChatGPT runs execute. Next steps: read the 17:10 run's own output in
  ChatGPT (the stop reason was not visible because the browser window was minimized), and if the long task
  threads are the cause, recreate the five tasks with the same v2.1 text and schedules in fresh threads
  (operator approval needed). Until then, scheduled hourly, quarter-hour and event receipts are not proven.
- **Diagnosis (22:00–22:30 PKT):**
  - The run outputs (21:09, 22:09 hourly) give no stop reason: each reads `list_sites`, then writes a report
    in the previous run's layout ("backlog increased from 27 to 29") with every site "Pending".
  - Connector access log: every scheduled run since the 10:11 UTC connector deploy made 1–6 tool calls; the manual
    "Run now" at 10:19–10:24 UTC made about 65 calls and saved four site-hours.
  - Not a plan limit: Usage showed the 5-hour limit 100% left and the weekly limit 85% left (Plus).
  - Not response size: `list_sites` is about 3 KB and Al-Khalid's busiest hour about 50 KB before sampling.
  - Saved hourly reviews: about 45 a day on 10–20 Nov (old account), 0–8 a day from 21 Nov, when the tasks moved
    to Account B. Every Account B task is set to "Same chat for every run" (locked; cannot be changed on an
    existing task), GPT-6 Sol, Medium effort.
  - Model test: hourly switched to GPT-6.2 Sol / High for the 22:09 run; it still made one call and saved
    nothing, so the model is not the cause. Reverted to GPT-6 Sol / Medium.
  - Remaining explanation: the shared task thread. Every run sees a week of earlier "incomplete" reports in the
    same chat and repeats that pattern instead of working. A task created now starts a new thread; this needs
    operator approval before creating or replacing tasks.
  - Al-Khalid's hour claims (13:00, 14:00 UTC) were granted and never saved; claims expire, so nothing is
    locked.
  - The old hourly task's 23:10 run (unchanged settings) made 17 calls and saved 3 of 5 sites (1330 Al-Khalid
    partial, its first save; 1331 Chai Wala; 1332 Eden): scheduled runs in the shared thread are unreliable,
    not always empty.
- **Fresh-thread test (operator-approved, 23:20 PKT):** Plus allows five active tasks, so the old "WatchLog
  Hourly Review" was paused (not deleted) and "WatchLog Hourly Review (new chat)" created: same v2.1 text
  (2,653 characters), Custom hourly at minute 10, Asia/Karachi, GPT-6 Sol / Medium, **"Start each run in new
  chat" on** (this switch exists only when creating a task; existing tasks show "Same chat for every run",
  locked).
- **Result, first scheduled run (29 Nov 00:10 PKT, hour 23:00–00:00):** about 165 connector calls; all five
  sites saved: 1333 Al-Khalid (partial, 15 views, 3 occupancy rows), 1334 Chai Wala, 1335 Eden, 1337 Resource
  Linked (unavailable, honestly worded), 1336 HASCO (complete, 24 views, 8 occupancy rows); two quarter-hour
  intervals recovered (partial). Conclusion: the shared task thread was the cause.
- **All five recreated (operator-approved, 00:27–00:38 PKT 29 Nov):** "WatchLog Event Review :25 / :40 / :55
  (new chat)" (Custom hourly at minute 25 / 40 / 55, 2,528 characters each) and "WatchLog Daily Report Compile
  (new chat)" (Daily 06:30, 2,146 characters); all GPT-6 Sol / Medium, Asia/Karachi, new chat per run. The five
  old tasks are paused, not deleted (deleting them needs operator approval).
- **First fresh event runs (00:40 and 00:55 PKT):** about 220 connector calls each (was 1–6). Quarter-hours
  19:15 and 19:30 UTC saved for all five sites (19:15: 1 complete, 1 partial, 3 unavailable; 19:30: 2 partial,
  3 unavailable). Event claims: 128 complete, 4 deferred (no available frame).

## 8. Tenant findings and field actions
| Site | Finding (28 Nov) | Action |
|---|---|---|
| Al-Khalid | Views flowing (about 180 an hour). Channels 6, 7, 8 are identical blank "no video" frames (nothing connected), not a black camera. Armory Gate washed out by doorway light. Armory is 352×288 (very low). Reception occupancy is reviewed per hour; both directional entrance metrics need chronological same-camera evidence and stay null otherwise. | Owner: confirm channels 6–8 are unused so they can be excluded from review. On site: Armory Gate backlight/WDR or angle; Armory sub-stream resolution. |
| HASCO Head Office | No recorder state change in 3 days. The site PC was offline 26 Nov 08:43 to 28 Nov 11:22 and drops for 6–22 minutes several times a day. Camera mapping matches the database (8 named channels, ch 8 Office Room). Structured hours: open 7 days a week; written context treats Saturday as a non-working day. | On site: keep the PC on (sleep off, UPS, stable internet). Owner: confirm the real working days; until then no after-hours conclusions are drawn for Saturdays. |
| Eden College | Agent online; recorder event stream up (about 400 events an hour), but no camera views since 27 Nov 18:12. Several agent workers time out reaching the WatchLog server; the camera-view worker reports healthy with no error, so it stalls silently. Not an address change (the event connection survives). | On site: restart the WatchLog service or PC and check the school's internet link; then confirm fresh views. Engineering: the camera-view worker should report a stall as unhealthy (agent change, separate release). |
| Chai Wala | The PC is on during service (about 16:50 to 03:05) and off by day. During service the recorder refuses connections on its configured port ("connection refused"), since 16 Nov. 95 restaurant view requests expired for that reason. 23 tables mapped on 2 cameras; no table observations yet, so calibration cannot be validated. The business date runs 16:00 to 04:00 (overnight). | On site: give the recorder a fixed IP or DHCP reservation, or install agent 5.1.14 (finds the recorder after an address change). Then validate table mapping with live views. |
| Resource Linked | PC offline since 27 Nov 21:39; before that all three recorders timed out or refused, even on 5.1.14. No business schedule configured, so no business intelligence is produced. | On site: power the PC and recorders, check they share the LAN. Owner: business type, hours and analytics. |

## 9. Visual audit
- Admin `/admin/review-operations` (desktop, signed in as platform admin): loads with per-site evidence, event,
  quarter-hour, hourly and daily counts, and the measurement boundary notes. A customer account is refused.
- Customer dashboards and mobile layouts: not yet audited in this window.

## 10. Report numerical consistency
- Regenerated 27 Nov reports for Al-Khalid, HASCO and Chai Wala inside a rolled-back transaction: each carries
  `business_measurements` (business-measurements-v1) and `review_completeness` (provisional, 0 of 11–12 hours
  saved), correctly, because the routines saved nothing that day. Nothing was kept.
- WhatsApp and HTML showed the provisional line; the PDF did not, so it was fixed (#231). Portal
  (`customer-workspace.js`) and Ask (`harness.ts` uses only the saved `business_measurements`) carry it.
- Live cross-surface parity on a real v2 report waits for the first frozen 28 Nov reports (29 Nov morning).

## 11. Security and regression results
- Local, on the deployed revisions: 104 Python tests (connector evidence, budget, report surfaces, governance,
  incident guide, restaurant and site-type contracts, WhatsApp, monthly, preview truth), 4 Node suites,
  harness `--check`, migration lint (260 files), `py_compile`. All pass.
- Production: no anonymous execute on review functions; new tables owner-only with RLS; admin function refuses
  customers; connector refuses unauthenticated calls; out-of-scope sites refused.

## 12. Outstanding dependencies
1. 24 h of sustained receipts and the first v2 daily compile (29 Nov 06:30 PKT): check `chatgpt_hourly_reviews`,
   `review_intervals`, `review_event_claims`, and `report_snapshots` for 28 Nov.
2. Field work at Eden, Chai Wala, Resource Linked and HASCO (section 8).
3. Owner decisions: HASCO working days; Al-Khalid channels 6–8; Resource Linked business type and hours.
4. New Coolify API token.
5. Customer-dashboard and mobile visual audit.

## 13. Production stability evidence
Observation window first opened 28 Nov 14:40 PKT, but scheduled runs saved little until the tasks were
recreated, so the window restarts 29 Nov 00:10 PKT (first working scheduled run); it can close no earlier
than 30 Nov 00:10 PKT. The 28 Nov daily reports will be provisional (few hours saved that day). Not closed.
