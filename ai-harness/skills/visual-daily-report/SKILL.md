---
name: watchlog-visual-daily-report
description: >
  Produce an auditable tenant daily report only after visually reviewing the raw
  WatchLog image evidence according to the tenant context and site-type policy.
trigger: "Analyze WatchLog snapshots and create the daily report for <tenant/site>"
---

# WatchLog visual daily report

## Non-negotiable rule

When the user asks for visual analysis, **do not build the business report from existing detector/event/AI summary counts first**. Visually inspect the raw images and preserve evidence IDs/times. Existing structured data may be used later for reconciliation, not as a substitute for the requested visual pass.

## Workflow

1. Read `ai-harness/WATCHLOG.md`, the relevant site-type policy and the tenant's `context.yaml`.
2. Read the tenant's `analysis/image-analysis-playbook.md`.
3. Resolve the requested business window. "Yesterday" means the latest completed configured working/service day.
4. Query the full raw image inventory for that window and group by canonical physical camera.
5. Record expected/observed cameras, image counts, first/last timestamps and gaps.
6. Inspect an initial chronological cross-camera cycle to understand the scene geometry.
7. Inspect the complete sequence camera-by-camera unless an explicit sampling method is declared.
8. Extract visible facts using the tenant/site-type contract. Do not infer identity, demographics, intent, sales, revenue or other forbidden metrics.
9. Assess analytics quality and camera/mapping limitations.
10. Only then aggregate time patterns, sessions or derived metrics.
11. Reconcile with structured WatchLog observations if they exist and disclose meaningful disagreement.
12. Write:
   - `ai-harness/tenants/<slug>/reporting/daily-reports/YYYY-MM-DD-summary.md`
   - `ai-harness/tenants/<slug>/reporting/daily-reports/YYYY-MM-DD-detailed.md`
13. Put material recommendations in both the detailed report and the management summary. Recommendations must name the evidence/coverage limitation that supports them.
14. If the visual pass is incomplete, say so and do not publish a completed daily report.

## Report tone

Write for a business owner/manager. Prefer:
- "Floor 2 carried more visible dining activity after 9 PM."
- "The Armory camera mapping is not yet confirmed, so restricted-area activity cannot be attributed reliably."

Avoid:
- "The canonical RPC dataset indicates..."
- "The vision pipeline emitted..."
- robotic confidence boilerplate when evidence is actually clear.

Be concise, specific, and operational.
