# Sharper camera views and the Known people add-on

Plan, 6 November 2026. Product-wide: both parts are part of the WatchLog solution for every tenant, current and future; Al-Khalid and HASCO are only where they are measured and piloted first. Two parts: first get better camera views from the cameras sites already have (settings and agent change, no new hardware), then build the opt-in Known people add-on on top of them.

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

## Part B — Known people (opt-in add-on)

Offered to any tenant as an opt-in add-on (any site type), switched on per site once its entrance camera is in place.

### What the owner gets

| Insight | Example |
|---|---|
| Attendance | "Ahmed arrived 08:07, left 18:52" |
| Who is on site now | "6 staff, 2 visitors" |
| Unknown person after hours | "Someone not on your staff list at Armory Gate, 01:24" (a stronger alert than "a person") |
| Real visitor count | Staff are taken out, so visitors are counted properly |
| Ask WatchLog | "When did Ahmed leave yesterday?" |

Not offered: productivity or desk-time scores per person, naming customers or visitors.

### How identification works

- **Not ChatGPT.** OpenAI does not allow its models to identify real people from their faces, and our own review rules say "never identify anyone". The review keeps its job: deciding what happened. Names come from a separate matching step.
- **Our own face matching service** on the WatchLog server (an open-source face model run by us; neither current recorder has a face library: the DS-7608NI-Q1 and XVR1B08-I do not support face recognition). It takes the sharp views from Part A, finds faces, compares them with the people the owner enrolled, and stores a match with a confidence.
- Recorders that do have face libraries (some Hikvision and Dahua models) can be used instead at other sites: WatchLog would read their "known person" events.

### Camera requirement

Wide ceiling cameras rarely show a usable face. Each site needs **one camera at face height at the main entrance**, facing people as they come in, at least 2 MP, with faces at least ~80 px wide in the view and steady light.

- Al-Khalid: at Reception Main Entrance.
- HASCO: at the Glass Door Entrance.

### Enrolment (owner's view)

1. Add person: name, role (staff / regular visitor), 3–5 clear photos.
2. Tick: "This person has given written consent", upload or record the consent.
3. Person appears in Attendance, Attention, reports and Ask WatchLog by name.
4. Remove person: their photos and face data are deleted at once.

### Privacy and consent (built in, not optional)

- Only enrolled people with recorded consent are ever named; everyone else is "visitor".
- Entrance signage that face recognition is in use.
- Face data stored encrypted, per tenant, never shared or used to train anything.
- Only owners and admins see names; every name lookup is logged.
- Retention: matches kept for the attendance period the owner chooses (default 90 days).
- Pakistan has no enacted data protection law yet (the Personal Data Protection Bill is pending), but face data is sensitive everywhere; this design is also what GDPR-style rules require, so it travels to other countries.

### Accuracy gate

- Two-week pilot at Al-Khalid (security company, consent straightforward), with the entrance camera and 5–10 enrolled staff.
- Measure: correct names, wrong names, missed people. Launch only if wrong names are rare (target under 1 in 200 matches); low-confidence matches show as "possibly Ahmed" for the owner to confirm, never as fact.

### Build outline

| Step | What | Effort |
|---|---|---|
| B1 | Data: people, consent records, face templates, matches (tenant-isolated, encrypted) | 2 days |
| B2 | Face matching service on the server, fed by entrance-camera views | 4–5 days |
| B3 | Portal: People page (enrol, consent, remove), Attendance, "who is on site" | 4 days |
| B4 | Attention and reports: unknown person after hours, named arrivals, visitor count | 2 days |
| B5 | Ask WatchLog: questions about named people (owners/admins only) | 1–2 days |
| B6 | Pilot and accuracy report | 2 weeks |

## Decisions needed

1. Go ahead with Part A (probe, then Sharp views) at both sites.
2. Owner OK to change recorder snapshot settings at Al-Khalid and HASCO (A3).
3. Al-Khalid to install one face-height camera at Reception Main Entrance for the pilot.
4. Confirm the add-on offer: attendance, who is on site, unknown after hours, visitor count; no productivity scores.
