# WatchLog backup and recovery acceptance

This runbook defines release evidence, not authorization to access or mutate production. A source merge, a backup file, and a successful disposable-fixture restore are different milestones. No production migration or service activation may be called ready based only on synthetic evidence.

## Ownership and scope

The release owner identifies the exact approved deployment, database instance/version, current migration ledger, deployed service image revisions, storage dependencies and authorized recovery operator. Verify the actual environment rather than relying on historical host/project names. Agree a maintenance window, recovery-point and recovery-time targets, storage capacity, write coordination and stop criteria. Preserve the old running images until acceptance. Do not share credentials, customer rows, images, or backup contents in a release comment.

## Evidence required before activation

| Check | Required evidence | Pass condition |
|---|---|---|
| Target identity | UTC time, environment identity, server version, candidate full SHA, current service image IDs | Target and intended revision independently match |
| Backup completeness | Authorized backup manifest covering database, required roles/grants, schema/ledger, private media/storage and critical configuration; integrity digests and protected storage location | Required components accounted for; no plaintext secret in receipt |
| Freshness | Capture time, consistency boundary, write coordination, agreed RPO | Backup valid for this release and within approved RPO |
| Restore rehearsal | Isolated approved recovery environment matching relevant database/runtime versions; network and outbound workers contained | Restore completes with no unexplained errors; no live customer delivery |
| Restored integrity | Schema and normalized ledger, table/row reconciliation, owners, effective ACLs/RLS, required functions and representative authorized workflows | No unexplained drift, data loss or authorization gap |
| Upgrade rehearsal | Exact source revision and pending migration list, migration receipt and rollback/stop checks on approved recovery target | All intended migrations applied exactly once; ledger consistent; failed changes not reported applied |
| Recovery timing | Measured restore time and validated recovery point | Meets approved RTO/RPO |
| Release decision | Named authorized owner, timestamp, evidence references and explicit decision | No missing critical gate, no unapproved exception |

Do not confuse a successful archive listing or checksum with a restore. An incomplete restore, missing roles/auth records, or stale backup is a failed or unknown gate. Record unavailable evidence as unknown, not pass. The atomic migration runner protects individual SQL/ledger transactions; it does not replace recovery evidence.

## Release and rollback decision

Follow DEPLOYMENT.md and DATABASE_MIGRATIONS.md only within the authorized environment. After the above gates pass, verify the actual migration ledger and service revisions after each approved release stage. Do not activate services requiring a newer schema against the older schema. Verify tenant isolation, anonymous denial, customer/admin smoke, report/notification idempotency, and the configured monitoring cycle. Keep external delivery and other side effects disabled in isolated rehearsal. If a stage fails, stop, preserve diagnostic evidence, and let the authorized recovery owner choose a compatible prior image or approved recovery path. Never assume restoring an old database over newer customer writes is harmless. Reconcile any post-backup writes before a recovery decision.

## Current evidence boundary (2026-12-04)

A synthetic PostgreSQL 17.6 fixture backup and restore was previously exercised at b2406505; later exact-schema integration and atomic migration tests passed on a disposable fixture. These establish local engineering behavior only. The recorded production ledger reconciliation showed 260 matching files, 25 pending (0265-0289), one historical ledger-only entry (0236), no drift. It is not a fresh production status. Production backup freshness, production-compatible restore and rollout remain unverified. Do not treat this document as a completed production recovery receipt.
