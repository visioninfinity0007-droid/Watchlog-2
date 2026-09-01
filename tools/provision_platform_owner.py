#!/usr/bin/env python3
"""Provision or promote the first WatchLog platform owner.

This is an operator tool, never a browser/admin RPC. It uses database-owner
credentials to grant the platform role. If the Auth user does not yet exist it
can create one through Supabase's server-side Admin Auth endpoint, but only
when a project secret key is present.

Examples:

  # Promote an existing WatchLog login
  python tools/provision_platform_owner.py --email owner@example.com

  # Create Auth user if missing, then promote it. If WATCHLOG_ADMIN_PASSWORD is
  # unset a strong temporary password is generated and printed once.
  python tools/provision_platform_owner.py --email owner@example.com --create-if-missing

Required DB env: SUPABASE_DB_HOST, SUPABASE_DB_PORT, SUPABASE_DB_USER,
SUPABASE_DB_PASSWORD, SUPABASE_DB_NAME.
Creation also requires SUPABASE_URL and SUPABASE_SECRET_KEY.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_env() -> dict[str, str]:
    env = dict(os.environ)
    for candidate in (ROOT / ".env", ROOT / "prototype" / ".env"):
        if not candidate.exists():
            continue
        for raw in candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env.setdefault(key.strip(), value.strip().strip('"').strip("'"))
    return env


ENV = load_env()


def dsn() -> str:
    needed = ["SUPABASE_DB_HOST", "SUPABASE_DB_USER", "SUPABASE_DB_PASSWORD"]
    missing = [key for key in needed if not ENV.get(key)]
    if missing:
        raise RuntimeError("missing database configuration: " + ", ".join(missing))
    return (
        f"postgresql://{ENV['SUPABASE_DB_USER']}:{ENV['SUPABASE_DB_PASSWORD']}"
        f"@{ENV['SUPABASE_DB_HOST']}:{ENV.get('SUPABASE_DB_PORT', '5432')}"
        f"/{ENV.get('SUPABASE_DB_NAME', 'postgres')}"
    )


def valid_email(value: str) -> str:
    email = value.strip().lower()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise ValueError("a valid email address is required")
    return email


def find_auth_user(conn, email: str):
    row = conn.execute(
        "select id, email, email_confirmed_at is not null from auth.users where lower(email)=lower(%s)",
        (email,),
    ).fetchone()
    return row


def create_auth_user(email: str):
    import requests

    base = (ENV.get("SUPABASE_URL") or "").rstrip("/")
    key = ENV.get("SUPABASE_SECRET_KEY") or ""
    if not base or not key:
        raise RuntimeError(
            "Auth user does not exist. Creation requires SUPABASE_URL and SUPABASE_SECRET_KEY; "
            "otherwise sign up once through the WatchLog portal and rerun this tool."
        )

    password = ENV.get("WATCHLOG_ADMIN_PASSWORD") or secrets.token_urlsafe(20)
    payload = {
        "email": email,
        "password": password,
        "email_confirm": True,
        "user_metadata": {"platform_account": True},
    }
    response = requests.post(
        f"{base}/auth/v1/admin/users",
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
        data=json.dumps(payload),
        timeout=30,
    )
    if response.status_code not in (200, 201):
        raise RuntimeError(f"Supabase Auth create failed HTTP {response.status_code}: {response.text[:300]}")
    body = response.json()
    user_id = body.get("id") or (body.get("user") or {}).get("id")
    if not user_id:
        raise RuntimeError("Supabase Auth returned no user id")
    return user_id, password


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--email", required=True, help="WatchLog login to promote")
    parser.add_argument(
        "--create-if-missing",
        action="store_true",
        help="create the Supabase Auth login server-side when it does not exist",
    )
    args = parser.parse_args()

    try:
        email = valid_email(args.email)
        import psycopg

        created_password = None
        with psycopg.connect(dsn(), sslmode="require", connect_timeout=20, autocommit=True) as conn:
            exists = conn.execute("select to_regclass('public.platform_admins')").fetchone()[0]
            if not exists:
                raise RuntimeError("platform_admins does not exist; apply migrations through 0029 first")

            user = find_auth_user(conn, email)
            if not user:
                if not args.create_if_missing:
                    raise RuntimeError(
                        "no Supabase Auth user with that email. Sign up through the portal or rerun with "
                        "--create-if-missing when SUPABASE_SECRET_KEY is configured."
                    )
                user_id, created_password = create_auth_user(email)
                user = find_auth_user(conn, email)
                if not user:
                    # Auth and Postgres are the same project, but give the insert a
                    # deterministic fallback if the catalog view is momentarily stale.
                    user = (user_id, email, True)

            user_id = user[0]
            conn.execute(
                """insert into public.platform_admins(user_id, role, active, created_by)
                   values (%s, 'platform_owner', true, %s)
                   on conflict (user_id) do update
                     set role='platform_owner', active=true""",
                (user_id, user_id),
            )
            check = conn.execute(
                "select role, active from public.platform_admins where user_id=%s", (user_id,)
            ).fetchone()
            if check != ("platform_owner", True):
                raise RuntimeError(f"verification failed: {check!r}")

        print("Platform owner provisioned and verified")
        print(f"  email: {email}")
        print("  role:  platform_owner")
        if created_password:
            print(f"  temporary password: {created_password}")
            print("  Change this password after the first successful login.")
        else:
            print("  password: unchanged (existing WatchLog login)")
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
