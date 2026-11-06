# Sharper camera views and the People module

Plan, 6 November 2026. Product-wide: both parts are part of the WatchLog solution for every tenant, current and future; Al-Khalid and HASCO are only where they are measured and piloted first. Two parts: first get better camera views from the cameras sites already have (settings and agent change, no new hardware), then build the People module (identification, attendance, headcount, productivity) on top of them.

## What we found

| Site | Recorder | View size we receive today | Views per day | Storage per day |
|---|---|---|---|---|
| Al-Khalid (Main site) | Dahua DH-XVR1B08-I (8-channel analog XVR) | **352 × 288** (CIF, the smallest standard size) | ~5,100 | 43 MB |
| HASCO (Head Office) | Hikvision DS-7608NI-Q1 (8-channel IP NVR) | **704 × 576** (D1) | ~4,000 | 116 MB |

Why:

- **Dahua:** the agent calls `snapshot.cgi?channel=N` with no stream choice, so the recorder returns its snapshot setting, which on these XVRs ships at CIF. The recorder can give the main stream (`subtype=0`) and its snapshot size is a setting (`Encode[...].SnapFormat`). The agent already reads and writes Dahua settings (`configManager.cgi`, used today for camera names and smart motion).
- **Hikvision:** the agent already asks for the main stream (`/ISAPI/Streaming/channels/{ch}01/picture`), but the NVR returns its own capture size. Many NVRs accept `videoResolutionWidth` / `videoResolutionHeight` on that request, and the size follows the camera's main stream settings.

So the blur is mostly our settings, not the cameras. Expected ceilings: the XVR1B08-I records analog cameras at up to 1080N (960 × 1080) or 720p; HASCO's IP cameras are likely 2–4 MP. The probe in A1 confirms the real numbers per camera.

Both views feed everything: the 5-minute camera checks, the views taken when the recorder raises an alarm, the hourly review, incidents, camera evidence and Ask WatchLog. Sharper views make all of them more accurate (fewer "too dark / could not be confirmed"), before any identification work.

## Part A — Sharper camera views

### A1. Probe each recorder (read only)

New agent job `view_quality_probe`, run once per recorder and on demand from Site Control:

- **Dahua:** fetch one still with `subtype=0` and `subtype=1`; read `Encode` (main and sub stream resolution per channel) and the snapshot format; record the JPEG size of each.
- **Hikvision:** read `/ISAPI/Streaming/channels/{ch}01` (main stream resolution); fetch the still with and without `videoResolutionWidth/Height` set to the main stream size; record what comes back.
- Store per camera: main stream size, best still size available, how to ask for it. Show it on System Health as "Camera view quality: Standard / Sharp".

### A2. Agent asks for the best still the recorder allows

- Dahua: `snapshot.cgi?channel=N&subtype=0` when the probe says it works; otherwise today's call.
- Hikvision: add the resolution parameters when the probe says the NVR honours them.
- Per-site setting **View quality: Standard / Sharp** (owner-visible, default Sharp after a successful probe). Falls back to Standard on any error, so a recorder that refuses never loses its views.

### A3. Recorder settings (only with the owner's OK)

- **Dahua XVR:** raise the snapshot size to the main stream size (via Site Control, the same path that sets camera names); check main stream is at the recorder's top size (1080N or 720p).
- **Hikvision:** if a camera's main stream is below 1080p, raise it on the camera (installer or Site Control where supported).
- Every change is logged in Site Control with the previous value, so it can be undone.

### A4. Where the bigger views go (storage and cost)

At full HD each view is ~200–250 KB, about 1 GB a day per site if every view were kept full size. So:

| View | Keep sharp | Then |
|---|---|---|
| Alarm moments (recorder raised an alarm) and anything attached to an incident | 30 days | delete with the incident's normal retention |
| 5-minute camera checks | until the hourly review has read them (~2 hours) | shrink to 704 px wide |
| Closing check views | 30 days | shrink |

- The hourly review and incident review get the sharp view; Ask WatchLog and the evidence page show it.
- Estimated growth after tiering: ~150–250 MB a day per site (to confirm after A1).
- The review's image cost rises with image size: send sharp views for alarm moments, incidents and the closing check; the 5-minute checks can go at 1024 px.

### A5. Check it worked

- Before/after comparison per camera (same hour, same camera).
- Track how often the review writes "too dark", "unclear" or "could not be confirmed"; this should fall.
- Watch site internet: upload per hour at each site after the change.

**Effort:** A1–A2 about 3–4 days including tests and an agent release; A3 per site with the owner; A4 about 2 days (database job and retention).

### Part A progress (6 Nov 2026)

| Step | State |
|---|---|
| A1 probe + A2 sharp views | Built and tested; in Agent **5.1.12** (website `latest`). Live only after it is installed at each site (Repair-Upgrade, ~5 min per site). |
| A3 recorder settings | Waiting for the probe results from 5.1.12, then the owners' OK. |
| A4 storage rule | **Live** (migration 0210, PR #188, every tenant): alarm views kept at least 30 days, five-minute checks the plan's period. 5.1.12 never enlarges five-minute checks, so no shrinking is needed. |
| A5 measure | Baseline below; re-measure one week after sharp views are on. |

**Baseline, 7 days to 6 Nov 2026** (before sharp views):

| | Al-Khalid | HASCO |
|---|---|---|
| Hours whose review mentions dark, glare or unclear views | 99% | 30% |
| Alert reviews rated "unclear" | 26% (day 4%, night 61%) | 13% (day 15%, night 8%) |

Expectation: sharp views should lower HASCO's daytime "unclear" and help Al-Khalid by day. Al-Khalid's night
problem is darkness and doorway glare; that needs the lighting / night-vision fixes, not more pixels.

## Part B — People module: identification, attendance, headcount, productivity

**Goal:** add four product features for every WatchLog tenant (current and future), switched on per site:

| Feature | What the owner sees |
|---|---|
| **Identifying people** | Each person the cameras see is named when they are on the site's people list ("Ahmed, Reception, 08:07"); everyone else is "Visitor". |
| **Attendance** | Per person per day: arrived, left, time on site, late arrival / early leave against working hours, days present this month. |
| **Headcount** | Staff on site now and per hour; visitors per hour and per day (unique faces, not "times seen"). |
| **Productivity** | Per person: hours on site in working hours, hours seen in their work area (desk / office / counter cameras), longest absence from the work area, after-hours presence; per site: staffed hours vs working hours. |

Part A (sharper views) is the groundwork: faces need sharp alarm views.

### How identification works

- **Our own face recognition on the WatchLog server**, a new `people-worker` service. ChatGPT is not used to identify anyone (OpenAI does not allow it); the hourly review keeps judging what happened.
- Models: OpenCV **YuNet** face detector (MIT licence) and **SFace** face embedding (Apache-2.0), both from OpenCV Zoo, CPU only, commercially usable.
- The worker reads each new view from a site that has the People module on, finds faces, turns each into a 128-number face template, and compares it with that tenant's enrolled people only (never across tenants).
  - similarity >= match threshold: **match** (named);
  - between possible and match threshold: **possible match**, shown to the owner as "Possibly Ahmed" to confirm or correct;
  - below: **visitor** (an anonymous visitor template is kept for the day only, to count unique visitors, then deleted).
- Owner confirmations and corrections are stored and improve that person's templates.

### Cameras

- Works on any camera that shows faces large enough (about 60–80 px wide); best at **one face-height camera at each entrance**.
- Every other camera adds sightings when a face is visible; productivity "in work area" uses sightings at cameras the owner marks as work areas.

### Enrolment (owner's People page)

1. Add person: name, role (staff / regular visitor), optional employee ID, sites, work-area cameras.
2. Upload 3–5 clear photos (or pick the person from recent camera views).
3. Record consent: tick "This person has given written consent", with date and who recorded it. No consent, no face template.
4. Remove person: their photos, templates and sightings are deleted at once.

### Privacy and consent (built in)

- Opt-in per site; off by default. Only owners and admins see names and people figures.
- Face data per tenant, never shared or used to train anything; anonymous visitor templates deleted daily.
- Signage text supplied to the tenant for each entrance.
- Every enrolment, removal and correction is logged.

### Accuracy gate

- Pilot at Al-Khalid and HASCO after 5.1.12 is installed; measure correct names, wrong names and missed people per day.
- Wrong names must stay rare (target under 1 in 200 matches); thresholds are per site and tuned from owner confirmations.

### Build order

| Step | What |
|---|---|
| B1 | Database: people, consent, photos, face templates, sightings, per-site switch (tenant-isolated) |
| B2 | `people-worker` service on the server: detect, embed, match, write sightings |
| B3 | Figures: attendance, headcount, productivity (database functions the portal and reports read) |
| B4 | Portal: People page (enrol, consent, remove), Attendance, Headcount, Productivity; "Possibly X" confirmations |
| B5 | Reports and Ask WatchLog: daily attendance and headcount lines; "When did Ahmed arrive?" |
| B6 | Pilot and accuracy report, then offered to all tenants |

### Part B progress (6 Nov 2026)

**Live for every tenant** (PR #189, migration 0211, portal 43e65cde, `watchlog-people-worker` on the server):
B1 database, B2 people worker (YuNet + SFace), B3 attendance / headcount / productivity, B4 People page
(More -> People). Off at every site until an owner turns it on (with the entrance-signage confirmation) and
adds people with recorded consent.

**B5 live** (PR #190, migration 0212, portal 9ae6159d, Ask WatchLog redeployed): the day facts and daily
report carry a "Staff and visitors" section in counts only (present of the list, late, left early, visitors,
to confirm; no names, since reports reach every member); Ask WatchLog answers "When did Ahmed arrive?" /
"Who was late yesterday?" from attendance and headcount (owners and admins only) and never names anyone
from camera views. Still to do: B6 pilot (needs an owner to switch the module on and enrol staff, and
agent 5.1.12 installed at the site for sharper views).

**B6 accuracy gate and remaining figures live** (7 Nov 2026; PR #191 migration 0213, PR #192 migration 0214, portal 378f80b7,
Ask WatchLog redeployed):
- People -> **Check names**: unsure sightings plus a sample of names and visitors, each with its camera view and the face
  outlined; Right / Not on my list / someone else. Accuracy figures and the gate (200 checked names, under 1 in 200 wrong),
  a suggested strictness, strictness per site (looser / standard / stricter / strictest), logged.
- The people worker skips cameras excluded from review (privacy fix).
- Figures now match the Goal table: days present this month; hours within working hours; longest time away from the work
  area; staffed hours vs working hours; hourly headcount counts staff only. Work area can be changed per person; sign text
  for each entrance with a copy button; Ask WatchLog answers productivity questions.
- PR #193: face photos in the Add a person form (owner feedback: the upload was not visible).

Left for the pilot (needs the site): install 5.1.12, the owner turns the module on and adds staff with photos and consent,
then checks names daily until the gate passes. A3 recorder settings and A5 re-measure also wait on 5.1.12.

## Decisions

1. Part A: approved; 5.1.12 to be installed at each site.
2. People module: approved as a product feature for all tenants (identification, attendance, headcount, productivity).
3. Pilot entrance cameras at Al-Khalid (Reception Main Entrance) and HASCO (Glass Door Entrance) when available; the module also runs on existing cameras meanwhile.
