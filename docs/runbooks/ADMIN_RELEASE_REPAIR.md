# Admin release repair — 26 November 2026

## Release sequence
This is a follow-up to PR #220, not a replacement admin or a tenant portal rewrite. Migration 0239 was already committed in main but absent from the self-hosted production database while its frontend was deployed. The operator applied the exact migration, recorded normalized SHA bc822b7d43703a97fa272b39e3572cc9b286a527066bbd6ba6bc6ef213dd6d23 and notified PostgREST. Schema and migration-ledger backups are protected on the production host. A full data backup is not implied; the two migrations are additive and do not rewrite customer data.

0241 adds guarded administrator creation for an existing verified, unassigned owner (no temporary passwords), site enrollment codes, installation inventory, an audited recurring monthly rate ledger and a business schedule/profile editor. Apply 0241 in a bounded transaction and record its exact normalized hash BEFORE deploying this frontend. 0240 is reserved on a separate branch; never replay or renumber unrelated migrations.

## Verified candidate
- Production 0239 live DB tests: 11 sites returned, scoped report/detail, analytics, delivery, non-admin and cross-tenant rejection.
- 0241 rollback-only SQL tests in authorized database: 69 installer registrations, verified owner creation, membership/code binding, duplicate rejection, rate validation, cross-site denial, overnight business context and no direct anonymous table access. No test accounts, rates, profiles or codes retained.
- Next.js final static build: 53 pages. Thirteen existing regression suites passed. Migration lint passed.
- Isolated browser fixture test: overview/rate display, customer creation form, site enrollment route, customer report reader, analytics profile/catalogue, communications delivery view, installer inventory and rate edit prefill. No runtime exceptions. This test makes no production calls; live authenticated browser access remains a separate release check.
- Admin customer workspace is now tabbed; directory separates established accounts from setup/historical records. Existing customer account, support, billing and audit controls retained. Actual recurring amounts must be entered by authorized administrators; no rates invented. Catalogue is generated from canonical six site-type YAML metric_status sections, not a claim that capabilities are active.

## Pending
AKS CRM automatic lead sync, verified WhatsApp conversation history, field-validated rule/calibration editing, remote installer control, PDF access, comprehensive live authenticated UI QA and any legacy visual polish remain open. Do not call the admin product complete.

## Rollback
If the new UI fails, redeploy the previous known-good portal image; 0239 can remain because current production uses it. 0241 is additive; leave data in recurring charges intact. Revoke new function EXECUTE if needed while repairing. Do not drop recorded customer rates, enrollment or audit history. The operator must verify deployed commit and API schema after rollout.

Regenerate catalogue when industry policies change: read each of office, school, restaurant, retail, factory, warehouse YAML metric_status mappings and emit JSON arrays of key plus status/evidence fields into portal/app/admin/capability-catalogue.generated.json.
