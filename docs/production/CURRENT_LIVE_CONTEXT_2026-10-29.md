# WatchLog: Current Live Context (2026-10-29)

**Covers:** the week 22 to 29 October 2026. What changed in direction, code, database and releases,
and what is live now.
**Replaces for current state:** `CURRENT_LIVE_CONTEXT_2026-09-28.md` (kept for history).
**Verified:** 2026-10-29 17:17 UTC against `main` (`18c0486c`), the live database
(`schema_migrations` up to `0179`), the agents table, and the public download over HTTPS.

Read this first. Then `docs/architecture/ARCHITECTURE.md` for how the parts fit.

---

## 1. Direction changes this week

| Date | Decision (owner) | Effect |
|---|---|---|
| 26 Oct | **Move the database off Supabase cloud to our own server** | The free cloud project ran out of disk IO (camera stills) and stopped answering. A self-hosted Supabase stack on the Coolify box is now the primary database. The cloud copy was wiped ("fresh start") and kept only as a backup target. |
| 26 Oct | **Fresh start on the cloud** | 69 history tables truncated on the cloud (1.38 GB to 25 MB). About 27,000 older stills that were never copied were accepted as lost. |
| 27 Oct | **Images stay on our server, not Supabase** | Sites must send to the server. A cloud-to-local bridge was built for the gap, but the real fix is moving each site PC (installers 5.1.5 to 5.1.7). |
| 27 Oct | **No OpenAI API key; use ChatGPT itself** | Image review and daily report compiling run as ChatGPT scheduled tasks through our own connector (MCP), not through an API key. |
| 27 Oct | **Image review on for all current and future sites** | Private areas (lockers, prayer room) are excluded automatically. |
| 27 Oct | **Daily reports for every client, always** | Reporting no longer depends on trial or subscription state; only an admin suspension stops it. |
| 28 Oct | **Owner portal shows only what WatchLog can prove** | No "recording confirmed" for a camera with video loss; old states are shown as old, not current. |
| 28 Oct | **Admin console redesign** | The platform-admin area moves to the same design language as the owner portal (PR #151, not merged). |
| 29 Oct | **Close the public API to server-only functions** | 59 functions that anyone with the public key could call are now server-only (0178, 0179). |
| 29 Oct | **Installer must be smooth enough for the client to run alone** | 5.1.7 fixes the recorder sign-in stall and the late Setup crash; the footage fix was added to the same build. |

---

## 2. Infrastructure: self-hosted database (live since 26 Oct ~14:50 UTC)

- **Stack:** `/opt/watchlog-local/stack` on the Coolify box `161.97.175.15`, containers
  `watchlog-local-*`. Gateway `https://supa.watchlog.161.97.175.15.sslip.io`. Separate from the AKSS
  stack (`akss-local-*`).
- **Includes:** Postgres with TLS, PostgREST, GoTrue (auth), the Edge Functions runtime
  (`watchlog-ai`, `watchlog-vision-worker`), pg_cron (12 jobs) and a vault copy (7 secrets, checked
  by hash).
- **Repointed and redeployed:** portal, push bridge, report runner, billing.
- **Users had to sign in again** (new JWT secret). Browsers holding the old build needed a hard
  refresh; PR #147 stops pages being cached.
- **Not working on the server yet:** sign-up and password-reset emails (no SMTP on the local auth
  service).
- **Cloud project `oyvgubyxmjlijiczjona`:** down (disk IO budget) since 27 Oct. Its cron jobs are
  paused. The nightly local-to-cloud copy (`nightly-sync-to-cloud.sh`) is **paused**; it would fail
  its schema check anyway, because 0171 to 0179 are not on the cloud.
- **Cloud data merged back:** on 27 Oct the sites were still uploading to the cloud. Those rows
  (+9,728 events, +9,706 stills) were dumped, staged and merged into the server in one checked
  transaction (backup first).
- **Scripts and backups:** `/opt/watchlog-local/` (`coolify-switch.py`, `cloud-cron.sh`,
  `merge/`, `bridge/`, `backups/`). Copies on `G:\Coding projects\WatchLog_backups\`.
- **Rollback:** `coolify-switch.py rollback` + redeploy, then `cloud-cron.sh resume` (only useful if
  the cloud project is restored).

---

## 3. Code merged to `main` (Alkalid-security/Watchlog)

| PR | Merged | Change |
|---|---|---|
| #142 | 26 Oct | `docs/architecture/ARCHITECTURE.md`: current system reference. |
| #143 | 26 Oct | Report runner image copies every report module and installs its requirements. |
| #145 | 26 Oct | Report runner runs as `service_role`; daily reports scheduled inside the database (0170: pg_cron 02:15 and 06:15 UTC call the runner through pg_net). |
| #146 | 27 Oct | **ChatGPT review connector** (0171, 0173): MCP server at `https://mcp.watchlog.161.97.175.15.sslip.io/mcp` with OAuth and platform-admin sign-in; `wl_review_*` functions and a `watchlog_reviewer` database role; image review on for every site, private-area cameras excluded. Routines in `docs/runbooks/CHATGPT_REVIEW_ROUTINES.md`. |
| #147 | 27 Oct | Portal pages revalidate on every visit (no stale build after a deploy). |
| #148 | 27 Oct | Admin top-bar layout fixed; `wl_office_period` made volatile (0172, fixed an HTTP 405). |
| #149 | 27 Oct | Reporting always on for active clients (0174). |
| #150 | 28 Oct | **Owner truth** (0175, 0176): `wl_camera_truth` (no signal is never "recording"; stale over 30 min reads as unknown with the last known state); after-hours "verified" only with full coverage; portal counts only inputs with video. |
| #152 | 29 Oct | A daily report saved mid-day is rebuilt later, not frozen (0177). |
| #153 | 29 Oct | **Security:** report and ChatGPT-review functions closed to the public API (0178). |
| #154 | 29 Oct | **Security:** 59 server-only functions (70 overloads) closed to the public API (0179). |

**Open:** #144 (Premier Code harness folder, needs hours, days and priorities), #151 (admin
redesign, UI only, needs review and merge).

### Database migrations applied live this week

`0170` daily report schedule · `0171` ChatGPT review connector · `0172` office period volatile ·
`0173` image review for all sites · `0174` reporting always on · `0175` after-hours needs coverage ·
`0176` camera status truth · `0177` partial report refresh · `0178` lock report/review RPCs ·
`0179` lock server-only RPCs. All are recorded in `public.schema_migrations` on the server. **None
are on the cloud project.** The next free number is `0180`.

---

## 4. Security this week

- **Found 28 to 29 Oct:** 357 `SECURITY DEFINER` functions were callable with the public anon key.
  Probing each one (in rolled-back transactions) showed real leaks and writes, including:
  - any tenant's reports, fleet, analytics and site coverage readable;
  - review writes, billing events, outbox, retention and prune jobs callable (one prune deleted
    5,691 stills in a test, rolled back);
  - `wl_get_update_signing_key` returned the **private** agent-update signing key.
- **Fixed:** 0178 and 0179, verified over HTTPS. Portal, agent, push-bridge and AI grants still
  work; the report runner, billing (database login `postgres`) and cron are unaffected. Previous
  grants are saved in `/opt/watchlog-local/backups/coverage-repair-20261028/acl_before_017{8,9}.txt`.
- **Still to do:** **rotate the update signing key.** Locking stopped new reads but cannot take back
  a copy someone may already hold. The key still works; nothing is broken. Deferred by the owner on
  29 Oct ("not now").
- The cloud project has the same holes if it ever comes back online.

---

## 5. Reporting and AI review

- **Daily reports:** built for all 9 sites by the server schedule. The runner is still in dry-run
  (`REPORT_SEND=false`); the only recipient set is Al-Khalid (tenant-wide).
- **ChatGPT (owner's Plus account):** plugin "WatchLog Review" added as a custom MCP server.
  Scheduled tasks "WatchLog Hourly Review" (every hour at :10) and "WatchLog Daily Report Compile"
  (06:30 PKT) are on. The old Supabase-connector routines are paused.
- **Coverage repair (28 Oct):** the server watchdog had marked HASCO, Chai Wala and Premier Code
  unreachable from 26 Oct 09:31 to 27 Oct 13:30 while they were uploading to the cloud. The
  intervals were rebuilt from event evidence and the 26 to 28 Oct reports regenerated; a false HASCO
  "critical monitoring gap" summary was removed. Backup:
  `backups/coverage-repair-20261028/` (server and G:).

---

## 6. Windows installer (agent repo `visioninfinity0007-droid/Watchlog-2`)

The agent source lives in Watchlog-2, not in this repository. Builds run through the
`windows-release.yml` workflow (`workflow_dispatch`, about 10 minutes, unsigned).

| Version | Date | Branch / build | What it does | Outcome |
|---|---|---|---|---|
| 5.1.5 | 28 Oct | `release/5.1.5-local-server`, run 40567090120 | Server move: `retired_supabase_urls` in defaults; Repair-Upgrade rewrites the server address. | Failed at the first site: Repair validated against the dead cloud (503); fresh Setup over a leftover `watchlog.ini` enrolled against it. |
| 5.1.6 | 28 Oct | same branch, run 40700132332 | Server move in the runtime itself (retired address swapped in memory, retired env override ignored), leftover ini moved first, sslip names resolved from the embedded IP. | **Al-Khalid and HASCO moved to the server on 29 Oct** (full Setup, so new agent rows). Both stalled at the recorder sign-in; HASCO's Setup crashed at the end. |
| 5.1.7 | 29 Oct | `release/5.1.7-setup-fixes`, run 40878290684 (PR #35) | Old Agent is now really stopped before the recorder login test (a `TypeError` had skipped it since 5.1.0); a site that connected counts as installed even if Setup dies afterwards (`--connected-marker` in `$PLUGINSDIR`); native crashes logged to `setup.log`. | Superseded the same day by the build below. |
| **5.1.7 (footage)** | 29 Oct | same branch at `33840a6`, run 40911168149 (PR #36 merged into #35) | Everything above, plus **recorded footage through RTSP playback** when the recorder's HTTP export fails (Dahua empty `loadfile`, Hikvision whole-file export). | **Current public `latest`.** Not yet installed on any site. |

- **Public download:**
  `https://watchlogsite.161.97.175.15.sslip.io/downloads/watchlog/latest/WatchLog-Setup.exe` and
  `.../latest/WatchLog-Repair-Upgrade.exe`. The portal's download button uses the same Setup file.
  Earlier builds are kept as `latest.before-*` folders beside it.
- **Both 5.1.7 builds carry the same version number.** No site ran the first one, so nothing
  depends on telling them apart; the next build must be 5.1.8.
- **Files and install sheets:** `G:\Coding projects\WatchLog_backups\installers\5.1.7` and
  `...\5.1.7-footage`.
- **Repair-Upgrade** is for PCs that already have WatchLog (keeps site, recorders, passwords).
  **Setup** is for new sites. The site team used Setup at both sites on 29 Oct.

### Repository alignment (29 Oct)

Until 29 Oct `main` still carried Agent 5.1.0; the 5.1.1 to 5.1.7 release line (111 commits)
existed only on the public Watchlog-2 copy. It is now merged into `main` (PR "align: merge the
Windows release line 5.1.1-5.1.7"), so `main` holds the source of the public installer
(`33840a6`).

- The release line's five 5.1.2 migrations were numbered 0161 to 0165 there, colliding with main's
  0161 to 0163. Production applied them as **0164 to 0168** on 8 Oct; `main` now carries those
  files with checksums identical to `public.schema_migrations`. Migration lint: 0001 to 0179.
- Watchlog-2 is **public** and `main` is private: do not push `main` there. Windows builds keep
  running from the Watchlog-2 release branch; agent changes made there must be merged back into
  `main` in the same way.
- GitHub Actions on `Alkalid-security/Watchlog` has not started a job since 28 Oct (account
  payment / spending limit). Until that is fixed, CI is mirrored from `ci.yml` in disposable
  containers on the server (`/root/wl-ci`), and the Windows jobs are covered by Watchlog-2 CI.

---

## 7. Live site map (29 Oct, 17:17 UTC)

| Tenant / site | PC | Version | Sending to server? | Notes |
|---|---|---|---|---|
| Al-Khalid / Main site | DESKTOP-L2DETST | 5.1.6 | **Yes** since 29 Oct 11:45 UTC | Dahua DH-XVR1B08-I. Events, stills and recorder checks work. Channels 5, 7, 8 show video loss on the DVR itself. |
| HASCO Steel / Head Office | SM-HP | 5.1.6 | **Yes** since 29 Oct 11:50 UTC | Hikvision DS-7608NI-Q1. **Agent partly frozen**: no camera events since install, remote commands stalled at 18:43 PKT. Needs a restart on site. All 8 cameras named "Camera 01". Site Control switched on 29 Oct. |
| HASCO Steel / Head Office | DESKTOP-35QBF9S | 5.1.3 | No (last 27 Oct) | Still points at the dead cloud. Upgrade with Repair-Upgrade, or uninstall if the PC is retired. |
| Chai Wala / Chota Bukhari | DESKTOP-BMEUEAK | 5.0.17 | No (last 27 Oct) | Needs Repair-Upgrade. |
| Premier Code / Main site | DESKTOP-NHBPGC0 | 5.1.4 | No (last 27 Oct) | Needs Repair-Upgrade. Harness folder in PR #144. |

### Field test of 5.1.6 (29 Oct, 18:30 to 19:10 PKT)

| Capability | Al-Khalid (Dahua) | HASCO (Hikvision) |
|---|---|---|
| Recorder checks (identity, channels, clock, video loss, recording, storage) | Work | Work |
| Live stills, all channels | Work (352×288) | Work (704×576), slow (about one every 2.5 min) |
| Automatic stills | About every 5 min per channel | About every 20 min |
| Camera events (person, motion, tamper) | Work | **None since install** |
| **Recorded footage download** | **0 of 12** (empty file) | **0 of 8** (whole file over 32 MiB, busy, could not provide) |
| Archive search by rules | Not supported yet | Not supported yet |
| Remote update | Checks the dead cloud | Checks the dead cloud |
| PC person/vehicle detection | Installed, 0 cameras | Installed, 0 cameras |

The footage fix in 5.1.7 (footage) addresses the download row; it is unproven until installed.

---

## 8. Open items

1. **Install 5.1.7 (footage)** with Repair-Upgrade on Al-Khalid and HASCO, then re-run the footage
   tests (every channel, older dates, timestamp check).
2. **Restart the HASCO agent** (frozen event listener and command handler). Collect
   `C:\ProgramData\WatchLog\setup.log` and the Windows "Application Error" entry for the Setup crash;
   the crash cause is still unknown.
3. **Move the remaining PCs:** Chai Wala, Premier Code, HASCO DESKTOP-35QBF9S. After that, a final
   cloud top-up merge if the cloud comes back, then drop the `stage_cloud` schema.
4. **Rotate the agent-update signing key** (exposed until 0179).
5. **Update channel:** the agents' `update_url` still names the cloud function
   `watchlog-update-manifest`, whose source is in no repository. Host it on the server, or remote
   updates stay dead.
6. **Agent fixes for 5.1.8:** HASCO event listener, slow stills, PC detection watching 0 cameras,
   support bundle missing the agent log, Hikvision camera names.
7. **Merge PR #151** (admin redesign) and **PR #144** (Premier Code harness: hours, days, priorities).
8. **Turn on report sending** (`REPORT_SEND=true`) once recipients are confirmed; add recipients
   beyond Al-Khalid.
9. **SMTP for the server's auth service** (sign-up and reset emails).
10. **Nightly cloud copy:** stays paused until the cloud is restored, has space, and has 0171 to 0179.
11. **Domain:** everything is still on `sslip.io`; the owner cannot change domains now.
12. Truth follow-ups from PR #150: possible IP channels 9 and 10 at Al-Khalid not discovered; agent
    `recording_current` lets footage outrank video loss; Home's 7-day comparison.
