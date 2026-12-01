# WL-32 / WL-34 / WL-35 — proposed pilot acceptance procedure

Status: procedure prepared; no field acceptance claimed. All criteria below are proposed, not customer-approved.

## 1. Authorization and site survey
Confirm customer/site owner, designated operator, allowed purpose, operating calendar, areas permitted to be monitored, retention, access roles, incident escalation contact and processing approval before installation. Do not record private areas or identify individuals. Register recorder and camera identities, approved local endpoints, firmware, camera role, view geometry, day/night quality, network and power arrangement, local storage, update/rollback version and maintenance contact. Store credentials in the authorized local credential store, not this checklist. No public recorder ports or cross-tenant routes.

## 2. Retail pilot
Map entrance, sales floor, product area, checkout/queue, receiving and storage to actual authorized camera IDs. Set business hours and document which metrics are enabled, disabled or calibration-gated. Validate per-camera evidence freshness, night/day image quality, occlusion and connectivity. For directional counting use a calibrated line and manually counted aggregate passages; for queue length use an approved waiting zone and synchronized manual aggregate counts. Do not call movement sales, visitors, transactions or unique footfall. Queue duration requires a validated method and uncertainty; visible shelf exceptions need approved reference conditions and authorized inventory corroboration. Record checkout-area availability as observed only, not staffing or performance. For ERP compare authorized records with the same time window and zone; do not infer quantities from pictures.

Record the ground truth, system result, absolute error, missing intervals and evidence IDs for each test window. Proposed initial acceptance: every required role mapped; no missing observation reported as zero; no cross-site evidence; directional and queue counts assessed against agreed tolerance on multiple representative windows including congestion and quiet periods. The customer must approve numeric thresholds and minimum sample counts before judging success. Exercise an evidence-backed exception, ticket assignment, acknowledgment, independent verification, closure and customer-safe resolution. Demonstrate home, analytics and daily/weekly reports; check that incomplete data stays labelled. Capture screenshots and sign-offs with authorized personnel.

## 3. Eight-camera site association proposal
Use the following eight placeholders in a site survey, not assumed real installations.

| Slot | Approved camera ID / recorder ID | Area and purpose | Permission | Network and view | Result |
|---|---|---|---|---|---|
| 1 | TBD | TBD | Pending | Pending | Not tested |
| 2 | TBD | TBD | Pending | Pending | Not tested |
| 3 | TBD | TBD | Pending | Pending | Not tested |
| 4 | TBD | TBD | Pending | Pending | Not tested |
| 5 | TBD | TBD | Pending | Pending | Not tested |
| 6 | TBD | TBD | Pending | Pending | Not tested |
| 7 | TBD | TBD | Pending | Pending | Not tested |
| 8 | TBD | TBD | Pending | Pending | Not tested |

Begin with one explicitly authorized camera. Verify isolation, capture and ingestion, visible common-area coverage and maintenance responsibility before expanding. Use only approved common-area, waste-collection or access-road purposes where relevant. Review a representative incident and coverage gap, verify ticket scope and customer-safe report. Never implement biometric tracking, personal watchlists or individual behavior profiling. Confirm retention, access and deletion procedures.

## 4. Guard-post observations
An approved guard-post camera must actually cover the configured post zone. Record exact evidence references, sampling time and whether a visible person was observed in the approved area, without identifying whether that person is a specific guard. A broad view or missing/unclear image is not proof of an empty post. A confirmed empty sample is a point observation, not absence throughout a shift. Uniform/equipment review requires explicitly approved visible checklist and sufficient visibility. Classify observed compliance, candidate exception, insufficient visibility, unavailable evidence, human-verified exception. Human reviewer must verify any candidate and preserve the evidence before an operational ticket; no automatic penalty, attendance or disciplinary decision. Test obscured image, wrong zone, unavailable camera, clear compliant sample and clear candidate, including independent supervisor verification. Do not enable these specialized metrics until their implementation and site-specific validation are complete.

## 5. Acceptance receipt
Record actual date, site, installed agent version, recorder/camera identity references, approved scope, agreed thresholds, test evidence, measured results, coverage gaps, release commit, rollback procedure, open issues and authorized customer/operations acceptance. Run the sustained 24-hour cycle before closing the pilot. Separate physical installation and monitoring acceptance from local fixture results.
