# Admin management workspace rollout

This ports the approved local review interface to the native Next.js portal. Existing authenticated admin pages, customer commercial forms, support, WhatsApp pairing and capacity actions remain in place. No local preview SSH connection, credentials, customer snapshot JSON, or synthetic figures are committed.

## Release sequence
1. Merge only after repository CI is green. This branch adds migration 0239; 0238 was reserved on a separate remote branch when checked. Recheck upstream migration numbering and live ledger before applying.
2. Follow DATABASE_MIGRATIONS.md with a verified backup, ledger reconciliation, and authorization checks. Apply 0239 deliberately; it adds two role-guarded RPCs and no application data writes other than audited conversation access when explicitly requested.
3. Deploy only the portal via the normal Coolify workflow. Confirm deployed image revision, admin login and routes, ordinary tenant access denial, report isolation, and conversation access auditing.
4. Rollback: redeploy prior portal revision. New additive functions can remain unused; if necessary revoke authenticated EXECUTE and drop only these two functions after dependency review. Never reset existing data.

## Verification performed
- Native Next.js production static build completed (53 pages; pre-existing restaurant CSS autoprefixer warning).
- Five portal contract tests passed: customer language, design system, auth flow, alignment, AI-first production.
- Candidate SQL executed inside a rollback-only transaction on the actual self-hosted database: anonymous execute privileges absent; missing admin rejected; valid admin overview and scoped report, delivery, analytics, conversation list returned; mismatched tenant/site denied; conversation without reason denied. All candidate DDL and test audit writes rolled back. No live migration applied by that test.
- New production frontend not yet authenticated-browser tested; separate earlier local preview smoke checks are not evidence of production integration.
- The management overview groups established customers by presence of a configured canonical camera or installer, excludes clearly labelled prototype/sample accounts, and retains setup accounts in the native directory. This is operational grouping, not permanent CRM classification or account deletion.

## Outstanding
- Actual server-issued onboarding codes and authenticated AKS CRM lead sync, with deduplication and retry.
- WhatsApp conversations from a verified WatchLog gateway/contact mapping; portal conversations are separate.
- Agreed recurring revenue pricing, expanded analytics catalog/authorized writes, PDF download, direct remote operations. Capacity continues to use existing native capacity screen.
- Full authenticated UI regression, deployment and live verification.
