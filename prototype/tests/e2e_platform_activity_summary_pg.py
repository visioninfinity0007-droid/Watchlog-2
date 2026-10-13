#!/usr/bin/env python3
"""0169 platform activity summary on real Postgres (disposable CI DB only, never production).

Proves the database boundary the /admin/activity/ screen depends on:

  * only platform_owner / platform_admin get the summary; platform_support, a tenant owner, a
    signed-in user with no role and anon are refused (42501 / no EXECUTE);
  * each tenant row carries only that tenant's members, prompts, images, reports and agents
    (no cross-tenant counts), and p_tenant_id narrows to exactly one tenant;
  * last sign-in comes from auth.users.last_sign_in_at and is NULL (never invented) when a user
    never signed in; a tenant with nothing yet reports NULL timestamps and zero counts.

Assumes the full migration chain is applied (the CI integration job does this first).

    python prototype/tests/e2e_platform_activity_summary_pg.py
"""
from __future__ import annotations

import json
import os
import sys
import uuid

import psycopg

STEPS = []


def step(ok, name, detail=""):
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))


def connect():
    miss = [k for k in ("SUPABASE_DB_HOST", "SUPABASE_DB_USER", "SUPABASE_DB_PASSWORD") if not os.environ.get(k)]
    if miss:
        sys.exit("FATAL: e2e_platform_activity_summary_pg needs " + ", ".join(miss) + " (disposable integration DB)")
    return psycopg.connect(
        host=os.environ["SUPABASE_DB_HOST"], port=int(os.environ.get("SUPABASE_DB_PORT", 5432)),
        user=os.environ["SUPABASE_DB_USER"], password=os.environ["SUPABASE_DB_PASSWORD"],
        dbname=os.environ.get("SUPABASE_DB_NAME", "postgres"), connect_timeout=20, autocommit=True)


def main() -> int:
    conn = connect()
    q = lambda sql, *p: conn.execute(sql, p or None).fetchone()  # superuser seeding  # noqa: E731

    def claims(uid, role):
        conn.execute("select set_config('request.jwt.claims', %s, false)",
                     (json.dumps({"sub": (str(uid) if uid else None), "role": role}),))

    def as_role(pg_role, uid, sql, *p):
        claims(uid, pg_role)
        conn.execute(f"set role {pg_role}")
        try:
            return conn.execute(sql, p or None).fetchone()
        finally:
            conn.execute("reset role")

    def refused(pg_role, uid, sql, *p):
        try:
            as_role(pg_role, uid, sql, *p)
            return None
        except psycopg.Error as exc:
            return getattr(exc, "sqlstate", None) or type(exc).__name__

    if not q("select exists(select 1 from pg_proc where proname='wl_platform_activity_summary')")[0]:
        raise AssertionError("wl_platform_activity_summary missing — 0169 did not apply")

    sfx = uuid.uuid4().hex[:8]

    def user(email, signed_in=True):
        return q("insert into auth.users (email, last_sign_in_at) values (%s, %s) returning id",
                 email, "2026-10-12T08:30:00Z" if signed_in else None)[0]

    def tenant(name):
        return q("insert into tenants (name) values (%s) returning id", name)[0]

    def member(t, uid, role):
        conn.execute("insert into memberships (user_id, tenant_id, role) values (%s,%s,%s)", (uid, t, role))

    t_a, t_b, t_empty = tenant(f"Activity A {sfx}"), tenant(f"Activity B {sfx}"), tenant(f"Activity Empty {sfx}")
    a_owner, a_never = user(f"a-owner-{sfx}@watchlog.test"), user(f"a-never-{sfx}@watchlog.test", signed_in=False)
    b_owner = user(f"b-owner-{sfx}@watchlog.test")
    member(t_a, a_owner, "owner")
    member(t_a, a_never, "viewer")
    member(t_b, b_owner, "owner")

    # Tenant A: one conversation with two prompts and one answer. Tenant B: nothing but a member.
    conv = q("insert into ai_conversations (tenant_id, user_id, title) values (%s,%s,'q') returning id", t_a, a_owner)[0]
    for role in ("user", "assistant", "user"):
        conn.execute("insert into ai_messages (conversation_id, tenant_id, user_id, role, content) "
                     "values (%s,%s,%s,%s,'x')", (conv, t_a, a_owner, role))

    p_owner, p_admin, p_support = (user(f"p-{r}-{sfx}@watchlog.test") for r in ("owner", "admin", "support"))
    for uid, role in ((p_owner, "platform_owner"), (p_admin, "platform_admin"), (p_support, "platform_support")):
        conn.execute("insert into platform_admins (user_id, role) values (%s,%s)", (uid, role))
    outsider = user(f"outsider-{sfx}@watchlog.test")

    call = "select wl_platform_activity_summary(%s)"
    for label, uid in (("platform_support", p_support), ("tenant owner", a_owner), ("signed-in user with no role", outsider)):
        state = refused("authenticated", uid, call, None)
        step(state == "42501", f"{label} is refused the activity summary", f"sqlstate {state}")
    state = refused("anon", None, call, None)
    step(state is not None, "anon cannot execute the activity summary", f"error {state}")

    for label, uid in (("platform_owner", p_owner), ("platform_admin", p_admin)):
        out = as_role("authenticated", uid, call, None)[0]
        mine = {r["tenant_name"]: r for r in out["tenants"] if r["tenant_name"].endswith(sfx)}
        step(out["role"] == label and len(mine) == 3, f"{label} sees every tenant", f"{len(mine)} test tenants")

    out = as_role("authenticated", p_admin, call, None)[0]
    rows = {r["tenant_name"]: r for r in out["tenants"]}
    a, b, e = rows[f"Activity A {sfx}"], rows[f"Activity B {sfx}"], rows[f"Activity Empty {sfx}"]
    step(a["member_count"] == 2 and b["member_count"] == 1 and e["member_count"] == 0,
         "member counts are per tenant", f"{a['member_count']}/{b['member_count']}/{e['member_count']}")
    step(a["prompt_count"] == 2 and a["conversation_count"] == 1 and b["prompt_count"] == 0,
         "prompts and conversations are counted only for their own tenant")
    emails_a = {m["email"] for m in a["members"]}
    step(emails_a == {f"a-owner-{sfx}@watchlog.test", f"a-never-{sfx}@watchlog.test"}
         and all(m["email"] != f"b-owner-{sfx}@watchlog.test" for m in a["members"]),
         "a tenant's member list never contains another tenant's users")
    never = next(m for m in a["members"] if m["email"].startswith("a-never"))
    step(never["last_successful_sign_in_at"] is None, "a user who never signed in shows no sign-in time")
    step(e["last_successful_sign_in_at"] is None and e["last_prompt_at"] is None
         and e["last_stored_image_at"] is None and e["last_saved_report_date"] is None
         and e["prompt_count"] == 0, "an empty tenant reports nothing, not invented activity")

    one = as_role("authenticated", p_admin, call, t_b)[0]
    step([r["tenant_name"] for r in one["tenants"]] == [f"Activity B {sfx}"],
         "p_tenant_id narrows the summary to exactly that tenant")

    grants = q("select has_function_privilege('anon','public.wl_platform_activity_summary(uuid)','execute'),"
               " has_function_privilege('authenticated','public.wl_platform_activity_summary(uuid)','execute')")
    step(grants == (False, True), "EXECUTE: authenticated only (the role gate is inside)", str(grants))
    definer = q("select prosecdef, proconfig from pg_proc where proname='wl_platform_activity_summary'")
    step(definer[0] and any("search_path" in c for c in (definer[1] or [])),
         "SECURITY DEFINER with a fixed search_path")

    passed = sum(STEPS)
    print(f"\n  {passed}/{len(STEPS)} steps passed")
    return 0 if passed == len(STEPS) else 1


if __name__ == "__main__":
    sys.exit(main())
