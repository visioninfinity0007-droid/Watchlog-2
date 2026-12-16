#!/usr/bin/env python3
"""People module: follow the visit (0218) — real Postgres, rolled back.

Proves: the worker's small/turned faces are stored as glimpses, not sightings (no visitor counts, no
client access); the visit window gives the worker a camera's named sightings and open glimpses;
naming a glimpse makes a 'match' sighting with its basis and removes the glimpse; a followed name
must continue a named sighting of the same person on the same camera; a person from another tenant
is refused; owners see the basis in sightings and Check names; followed names count in attendance;
an owner can still correct a followed name; unnamed glimpses are purged after a day.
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


def step(ok: bool, name: str, detail: str = "") -> None:
    STEPS.append(bool(ok))
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f" — {detail}" if detail else ""))


def emb(seed: int) -> list[float]:
    v = [math.sin(seed * (i + 1)) for i in range(128)]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


CLOTHES = [0.0] * 72
CLOTHES[10] = 1.0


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

            as_auth = lambda uid, sql, *p: as_role("authenticated", uid, sql, *p)  # noqa: E731

            owner = one("insert into auth.users(id,email) values (gen_random_uuid(),'follow@watchlog.test') returning id")[0]
            ten = as_auth(owner, "select wl_bootstrap_tenant(%s,%s)", "Follow Co", "Follow Site")[0]["tenant_id"]
            site = one("select id from sites where tenant_id=%s order by created_at limit 1", ten)[0]
            cur.execute("update sites set timezone='Asia/Karachi' where id=%s", (site,))
            desk = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'2','Office','office_floor',true) returning id""", ten, site)[0]
            door = one("""insert into cameras (tenant_id,site_id,channel,name,purpose,is_configured)
                          values (%s,%s,'1','Entrance','entrance',true) returning id""", ten, site)[0]
            as_auth(owner, "select wl_set_people_module(%s,true,true)", site)
            haris = as_auth(owner, "select wl_add_person('Haris','staff','E-1',null,null,true,'form')")[0]
            other = one("insert into auth.users(id,email) values (gen_random_uuid(),'follow2@watchlog.test') returning id")[0]
            ten2 = as_auth(other, "select wl_bootstrap_tenant(%s,%s)", "Other Co", "Other Site")[0]["tenant_id"]
            outsider = as_auth(other, "select wl_add_person('Outsider','staff','E-9',null,null,true,'form')")[0]

            base = one("select date_trunc('hour', now() - interval '2 hours')")[0]

            # The worker's recent window can be on the previous local date.
            visit_day = one("select (%s::timestamptz at time zone 'Asia/Karachi')::date", base)[0]

            def view(cam, minutes):
                at = one("select %s::timestamptz + make_interval(mins => %s)", base, minutes)[0]
                ev = one("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key,payload)
                            values (%s,%s,%s,'person',%s,now(),now(),gen_random_uuid()::text,'{}'::jsonb) returning id""",
                         ten, site, cam, at)[0]
                return one("""insert into snapshots (tenant_id,event_id,site_id,camera_id,image,bytes,content_type,captured_at)
                              values (%s,%s,%s,%s,decode('ffd8ffd9','hex'),4,'image/jpeg',%s) returning id""",
                           ten, ev, site, cam, at)[0], at

            v0, t0 = view(desk, 0)
            v1, t1 = view(desk, 3)
            v2, t2 = view(desk, 6)
            vd, td = view(door, 6)
            clear = {"status": "match", "person_id": str(haris), "similarity": 0.61, "face_px": 44,
                     "face_box": [760, 45, 44, 48], "embedding": emb(1), "clothes": CLOTHES, "det_score": 0.9}
            glimpse = lambda: {"status": "glimpse", "face_px": 22, "face_box": [762, 47, 22, 25],  # noqa: E731
                               "embedding": emb(2), "clothes": CLOTHES, "det_score": 0.82}
            n0 = one("select wl_people_worker_save_view(%s,%s::jsonb)", v0, json.dumps([clear]))[0]
            n1 = one("select wl_people_worker_save_view(%s,%s::jsonb)", v1, json.dumps([glimpse()]))[0]
            n2 = one("select wl_people_worker_save_view(%s,%s::jsonb)", v2, json.dumps([glimpse()]))[0]
            nd = one("select wl_people_worker_save_view(%s,%s::jsonb)", vd, json.dumps([glimpse()]))[0]
            sights = one("select count(*) from face_sightings where site_id=%s", site)[0]
            gl = one("select count(*) from face_glimpses where site_id=%s", site)[0]
            step((n0, n1, n2, nd) == (1, 1, 1, 1) and sights == 1 and gl == 3,
                 "small faces are stored as glimpses, not sightings", f"sightings {sights}, glimpses {gl}")
            row = one("select clothes is not null and det_score is not null and basis='face' from face_sightings where site_id=%s", site)[0]
            step(row, "a clear face keeps its clothes signature and basis 'face'")
            hc = as_auth(owner, "select wl_my_headcount(%s,%s)", site, visit_day)[0]
            step(hc["visitors_today"] == 0, "glimpses are not counted as visitors", json.dumps(hc)[:120])

            r = as_auth(owner, "select count(*) from face_glimpses")
            step(r[0] == "ERROR" or r[0] == 0, "owners cannot read glimpses", str(r))
            r = as_auth(owner, "select wl_people_worker_visit_window(%s, now(), 3)", desk)
            step(r[0] == "ERROR", "owners cannot call the worker's visit window", str(r))

            win = as_role("service_role", None, "select wl_people_worker_visit_window(%s, %s, 3)", desk, t1)[0]
            step(len(win["named"]) == 1 and len(win["glimpses"]) == 2 and win["named"][0]["person_id"] == str(haris),
                 "the visit window has the camera's named sighting and open glimpses only",
                 f"named {len(win['named'])}, glimpses {len(win['glimpses'])}")
            anchor = win["named"][0]["id"]
            g1, g2 = [g["id"] for g in win["glimpses"]]
            gd = one("select id from face_glimpses where camera_id=%s", door)[0]

            items = [{"glimpse_id": g1, "person_id": str(haris), "basis": "followed", "anchor_id": anchor, "similarity": 0.2},
                     {"glimpse_id": gd, "person_id": str(haris), "basis": "followed", "anchor_id": anchor, "similarity": 0.2},
                     {"glimpse_id": g2, "person_id": str(outsider), "basis": "visit", "anchor_id": None, "similarity": 0.5}]
            n = as_role("service_role", None, "select wl_people_worker_save_visits(%s::jsonb)", json.dumps(items))[0]
            step(n == 1, "only the valid follow is saved (other camera and other tenant refused)", f"saved {n}")
            s = one("""select status, basis, followed_from, person_id from face_sightings
                        where site_id=%s and basis='followed'""", site)
            step(s is not None and s[0] == "match" and s[2] == anchor and s[3] == haris,
                 "a followed glimpse becomes a named sighting pointing at the face it continues", str(s))
            left = {r[0] for r in cur.execute("select id from face_glimpses where site_id=%s", (site,)).fetchall()}
            step(left == {g2, gd}, "the named glimpse is removed; the refused ones stay open", str(left))

            n = as_role("service_role", None, "select wl_people_worker_save_visits(%s::jsonb)",
                        json.dumps([{"glimpse_id": g2, "person_id": str(haris), "basis": "visit", "similarity": 0.52}]))[0]
            step(n == 1 and one("select count(*) from face_sightings where site_id=%s and basis='visit'", site)[0] == 1,
                 "a stay named by its averaged face is saved with basis 'visit'")

            sl = as_auth(owner, "select wl_my_face_sightings(%s,%s,null)", site, visit_day)[0]
            step(sorted(x.get("basis") for x in sl) == ["face", "followed", "visit"],
                 "owners see how each name was reached", str([x.get("basis") for x in sl]))
            chk = as_auth(owner, "select wl_my_people_checks(%s,%s)", site, visit_day)[0]
            step(all("basis" in x for x in chk["names"]) and len(chk["names"]) >= 1,
                 "Check names shows the basis too", str([x.get("basis") for x in chk["names"]]))
            att = as_auth(owner, "select wl_my_attendance(%s,%s)", site, visit_day)[0]
            att_rows = att if isinstance(att, list) else att.get("people", att.get("staff", []))
            mine = [x for x in att_rows if x.get("person_id") == str(haris)]
            last = one("select to_char(%s::timestamptz at time zone 'Asia/Karachi','HH24:MI')", t2)[0]
            step(bool(mine) and mine[0].get("left") == last and mine[0].get("arrived") != last,
                 "followed names count in attendance (the stay runs to the last named glimpse)", str(mine)[:160])

            fid = one("select id from face_sightings where site_id=%s and basis='followed'", site)[0]
            r = as_auth(owner, "select wl_confirm_face_sighting(%s, null)", fid)
            st = one("select status, basis from face_sightings where id=%s", fid)
            step(r[0] != "ERROR" and st == ("visitor", "followed"), "an owner can still correct a followed name", f"{r} {st}")

            cur.execute("update face_glimpses set created_at = now() - interval '2 days' where site_id=%s", (site,))
            res = as_role("service_role", None, "select wl_people_purge_visitors()")[0]
            step(res.get("glimpses_deleted", 0) >= 1 and one("select count(*) from face_glimpses where site_id=%s", site)[0] == 0,
                 "unnamed glimpses are deleted after a day", json.dumps(res))
            r = as_auth(owner, "select wl_people_worker_save_visits('[]'::jsonb)")
            step(r[0] == "ERROR", "owners cannot name glimpses", str(r))
            _ = (ten2, td, t0, t2)
        finally:
            conn.rollback()
    ok = all(STEPS) and bool(STEPS)
    print(f"\n{sum(STEPS)}/{len(STEPS)} steps passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(run())
