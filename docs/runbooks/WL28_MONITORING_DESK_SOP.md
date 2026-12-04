# Monitoring desk operating procedure ? WL-28

Status: proposed operational SOP, pending Salman/operations approval, named staffing and field rehearsal. This is not evidence that a monitoring shift is staffed.

## Coverage and shift ownership
- Assign a named operator and supervisor to each contracted site and agreed service window, with timezone, start/end, relief operator and escalation contact recorded. Use ticket site-scoped access, not shared platform administrator credentials.
- At start of shift, confirm personal sign-in, current site assignment, recorder reachability, latest received camera view, last persisted review, active alerts and outstanding tickets. A heartbeat alone does not prove camera coverage.
- For gaps in recorder/camera data, record the affected site, last known evidence time and observed health reason. Mark coverage unknown rather than clear or zero. Do not infer staff attendance, identities, intent or productivity from footage.
- Acknowledge assigned work separately from marking notifications read. Apply the configured site/severity SLA; do not silently extend deadlines on handover. Escalate urgent or overdue cases to the designated supervisor and use the approved emergency contact process if an immediate real-world safety concern is observed.
- For a verified service fault use a service-fault ticket; for a validated incident use incident promotion; for a client request use a customer-request ticket. Reuse the same source reference for a retry of the same request, not for a new occurrence.
- Keep evidence references site-scoped; add a concise factual note. Never copy credentials, private camera links, identities or unrelated tenant evidence into notes.
- Record resolution details, have a different authorized supervisor verify, then close. Explicitly publish a customer-safe resolution only after verification and closure.
- On handover, review unresolved critical and overdue items with the relief operator, record accepted responsibility through reassignment and acknowledgment, and note uncovered intervals. Reassignment does not change original SLA deadlines.
- No automatic penalty, employee attendance decision, or customer message is implied by opening a ticket.

## Field acceptance checklist
1. Confirm authorized local access and service window before visiting the site.
2. Verify site PC power, network and local recorder reachability; inspect each configured recorder separately. Do not expose recorder interfaces publicly.
3. Verify supported authentication and actual camera capture; do not reset or rotate credentials merely to clear an alert.
4. Record controlled restart / IP-change test only with site authorization, successful rediscovery, preserved recorder/camera identity, and resumed capture and upload.
5. Check sustained new review receipts, evidence availability and customer report coverage. Record actual gaps; do not claim success based solely on service health.
6. Supervisor signs off on the shift handover exercise, escalation receipt and closure verification.

## Current implementation boundary

Combined release code supports site-scoped ticket roles, audited grants, shift requirements, daily/weekly repeat previews, bounded atomic full-shift batch assignments, explicit start checklist, check-out with unresolved ticket references, independent supervisor handover acceptance and administrative release. Cross-site planned workload compares only explicitly selected supervised sites; unknown or unconfigured coverage is not zero. The roster is not payroll, attendance or proof of continuous monitoring. Ticket and notification delivery foundations exist; live provider/device delivery and named staffing approval remain outstanding. Actual production deployment and operational acceptance must be recorded separately. No new commercial service commitment is implied.
