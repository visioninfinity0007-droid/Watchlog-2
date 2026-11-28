#!/usr/bin/env python3
"""Two-session last-owner race on an explicitly designated disposable cluster only.
Run with --isolated-data-directory; commits synthetic fixtures only in that cluster.
The caller is responsible for stopping/discarding the disposable database.
"""
import argparse, concurrent.futures, json, os, queue, time, uuid
from pathlib import Path
import psycopg

def main():
    ap=argparse.ArgumentParser();ap.add_argument("--isolated-data-directory",required=True,type=Path);args=ap.parse_args()
    assert os.environ.get("SUPABASE_DB_HOST") in ("localhost","127.0.0.1") and os.environ.get("WATCHLOG_CI_PLAIN_POSTGRES")=="1"
    dsn=dict(host=os.environ["SUPABASE_DB_HOST"],port=int(os.environ["SUPABASE_DB_PORT"]),user=os.environ["SUPABASE_DB_USER"],password=os.environ["SUPABASE_DB_PASSWORD"],dbname=os.environ.get("SUPABASE_DB_NAME","postgres"),connect_timeout=10)
    def auth(c,uid):
        c.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"role":"authenticated","sub":str(uid)}),));c.execute("set local role authenticated")
    with psycopg.connect(**dsn) as setup:
        assert Path(setup.execute("show data_directory").fetchone()[0]).resolve()==args.isolated_data_directory.resolve(),"wrong database cluster"
        owners=[]
        for _ in range(2):owners.append(setup.execute("insert into auth.users(id,email) values (gen_random_uuid(),%s) returning id",("race-"+uuid.uuid4().hex+"@fixture.invalid",)).fetchone()[0])
        a,b=owners;auth(setup,a);tenant=setup.execute("select wl_bootstrap_tenant(%s,%s)",("Disposable race fixture","Race fixture site")).fetchone()[0]["tenant_id"];setup.execute("reset role")
        setup.execute("insert into memberships(user_id,tenant_id,role) values (%s,%s,'owner')",(b,tenant));setup.commit()
    pids=queue.Queue()
    def competing():
        with psycopg.connect(**dsn) as c:
            c.execute("set local statement_timeout='15s'");auth(c,b);pids.put(c.info.backend_pid)
            try:
                result=c.execute("select wl_remove_member(%s)",(a,)).fetchone()[0];c.commit();return ("success",result)
            except psycopg.Error as exc:
                c.rollback();return ("denied",str(exc))
    with psycopg.connect(**dsn) as first,psycopg.connect(**dsn,autocommit=True) as observer,concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        first.execute("set local statement_timeout='15s'");auth(first,a)
        assert first.execute("select wl_remove_member(%s)",(b,)).fetchone()[0]["ok"] is True
        future=pool.submit(competing);pid=pids.get(timeout=10)
        try:
            limit=time.monotonic()+6;blocked=False
            while time.monotonic()<limit:
                row=observer.execute("select wait_event_type from pg_stat_activity where pid=%s",(pid,)).fetchone()
                if row and row[0]=="Lock":blocked=True;break
                if future.done():break
                time.sleep(.1)
            assert blocked,"competing mutation must wait for tenant lock"
            print("PASS competing owner mutation waited on database lock",flush=True)
            first.commit()
        except BaseException:
            first.rollback();raise
        result=future.result(timeout=18);assert result[0]=="denied" and "not a member" in result[1],result
        print("PASS competing owner denied after actor access recheck",flush=True)
        rows=observer.execute("select user_id,role from memberships where tenant_id=%s",(tenant,)).fetchall();assert rows==[(a,"owner")],"last owner was not preserved"
        print("PASS exactly one authorized owner survives concurrent removal",flush=True)
    print("3/3 concurrent owner protection checks passed")
if __name__=="__main__":main()
