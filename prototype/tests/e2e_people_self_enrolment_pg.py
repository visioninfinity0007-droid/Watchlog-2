#!/usr/bin/env python3
"""People module: staff add themselves through an invite link (0215) — real Postgres.

Self-contained and rolled back. Proves: an invite needs the module on; the link opens for anyone
(anon) and names the company and site; a submission needs consent, the typed name, and 1-5 real
photos; it lands in THAT tenant's list as waiting for approval, inactive, so it is not recognised and
not on attendance; its photos are still checked for a face; the owner sees the photos and approves
(recognised from then) or rejects (deleted with photos); a revoked or expired link closes; anon
cannot reach the owner functions; another tenant cannot review or see the photos.
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

ENV = {}
env_path = ROOT.parent / ".env"
for line in env_path.read_text(errors="ignore").splitlines() if env_path.exists() else []:
    m = re.match(r"^([A-Za-z0-9_]+)=(.*)$", line)
    if m:
        ENV.setdefault(m.group(1), m.group(2).strip().strip('"').strip("'"))
for k in ("SUPABASE_DB_HOST", "SUPABASE_DB_PORT", "SUPABASE_DB_USER",
          "SUPABASE_DB_PASSWORD", "SUPABASE_DB_NAME"):
    if os.environ.get(k):
        ENV[k] = os.environ[k]

import psycopg  # noqa: E402

STEPS: list[bool] = []
JPEG = "/9j/4AAQSkZJRgABAQ=="          # starts ff d8 ff e0
PNG = "iVBORw0KGgoAAAANSUhEUg=="        # 89 50 4e 47 0d 0a 1a 0a
TEXT = "aGVsbG8gd29ybGQ="                # 'hello world'


def step(ok: bool, name: str, detail: str = "") -> None:
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def emb(seed: int) -> list[float]:
    v = [math.sin(seed * (i + 1)) for i in range(128)]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def run() -> int:
    dsn = dict(host=ENV["SUPABASE_DB_HOST"], port=int(ENV.get("SUPABASE_DB_PORT", 5432)),
               user=ENV["SUPABASE_DB_USER"], password=ENV["SUPABASE_DB_PASSWORD"],
               dbname=ENV.get("SUPABASE_DB_NAME", "postgres"), connect_timeout=30, autocommit=False)
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            def one(sql, *params):
                return cur.execute(sql, params or None).fetchone()

            def as_role(role, uid, sql, *params):
                cur.execute("savepoint s")
                claims = {"role": role} if uid is None else {"sub": str(uid), "role": role}
                cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps(claims),))
                cur.execute(f"set local role {role}")
                try:
                    row = cur.execute(sql, params or None).fetchone()
                except psycopg.Error as e:
                    cur.execute("rollback to savepoint s")
                    cur.execute("reset role")
                    return ("ERROR", str(e).splitlines()[0])
                cur.execute("reset role")
                cur.execute("release savepoint s")
                return row

            def as_auth(uid, sql, *params):
                return as_role("authenticated", uid, sql, *params)

            def as_anon(sql, *params):
                return as_role("anon", None, sql, *params)

            submit = "select wl_people_invite_submit(%s,%s,%s::text[],%s,%s,%s,%s)"

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),'self@watchlog.test') returning id")[0]
            ten = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Self Co", "Self Site")[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            desk = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'2','Office','office_floor',true) returning id""", ten, site)[0]

            r = as_auth(owner, "select wl_create_people_invite(%s,'staff',14,'Office staff')", site)
            step(r[0] == "ERROR" and "turn on people recognition" in r[1], "an invite needs the module on", str(r))
            as_auth(owner, "select wl_set_people_module(%s,true,true)", site)
            inv = as_auth(owner, "select wl_create_people_invite(%s,'staff',14,'Office staff')", site)[0]
            tok = inv["token"]
            step(re.fullmatch(r"[0-9a-f]{64}", tok) is not None and inv["label"] == "Office staff",
                 "the owner gets a 64-character link token", tok)

            info = as_anon("select wl_people_invite_info(%s)", tok)[0]
            step(info["valid"] is True and info["company"] == "Self Co" and info["site"] == "Self Site",
                 "anyone with the link sees the company and site", json.dumps(info, default=str))
            step(as_anon("select wl_people_invite_info(%s)", "0" * 64)[0] == {"valid": False, "reason": "unknown"}
                 and as_anon("select wl_people_invite_info(%s)", "x")[0]["valid"] is False,
                 "a wrong or malformed token opens nothing")

            r = as_anon(submit, tok, "Ahmed Khan", [JPEG], False, "Ahmed Khan", None, None)
            step(r[0] == "ERROR" and "consent" in r[1], "consent is required", str(r))
            r = as_anon(submit, tok, "Ahmed Khan", [JPEG], True, "Someone Else", None, None)
            step(r[0] == "ERROR" and "type your full name" in r[1], "the typed signature must match the name", str(r))
            r = as_anon(submit, tok, "Ahmed Khan", [], True, "Ahmed Khan", None, None)
            step(r[0] == "ERROR" and "at least one photo" in r[1], "a photo is required", str(r))
            r = as_anon(submit, tok, "Ahmed Khan", [TEXT], True, "Ahmed Khan", None, None)
            step(r[0] == "ERROR" and "JPEG or PNG" in r[1], "only real photos are accepted", str(r))
            r = as_anon(submit, tok, "Ahmed Khan", [JPEG] * 6, True, "Ahmed Khan", None, None)
            step(r[0] == "ERROR" and "at most 5" in r[1], "at most five photos", str(r))

            ok = as_anon(submit, tok, "Ahmed  Khan", [JPEG, PNG], True, "ahmed khan", "E-7", "0300 1234567")[0]
            step(ok["ok"] is True and ok["name"] == "Ahmed Khan" and ok["company"] == "Self Co", "a complete submission is accepted", json.dumps(ok))
            r = as_anon(submit, tok, "Ahmed  Khan", [JPEG], True, "Ahmed Khan", None, None)
            step(r[0] == "ERROR" and "already sent" in r[1], "the same person cannot send twice while waiting", str(r))

            p = one("""select id, tenant_id, active, enrol_status, employee_ref, phone, site_ids, consent_recorded_by, consent_note,
                              display_name from people where invite_id=%s""", inv["id"])
            ahmed = p[0]
            step(str(p[1]) == str(ten) and p[9] == "Ahmed Khan" and p[2] is False and p[3] == "pending" and p[4] == "E-7" and p[5] == "0300 1234567"
                 and p[6] == [site] and p[7] is None and "signed" in p[8],
                 "it lands in this tenant's list, inactive and waiting for approval, with the consent note",
                 json.dumps([str(x) for x in p]))

            photos = one("select array_agg(id order by id), array_agg(content_type order by id) from person_photos where person_id=%s", ahmed)
            jobs = one("select wl_people_worker_jobs(20, 1)")[0]
            step(set(photos[0]) <= {x["id"] for x in jobs["photos"]} and photos[1] == ["image/jpeg", "image/png"],
                 "the photos are still checked for a face", json.dumps(photos[1]))
            one("select wl_people_worker_save_photo(%s,'enrolled',null,%s::real[])", photos[0][0], emb(1))
            one("select wl_people_worker_save_photo(%s,'no_face',null,null)", photos[0][1])
            tpl = one("select wl_people_worker_templates(%s,%s)", ten, site)[0]
            step(tpl["people"] == [], "not recognised while waiting for approval")
            att = as_auth(owner, "select wl_my_attendance(%s,null)", site)[0]
            step(all(x["person_id"] != str(ahmed) for x in att["people"]), "not on attendance while waiting")

            mine = [x for x in as_auth(owner, "select wl_my_people(%s)", site)[0] if x["id"] == str(ahmed)][0]
            step(mine["enrol_status"] == "pending" and mine["self_enrolled"] is True and mine["photos_enrolled"] == 1
                 and mine["photos_problem"] == 1, "the owner sees who is waiting and which photos work", json.dumps(mine, default=str)[:300])
            ph = as_auth(owner, "select wl_my_person_photos(%s)", ahmed)[0]
            step(len(ph) == 2 and ph[0]["image_b64"].startswith("/9j/") and ph[1]["status"] == "no_face",
                 "the owner can look at the photos sent")

            other = one("insert into auth.users(id,email) values (gen_random_uuid(),'self-other@watchlog.test') returning id")[0]
            as_auth(other, "select wl_bootstrap_tenant(%s,%s)", "Other Co", "Other Site")
            r1 = as_auth(other, "select wl_review_self_enrolment(%s,true,null)", ahmed)
            r2 = as_auth(other, "select wl_my_person_photos(%s)", ahmed)
            step(r1[0] == "ERROR" and r2[0] == "ERROR", "another tenant cannot approve or see the photos", str([r1, r2]))
            r1 = as_anon("select wl_create_people_invite(%s,'staff',14,null)", site)
            r2 = as_anon("select wl_my_person_photos(%s)", ahmed)
            r3 = as_anon("select wl_review_self_enrolment(%s,true,null)", ahmed)
            step(all(x[0] == "ERROR" for x in (r1, r2, r3)), "anon reaches only the link functions", str([r1[1], r2[1], r3[1]]))

            as_auth(owner, "select wl_review_self_enrolment(%s,true,%s::uuid[])", ahmed, [str(desk)])
            p = one("select active, enrol_status, work_camera_ids from people where id=%s", ahmed)
            tpl = one("select wl_people_worker_templates(%s,%s)", ten, site)[0]
            step(p == (True, "approved", [desk]) and [x["person_id"] for x in tpl["people"]] == [str(ahmed)],
                 "approved: active, work area set, recognised from now", json.dumps([str(x) for x in p]))

            as_anon(submit, tok, "Bilal", [JPEG], True, "Bilal", None, None)
            bilal = one("select id from people where invite_id=%s and display_name='Bilal'", inv["id"])[0]
            as_auth(owner, "select wl_review_self_enrolment(%s,false,null)", bilal)
            left = one("select (select count(*) from people where id=%s), (select count(*) from person_photos where person_id=%s)", bilal, bilal)
            step(left == (0, 0), "rejected: deleted with the photos", str(left))
            log = one("""select array_agg(action order by id) from people_audit where tenant_id=%s
                          and action in ('create_invite','self_enrol','approve_self_enrol','reject_self_enrol')""", ten)[0]
            step(log == ["create_invite", "self_enrol", "approve_self_enrol", "self_enrol", "reject_self_enrol"],
                 "every step is logged", json.dumps(log))

            lst = as_auth(owner, "select wl_my_people_invites(%s)", site)[0]
            step(lst[0]["submitted"] == 1 and lst[0]["waiting"] == 0 and lst[0]["active"] is True,
                 "the owner's link list counts what came in", json.dumps(lst[0], default=str)[:200])
            as_auth(owner, "select wl_revoke_people_invite(%s)", inv["id"])
            step(as_anon("select wl_people_invite_info(%s)", tok)[0]["reason"] == "revoked"
                 and as_anon(submit, tok, "Cyrus", [JPEG], True, "Cyrus", None, None)[0] == "ERROR",
                 "a revoked link closes")
            inv2 = as_auth(owner, "select wl_create_people_invite(%s,'regular_visitor',1,null)", site)[0]
            cur.execute("update people_invites set expires_at=now()-interval '1 minute' where id=%s", (inv2["id"],))
            step(as_anon("select wl_people_invite_info(%s)", inv2["token"])[0]["reason"] == "expired", "an expired link closes")
            inv3 = as_auth(owner, "select wl_create_people_invite(%s,'staff',14,null)", site)[0]
            as_auth(owner, "select wl_set_people_module(%s,false,false)", site)
            step(as_anon("select wl_people_invite_info(%s)", inv3["token"])[0]["reason"] == "closed",
                 "links close while people recognition is off")
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
