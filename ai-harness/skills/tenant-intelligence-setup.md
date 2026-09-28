# Skill — Tenant Intelligence Setup

Trigger: configure WatchLog intelligence/reporting for a tenant/site, customize a new vertical, or reconcile an existing tenant context.

## Inputs
- tenant/site name or ID;
- canonical Git access;
- production database access;
- active-agent and camera inventory.

Do not ask the user to repeat facts available from Git or the database.

## Procedure

1. Inspect canonical Git and production DB before planning.
2. Determine the site type. Reuse an implemented policy such as office.yaml or restaurant.yaml. If none exists, create the reusable site-type policy first.
3. Understand stable business context: hours, working days, overnight/service-day behavior, business areas, sensitive areas, owner priorities, meaningful metrics and unsupported metrics.
4. Validate camera reality using canonical physical cameras only. If labels/mapping are uncertain, inspect current images and record mapping confidence rather than guessing.
5. Create ai-harness/tenants/<tenant-site>/context.yaml inheriting the site-type policy.
6. Create reporting/README.md, reporting/methods/visual-snapshot-analysis.md and reporting/daily-reports/README.md.
7. Define Today, Yesterday, Last 7 days and Last 30 days. Yesterday always means the latest completed configured working/service day.
8. Align site_business_context with the same semantic contract and report-layout profile.
9. Align customer AI. It should read like a natural management brief, separate observed/estimated/unsupported facts, and surface repeated evidence-backed recommendations.
10. Validate authorization, report dates, camera inventory, portal tabs, migration numbering and coverage truth.
11. Compare any mirror/handoff repo against canonical. Classify each difference as ported, already present/newer, or intentionally superseded.

## Visual setup pass

For analytics-heavy sites, inspect representative images for:
- camera role/area mapping;
- glare/overexposure;
- obstruction/occlusion;
- camera angle/blind spots;
- count/tracking confidence;
- business objects/areas relevant to the site type.

Never publish an accuracy percentage from model confidence alone. Accuracy requires human-ground-truth comparison.

## Deliverables

- reusable site-type policy;
- tenant context.yaml;
- reporting tree;
- reproducible visual-analysis method;
- report-window semantics;
- aligned runtime context;
- customer-facing report profile;
- recommendations in reports;
- canonical Git reconciliation record.
