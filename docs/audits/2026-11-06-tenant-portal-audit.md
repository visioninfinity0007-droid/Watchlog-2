# WatchLog customer portal — complete audit (6 Nov 2026)

Account audited: Al-Khalid Security Services, "Main site" (owner view). Live portal, 02:30–03:30 site time.
Covered: every customer page and sub-page, every tab/period/filter, the incident → evidence → footage flow,
the phone layout (375 px) of every main page and the phone menu, dark mode, contrast and keyboard focus.
Not executed on purpose (they change live data): Mark read, Acknowledge/Resolve/Dismiss, Refresh view,
Retrieve footage, new saved-video search, invites, adding a recipient, sign-up.

Severity: **P1** breaks trust or a core flow · **P2** wrong/confusing for the owner · **P3** polish.

---

## P1 — breaks trust or a core flow

| # | Where | What is wrong | Evidence |
|---|---|---|---|
| 1 | Attention, Incidents, Home | **Alert flood.** Rule "Armory area person activity" (critical, any time, no minimum duration) now matches the camera *named* Armory Gate and fires on every person seen there. 146 critical incidents in 2 days, all open. A second source raises "After Hours Presence" every few minutes (141 open). | Attention 100 (47 urgent): 47× Restricted Area Activity, 52× After Hours Presence. Incidents: 185 need review (58 + 141). Every row says only "Activity needs review on X." |
| 2 | Report (4 Nov) | **"Security 27" section renders 27 empty rows** (no title, no text). | DOM: `<article class="ow-row"><h3></h3></article>` ×27; screenshot shows blank ruled lines. |
| 3 | Ask WatchLog | **Answer cards broken.** "Was anyone here after closing?" → "19 detections were recorded", three bullets that just say "Activity", an empty "Camera health notes" heading. | Desktop + phone screenshots. |
| 4 | Insights, Reports | **Period switching is broken.** Insights 24 h shows the 7-day numbers (1,444 / 4,800 / 62% / "6 of 7 days"); 30 days shows "not verified" and 0. Reports 30 days: "WatchLog took too long to load this information." | `wl_office_period` returns HTTP 500 intermittently (PostgREST log) and takes ~5 s when it works. |
| 5 | Insights | **Wrong empty state when a slow call fails:** "Activity insights are not configured yet … Set up activity insights" and coverage "not verified", on a fully set-up site. Intermittent. | Seen once after 40 s; next load fine. |
| 6 | Cameras advanced view, Cameras reports, Studio | **Internal rows shown to the customer:** 8 × "MediaProfile_Channel1_MainStream … Channel8_MainStream", plus switched-off Armory/Channel7/Channel8; "16 cameras"; raw event names "Recorddelete", "Tamper End"; "44,203 events in 24 hours". | Cameras reports camera list; Studio camera list. |
| 7 | Camera evidence | **Evidence page is a raw recorder log:** 300 events, 148 Tamper + 142 Tamper End + 7 Recorddelete + "Unassigned camera"; 282 show "No image". | Event type filter counts. |
| 8 | Camera Settings | **Developer notes shown to the customer:** "not on Cooper-I", "Cooper-I Intelligent Alarm = SMD Plus only", "No IVS/Perimeter on Cooper-I; VideoAnalyseRule has nothing to bind". | Settings table. |
| 9 | Phone: Incidents, Camera evidence | **Detail panel is below the whole list** (≈23,000 px / 25,000 px down). Tapping an item shows nothing. | Measured on 375 px. |
| 10 | Phone: Insights, Reports | **"People in each room" turns into blank shaded bars** — no hours, no numbers. | Phone screenshot/zoom. |

## P2 — wrong or confusing for the owner

**Numbers that contradict each other**
- Monitoring: Home 100% · Insights 62% · Report 95% (different periods, not labelled clearly).
- After-hours: Home 21 · Insights 255 · rail 1,444 · Insights "Exceptions: No after-hours activity was recorded in this period."
- Attention: Home 20 · Reports "4 / 20 items" · Attention 100 · Incidents 185 · Reports 7-day "110 attention items · 110 critical".
- Cameras: 4/5 working · Cameras "4 need attention" vs "1 camera needs attention" · Account "8 cameras" · Cameras reports "16".
- System Health: same camera "Working" and "The recorder reports this camera cannot see".
- Home rail "Latest report: No completed report is available yet" while 4 Nov is published.
- Attention "Unread updates 0" next to 100 needing review.

**Client wording (internal terms on screen)**
- Reports: "Activity detections", "camera detections, not unique people", "After-hours detections", "people detected outside working hours", "161 detections", "first person detected after opening", "62 restricted-area episodes recorded", "Missing monitoring is missing evidence, not zero activity."
- Insights: "Rule entries 0", "people detected outside working hours", "camera detections, not unique people", "configured 08:00", "activity episodes outside configured hours", "WatchLog shows when areas were quiet; it does not know why."
- Home: "21 activity episodes outside configured hours".
- Cameras: "Recent people detected". Incidents: "…was grouped into one incident episode for review." "No supporting image or footage…". Evidence: "No image".
- Studio: "camera image", "Minimum match confidence". Restaurant page: "Monitoring confidence".
- Ask WatchLog side panel: "Recorder Dahua DH-XVR1B08-I", "Device changes require approval. WatchLog proposes a change…".
- Attention Reports filter: "No reports item needs review." + "Anything WatchLog cannot verify stays marked as not verified."

**Data shown wrongly**
- Rooms table (5 Nov) lists switched-off inputs Armory, Channel7, Channel8.
- Home at night shows 19 empty future-hour columns.
- Home "First observed activity 00:00" (midnight, not opening).
- Hour by hour: every night hour lists the same "view dark" item 5 times (once per camera); old hours still list "camera-area mapping unconfirmed" as items to check.
- System Health raises 4 "Owner action required" cards each night for darkness.
- 4 Nov report actions: "Restore black camera views — Channel 5, Channel7, Channel8" (switched-off inputs); "Armory (ch 6)" (is Armory Room). 3 Nov summary names "Armory, Channel 5, Channel7 and Channel8". 21 Oct entry: "22:00–23:00 PKT… WatchLog unverified".
- Reports 7 days: chart has 6 values but 5 day labels; "Period totals" first figure has no label; 30 Oct, 31 Oct, 1 Nov listed with no summary; "What the last 7 working days suggest" heading with nothing under it.
- Reports Today: "Today's management reading" heading with nothing under it.
- Camera Settings "Site type: Not set" (site is Office).
- Schedules quick start "Mon–Fri 08:00–18:00" vs site hours 08:00–19:00; Studio has duplicate options ("Restricted Area"/"Restricted area").
- Saved Video filters list the 3 switched-off custom rules (Armory Gate access, Reception/Admin visitor flow).
- Billing: "Current period renews 10/5/2026" (already past); US date format here, "6 Nov" everywhere else.

## P3 — flow, speed and polish

- **Speed:** Home ≈ 4–8 s, Insights ≈ 19 s (wl_sites 5.9 s → wl_office_period 5.1 s → wl_my_daily_intelligence 3.0 s, one after another), Reports > 45 s, Reports on phone still loading at 20 s.
- **Empty-state flashes:** Account shows "No sites yet — Add your first site" for ~6 s; Home shows "Your site" skeleton.
- **Report "Yesterday" before 06:30** stacks "prepared the next morning" / "most recent saved report is below" / "No report was saved for the selected day".
- **Links:** `/reports/?view=today` falls back to Yesterday (real value is `daily`).
- **Closing check** shows "not completed" for days before it existed (should say it starts tonight 19:30).
- **Saved Video:** 4 of 8 searches "Failed"; the detail says "No matching activity recovered yet" — no reason, no retry.
- **Incident detail:** no duration, no evidence attached, generic description.
- **Duplicates:** Ask WatchLog block twice on Home/Insights; "Needs attention" and "Attention" both on Home.
- **Phone:** Reports tab row cut off ("Last 30 d…"); "More" opens the side menu with More still collapsed (3 taps to Cameras); Insights is 15 screens long; Home has 20 tap targets under 30 px; rooms table needs sideways scroll on Home.
- **Browser tab title** is "WatchLog" on every page.
- **No dark mode** (stays light) — consistent, acceptable.
- **Accessibility:** contrast passes except timeline hour labels (3.6:1); keyboard focus visible (violet outline); no skip-to-content link; images have alt text; form inputs labelled.

## Clean
Login, sign-up, forgot password, invite, suspended, reset (fast, no errors, fit on phone) · Team · Setup & Support · Report delivery (1 WhatsApp recipient for all sites; nothing delivered yet) · Schedules layout · no JavaScript errors on any page (only the `wl_office_period` 500s).

## Fix batches
- **A. Alert flood (P1-1):** restrict the armory rule to the Armory Room after hours with a minimum duration, one incident per episode; review the After Hours Presence source; close stale open incidents (live data — plan first).
- **B. Broken renders (P1-2, 3, 9, 10):** empty Security rows, Ask answer cards, phone detail panels, phone rooms table.
- **C. Period switching + speed (P1-4, 5, P3 speed):** fix `wl_office_period` 500s/timeouts, refetch on period change, right error state, load in parallel.
- **D. Internal data out of customer pages (P1-6, 7, 8):** hide legacy/switched-off rows, raw event types and developer notes.
- **E. One set of numbers + wording (P2):** consistent counts across pages, client wording, missing labels.
- **F. Night noise (P2):** one "views too dark tonight" item instead of 5 per hour; System Health once per night.
- **G. Old report content + polish (P2/P3):** republish 2–4 Nov actions, empty states, titles, phone menu, billing date.

## Re-audit after #180 went live (6 Nov 2026, afternoon)

Checked live pages, the database and the camera views behind every open incident.

| Finding | Evidence | Fix |
|---|---|---|
| Insights crashed on load | `ReferenceError: configured is not defined` | #181 (hotfix), also in 0205 branch |
| "Critical" on items the review rated medium | 7 open incidents 5 Nov 19:07–19:31, all `review_attention: medium`; Armory Gate one showed Critical | 0205: severity follows the review (high = critical, medium = attention) |
| Each case listed twice in Attention | incident + the review's own item for the same moment | 0205: one item per case, with the review's title and note |
| After-hours counts were raw alerts | 6 Nov: 74 "after hours", every one glare / black view; review saw 0 people | 0205: alerts from camera-hours the review saw empty are left out (6 Nov 74→0, 5 Nov 255→205) |
| Reports listed system-closed duplicates | 5 Nov "20 items need review", "Someone in a restricted area · seen 20 times" (all closed by 0197) | 0205: reports list rule incidents except those duplicates + review-rated detection incidents; last 10 days recomputed (5 Nov → 7 items, the real after-closing people) |
| Incidents page: 211 closed alerts listed as "Someone in a restricted area" | review had resolved/dismissed them | folded under "Show N alerts WatchLog checked and closed", each says what the review found |
| Saved notes said "configured", "PKT", "view labelled", "Camera 01 (ch 4)" | Attention bodies, HASCO notes | 0205: rewritten on save (trigger) and once over saved rows |
| "+1359" deltas | Home/Insights compare rows | "1,444 (was 85)"; per-day sentence when observed days differ |
| Closing check "has not been completed" for 5 Nov | 0196 went live 01:26 PKT 6 Nov, after that hour's review | says no check was saved for that day; first real check tonight 19:30 |
| "People entered/left the office: Not confirmed" rows of dashes | metric never confirmed | hidden until a value is confirmed (Home, Reports) |
| Saved video failures showed internal reason / raw status | "requires future agent release" | owner wording, plain reason |
| Billing "renews 5/10/2026" (past) | active plan, period end 5 Oct | "Plan active — WatchLog will confirm the next billing date" |

Night incidents verified by eye: 5 Nov 19:31 Armory Gate — a real person at the desk (review: worth a look). Night alerts 22:00–07:00 were doorway glare at Armory Gate and a black Admin Entrance view; the review confirmed nobody. Site follow-ups: shield/re-angle the Armory Gate light; fix Admin Entrance night vision.

Note: server CI runs on the production box; while it runs (load ~25 on 8 cores) portal pages take 20 s+ to load. Do not run CI during a demo.
