# Platform administrator provisioning

WatchLog platform administration is intentionally separate from customer tenant roles. A tenant `owner` cannot see cross-tenant data. Platform access comes only from `public.platform_admins` and is granted by an operator with database-owner authority.

## Roles

- `platform_owner`: commercial overrides plus platform-admin management.
- `platform_admin`: tenant operations and trial management.
- `platform_support`: cross-tenant read/support visibility only.

Do not grant a platform role just because somebody is a tenant owner.

## First platform owner

1. Apply database migrations through `0029_platform_admin.sql` (and all later migrations in order).
2. Ensure the person already has a WatchLog Auth login, or configure `SUPABASE_SECRET_KEY` so the operator tool may create one.
3. From a secure operator machine with the WatchLog `.env` available:

```bash
python tools/provision_platform_owner.py --email owner@example.com
```

To create the Auth login when missing:

```bash
python tools/provision_platform_owner.py --email owner@example.com --create-if-missing
```

If `WATCHLOG_ADMIN_PASSWORD` is not set, the tool generates a strong temporary password and prints it once. Transfer it through a private channel and change it after first login. Never commit the password or paste it into a ticket.

## Verify

Sign in through the normal WatchLog `/login/` page. The entry router calls `wl_platform_me()` and sends an active platform administrator to `/admin/`.

From a signed-in platform account, verify these pages load:

- `/admin/`
- `/admin/tenants/`
- `/admin/operations/`
- `/admin/billing/`
- `/admin/audit/`
- `/admin/admins/`

Then run the live denial gate using an ordinary tenant-owner login:

```bash
python prototype/tests/test_platform_admin_authz.py
```

That user must receive no platform role and no cross-tenant admin data.

## Add or change another platform administrator

A `platform_owner` can use **Platform > Admins**. Role changes are written to the platform audit log. Keep at least one active `platform_owner`; the database function refuses to remove the last owner.

## Recovery

If every UI administrator is locked out but the database is healthy, rerun `tools/provision_platform_owner.py` for a known Auth user. It is idempotent and promotes/reactivates that user as `platform_owner`.

If the Auth user itself is inaccessible, use the Supabase Auth administrative recovery path first, then rerun the provisioner. Do not insert hand-crafted rows into `auth.users`.

## Security notes

- There is no one-click tenant deletion in the platform UI.
- There is no silent customer impersonation feature.
- Cross-tenant writes require an operator reason and are audited.
- Paid-state overrides are `platform_owner` only and flow through WatchLog's authoritative billing writer.
- Agent secrets are never returned by platform read APIs.
