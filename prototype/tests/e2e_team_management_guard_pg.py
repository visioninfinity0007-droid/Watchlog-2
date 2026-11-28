#!/usr/bin/env python3
"""Synthetic tenant team authorization and owner invariants; all fixture writes roll back."""
import json,os,uuid
import psycopg

def main():
    # This suite is intentionally for the disposable local/CI database only.
    assert os.environ.get("SUPABASE_DB_HOST") in ("127.0.0.1","localhost"), "local database required"
    dsn=dict(host=os.environ["SUPABASE_DB_HOST"],port=int(os.environ["SUPABASE_DB_PORT"]),user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],dbname=os.environ.get("SUPABASE_DB_NAME","postgres"),connect_timeout=10)
    n=0
    with psycopg.connect(**dsn) as conn,conn.cursor() as cur:
        def check(ok,label):
            nonlocal n
            assert ok,label
            n+=1;print("PASS",label,flush=True)
        def user(tag):
            return cur.execute("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",(tag+"-"+uuid.uuid4().hex+"@fixture.invalid",)).fetchone()[0]
        def as_auth(uid,sql,*params,denied=False):
            cur.execute("savepoint team_test")
            try:
                cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":str(uid),"role":"authenticated"}),))
                cur.execute("set local role authenticated")
                result=cur.execute(sql,params).fetchone()[0]
            except psycopg.Error as exc:
                cur.execute("rollback to savepoint team_test")
                cur.execute("release savepoint team_test")
                if denied:return str(exc)
                raise
            cur.execute("rollback to savepoint team_test" if denied else "reset role")
            cur.execute("release savepoint team_test")
            if denied:raise AssertionError("unauthorized mutation unexpectedly succeeded")
            return result
        def call(uid,name,*params,denied=False):
            return as_auth(uid,"select public."+name+"("+",".join(["%s"]*len(params))+")",*params,denied=denied)
        def tenant(uid):
            return call(uid,"wl_bootstrap_tenant","Team fixture","Team fixture site")["tenant_id"]
        try:
            owner,admin,viewer,outsider,second,invitee=[user(x) for x in ("owner","admin","viewer","outsider","second","invitee")]
            t=tenant(owner);other=tenant(outsider)
            for uid,role in ((admin,"admin"),(viewer,"viewer")):
                cur.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,%s)",(uid,t,role))
            email=cur.execute("select email from auth.users where id=%s",(invitee,)).fetchone()[0]
            inv=call(owner,"wl_invite_member",email,"owner")
            check(inv["ok"] is True,"owner may create owner invitation")
            check("only an owner" in call(admin,"wl_invite_member",email,"viewer",denied=True),"admin cannot replace owner invitation")
            check("only an owner" in call(admin,"wl_revoke_invite",inv["id"],denied=True),"admin cannot revoke owner invitation")
            check("only an owner" in call(admin,"wl_remove_member",owner,denied=True),"admin cannot remove owner")
            check(bool(call(viewer,"wl_invite_member","viewer-no@fixture.invalid","viewer",denied=True)),"viewer cannot invite")
            check(bool(call(viewer,"wl_remove_member",admin,denied=True)),"viewer cannot remove")
            check(bool(call(admin,"wl_set_member_role",viewer,"owner",denied=True)),"admin cannot promote")
            check(call(outsider,"wl_remove_member",viewer)["ok"] is False,"other tenant cannot remove member")
            check(call(outsider,"wl_revoke_invite",inv["id"])["ok"] is False,"other tenant cannot revoke invite")
            check("last owner" in call(owner,"wl_set_member_role",owner,"admin",denied=True),"last owner cannot demote self")
            check(call(viewer,"wl_accept_invite",inv["token"])["ok"] is False,"wrong email cannot redeem owner invite")
            check(call(invitee,"wl_accept_invite",inv["token"])["role"]=="owner","right email redeems owner invite")
            check(call(invitee,"wl_accept_invite",inv["token"])["ok"] is False,"accepted invitation cannot be replayed")
            check(call(owner,"wl_set_member_role",invitee,"admin")["ok"] is True,"owner may demote another owner while retaining one")
            check("last owner" in call(owner,"wl_set_member_role",owner,"viewer",denied=True),"last owner still protected after demotion")
            check(call(owner,"wl_set_member_role",second,"admin")["ok"] is False,"missing member is not success")
            check(call(admin,"wl_remove_member",viewer)["ok"] is True,"admin may remove viewer")
            check(call(admin,"wl_remove_member",viewer)["ok"] is False,"already removed is not success")
            ordinary=call(admin,"wl_invite_member","ordinary-"+uuid.uuid4().hex+"@fixture.invalid","viewer")
            check(ordinary["ok"] is True and call(admin,"wl_revoke_invite",ordinary["id"])["ok"] is True,"admin may manage ordinary invite")
            check(call(admin,"wl_revoke_invite",ordinary["id"])["ok"] is False,"already revoked is not success")
            for fn in ("wl_invite_member(text,text)","wl_revoke_invite(uuid)","wl_set_member_role(uuid,text)","wl_remove_member(uuid)","wl_accept_invite(text)"):
                check(not cur.execute("select has_function_privilege('anon',%s,'EXECUTE')",("public."+fn,)).fetchone()[0],"anonymous denied "+fn)
            check(cur.execute("select count(*) from memberships where tenant_id=%s and role='owner'",(t,)).fetchone()[0]==1,"one protected owner remains")
        finally:conn.rollback()
    print(f"{n}/{n} checks passed")
if __name__=="__main__":main()
