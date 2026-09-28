# Al-Khalid Security Services visual daily-report playbook

Use this workflow for the Main site office until camera business-role mapping is physically re-confirmed.

## 1. Resolve the correct working-day window

Timezone is Asia/Karachi. Normal configured office hours are 8:00 AM → 7:00 PM, Monday through Friday.

"Yesterday" means the most recent completed configured working day before the current local business date. If the current date is Sunday or Monday, do not report Saturday/Sunday as "yesterday"; resolve the prior Friday.

## 2. Inventory the physical evidence

Use only the 8 canonical physical cameras. Hidden ONVIF MainStream/SubStream profile rows are transport history, not extra cameras.

For the target working-day window preserve:
- snapshot/event/evidence ID;
- canonical camera ID and physical channel;
- local capture time;
- evidence availability;
- camera/recorder coverage gaps.

Missing evidence is missing coverage, not proof of no activity.

## 3. Visually verify camera meaning before role-specific analytics

At the start of a review, inspect representative frames from all eight cameras and compare the visible scene with the tenant context.

Known business areas exist — Reception, Directors Office, Armory Gate, Admin Entrance — but the physical camera bindings are currently unconfirmed. Do not resurrect legacy mappings from hidden stream-profile names.

If a view is clearly and repeatedly identifiable, record it as a proposed mapping with evidence IDs for human confirmation. Until confirmed, keep role-specific claims unavailable.

## 4. Review complete camera sequences

For each camera, review the full available working-day sequence unless the report explicitly declares a sampling plan.

Record only direct visible facts relevant to office/security operations:
- visible presence and movement;
- opening/closing activity signals;
- access/entrance activity when the view is actually confirmed;
- waiting/dwell behavior where visible;
- after-hours presence;
- restricted-area access only for a confirmed restricted camera;
- camera angle, blind zones, glare, low light, blur, occlusion and persistent obstructions.

Do not identify people or infer intent/productivity.

## 5. Separate direct observations from derived patterns

Only after the image pass:
- build a timeline of visible activity;
- identify repeated opening/closing patterns;
- identify repeated after-hours presence;
- summarize visitor/reception flow only where camera role is confirmed;
- identify unusual dwell only from repeated/sustained visible evidence;
- combine recorder/camera health with visual coverage.

## 6. Treat mapping quality as part of analytics quality

A camera with an ambiguous role cannot support a role-specific KPI even if the image is clear. Recommendations may include:
- physically re-confirm and rename camera roles;
- re-angle a camera to cover an entrance/reception/restricted zone;
- clear persistent obstructions;
- improve low-light or glare conditions;
- repair recording/snapshot gaps.

## 7. Produce both daily artifacts

Write:
- `reporting/daily-reports/YYYY-MM-DD-summary.md`
- `reporting/daily-reports/YYYY-MM-DD-detailed.md`

The summary must be natural management language. The detailed report preserves per-camera evidence IDs, local times, coverage, mapping confidence, findings and recommendations.
