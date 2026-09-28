# Chai Wala visual daily-report playbook

This is the tenant-specific evidence workflow for Chai Wala — Chota Bukhari. Use it before producing restaurant business metrics or recommendations.

## 1. Resolve the service day before looking at numbers

Use Asia/Karachi and the configured 4:00 PM → 4:00 AM overnight service window. The reporting date is the date on which the 4:00 PM opening occurs. "Yesterday" means the previous completed configured service day, not 12:00 AM → 12:00 AM.

## 2. Inventory every available raw snapshot

Query the full reporting window and preserve, for every image:
- snapshot/evidence ID;
- physical camera ID/name;
- local PKT capture time;
- whether the image bytes are available.

Count images per camera and identify the first/last image and any time gaps. Missing periods are missing coverage, never zero customer activity.

## 3. Start with a cross-camera orientation pass

Inspect one chronological cycle across all physical cameras to understand the business geometry and verify that the configured roles still match what is visibly in frame:
- Floor 1 / Floor 2 — dining floors;
- Shop Front — service handoff, not customer entrance;
- Kitchen — back-of-house pressure;
- Cash Counter — counter/staff activity, not customer queue count;
- Back Entrance — service access;
- Office View / Office Camera — office/security context.

Do not use hidden recorder transport profiles as cameras.

## 4. Then review the complete sequence camera-by-camera

Review **all available images** for the reporting window unless the report explicitly declares a sampling plan. For a full daily audit, do not silently thin the data.

### Dining floors
For each frame record only visually defensible:
- concurrent visible diners;
- occupied calibrated table anchors;
- visible party size per usable table anchor;
- visible food-present state;
- staff presence relevant to table service;
- clearing/reset state when clear;
- adjacent movable tables visibly combined for one party using a shared combined group;
- glare, overexposure, occlusion, obstruction and angle quality.

A movable table keeps its calibrated identity only while the visual evidence remains compatible with its anchor/zone. If movement makes identity uncertain, lower confidence and flag recalibration rather than guessing.

### Shop Front
Record visible staff, pickup/handoff pressure, ready-item dwell when visible, waiting staff and congestion. Never turn this view into footfall.

### Kitchen
Record visible staff/activity, relative kitchen pressure, station use, congestion and visible output. Do not infer food quality, order correctness or productivity.

### Cash Counter
Record whether the counter is visibly attended/active and visible staff interactions. Do not infer transaction count, sales, revenue or an off-frame customer queue.

### Back Entrance
Record service/delivery access, vehicle dwell and after-hours movement. It is not customer footfall.

### Office cameras
Record presence and unusual after-hours access only. Exclude these views from restaurant demand/service metrics.

## 5. Keep visual extraction separate from aggregation

First finish the per-frame visual pass. Only after that:
- build hourly visible-diner and occupied-table patterns;
- infer table sessions from occupancy transitions;
- calculate estimated covers from peak visible party size once per estimated session;
- mark a session served only when food becomes visibly present;
- calculate observed time to food from first visible occupied/seated evidence to first visible food;
- calculate minimum observed dwell only as a lower bound.

Do not use raw detector/event counts as restaurant KPIs.

## 6. Validate site-wide totals

A site-wide visible-diner or occupied-table total is allowed only when Floor 1 and Floor 2 have a sufficiently aligned observation for the same time bucket. Otherwise report floors separately.

## 7. Assess analytics quality before recommendations

Across repeated frames evaluate:
- direct bulbs/glare and blown highlights;
- occlusion between diners/tables;
- objects or fixtures blocking table zones;
- camera angle adequacy;
- lighting uniformity;
- people-count confidence;
- table-tracking confidence.

Confidence is not measured accuracy. Do not publish an accuracy percentage until representative Floor 1 and Floor 2 frames have been manually counted and compared with WatchLog.

## 8. Recommendations require repeated evidence

Examples:
- re-angle a camera only if angle/occlusion issues recur;
- shield/redirect a light only if glare/overexposure recurs;
- recalibrate table zones only when table tracking repeatedly becomes uncertain;
- staffing/service recommendations require repeated demand/service patterns and adequate coverage.

## 9. Produce two report artifacts

Write both files under `reporting/daily-reports/`:
- `YYYY-MM-DD-summary.md` — natural management brief;
- `YYYY-MM-DD-detailed.md` — camera-by-camera evidence, timeline, metrics, coverage, quality, recommendations and evidence IDs.

The final report must clearly separate direct observations, derived estimates and unsupported metrics.
