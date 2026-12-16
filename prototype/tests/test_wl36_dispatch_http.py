"""ASGI request-level tests for the disabled-by-default WL36 dispatcher surface.
Uses synthetic connector responses; no external HTTP calls, no production data or credentials.
"""
import asyncio
import hashlib
import os
import sys
from pathlib import Path
from unittest.mock import patch

import httpx
from starlette.applications import Starlette
from starlette.routing import Route

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"review_connector"))
FIXTURE_ENV={
    "PUBLIC_URL":"https://fixture.invalid",
    "DATABASE_URL":"postgresql://fixture@127.0.0.1:55439/wl36_combined",
    "AUTH_URL":"https://fixture.invalid/auth/v1",
    "AUTH_ANON_KEY":"fixture-only",
}
with patch.dict(os.environ,FIXTURE_ENV):
    import server

SITE="00000000-0000-4000-8000-000000000001"
OTHER="00000000-0000-4000-8000-000000000002"
TENANT="00000000-0000-4000-8000-000000000003"
TOKEN="fixture-token-abcdefghijklmnopqrstuvwxyz-012345"
ENV={
 "WL36_SHADOW_ENABLED":"1",
 "WL36_DISPATCH_ENABLED":"1",
 "WL36_DISPATCH_TOKEN_SHA256":hashlib.sha256(TOKEN.encode()).hexdigest(),
 "WL36_DISPATCH_SITE_IDS":SITE+","+OTHER,
 "WL36_PILOT_SITE_IDS":SITE,
}
app=Starlette(routes=[
 Route("/wl36/dispatch/plan",server.wl36_dispatch_plan),
 Route("/wl36/dispatch/receipt",server.wl36_dispatch_receipt),
])
async def main():
    calls=[]
    checks=0
    def check(condition,label):
        nonlocal checks
        assert condition,label
        checks+=1
        print("PASS",label,flush=True)
    async def fake_call(sql,*args):
        calls.append((sql,args))
        if "wl_review_sites()" in sql:
            return [{"site_id":SITE},{"site_id":OTHER}]
        if "wl_review_manifest" in sql:
            assert args==(SITE,)
            return {"tenant_id":TENANT,"business_type":"warehouse","analytics_config_version":3}
        if "wl_review_calendar" in sql:
            return {"last_completed":{"complete":True,"date":"2026-11-30","from":"2026-11-30T23:15:00+05:00","to":"2026-12-01T05:45:00+05:00"}}
        if "wl36_recovery_intervals" in sql:
            return [{"interval_start":"2026-11-30T01:00:00Z","reason":"late_evidence"},
                    {"interval_start":"2026-11-30T01:15:00Z","reason":"interrupted"}]
        if "wl36_recovery_hours" in sql:
            return [{"hour_start":"2026-11-30T01:00:00Z","reason":"changed_inputs"}]
        if "wl36_recovery_days" in sql:
            return [{"business_date":"2026-11-29","reason":"changed_inputs"}]
        if "wl36_prepare_day" in sql:
            return {"status":"provisional","calendar":{"from":"2026-11-29T23:15:00+05:00","to":"2026-11-30T05:45:00+05:00"}}
        if "wl36_dispatch_receipt" in sql:
            assert args[0]==SITE
            if args[2]=="2026-11-30T01:15:00.000Z":
                return {"found":False}
            return {"found":True,"receiptId":"fixture-receipt","tenantId":TENANT,"siteId":SITE,"stage":"interval",
                    "startUtc":"2026-12-01T10:00:00+05:00","endUtc":"2026-12-01T10:15:00+05:00",
                    "category":"warehouse","configVersion":"3","status":"partial","shadow":True}
        raise AssertionError("unexpected DB call")
    headers={"Authorization":"Bearer "+TOKEN}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="https://fixture.invalid") as c:
        with patch.object(server,"_call",fake_call),patch.dict(os.environ,ENV):
            r=await c.get("/wl36/dispatch/plan?stage=interval")
            check(r.status_code==403 and not calls,"no credential rejected before database")
            r=await c.get("/wl36/dispatch/plan?stage=interval",headers={"Authorization":"Bearer "+"x"*50})
            check(r.status_code==403 and not calls,"wrong credential rejected")
            with patch.dict(os.environ,{"WL36_SHADOW_ENABLED":"0"}):
                r=await c.get("/wl36/dispatch/plan?stage=interval",headers=headers)
                check(r.status_code==403 and not calls,"disabled flag denies dispatch")
            r=await c.get("/wl36/dispatch/plan?stage=invalid",headers=headers)
            check(r.status_code==400 and not calls,"invalid stage rejected")
            r=await c.get("/wl36/dispatch/plan?stage=interval",headers=headers)
            payload=r.json()
            check(r.status_code==200 and len(payload["jobs"])==3 and all(j["siteId"]==SITE for j in payload["jobs"]),"plan restricted to intersection of both allowlists")
            check(payload["jobs"][1]["afterReceiptId"]=="fixture-receipt" and "afterReceiptId" not in payload["jobs"][2],"late revision fenced from prior receipt; interrupted job keeps original identity")
            check(payload["jobs"][0]["tenantId"]==TENANT and payload["jobs"][0]["category"]=="warehouse","server tenant/category identity preserved")
            check(r.headers["cache-control"]=="no-store" and r.headers["vary"]=="Authorization","private receipt metadata not cached")
            r=await c.get("/wl36/dispatch/plan?stage=day",headers=headers)
            check(len(r.json()["jobs"])==2 and r.json()["jobs"][1]["businessDate"]=="2026-11-29" and r.json()["jobs"][1]["afterReceiptId"]=="fixture-receipt","older business-date recovery included with prior receipt fence")
            job=r.json()["jobs"][0]
            check(job["businessDate"]=="2026-11-30" and job["endUtc"]=="2026-12-01T00:45:00.000Z","overnight completed calendar normalized to UTC")
            before=len(calls)
            r=await c.get("/wl36/dispatch/receipt",params={"stage":"interval","site_id":OTHER,"start_utc":"2026-12-01T05:00:00Z"},headers=headers)
            check(r.status_code==403 and len(calls)==before,"foreign site denied before database")
            r=await c.get("/wl36/dispatch/receipt",params={"stage":"day","site_id":SITE,"start_utc":"2026-12-01T05:00:00Z"},headers=headers)
            check(r.status_code==400 and len(calls)==before,"invalid receipt scope denied")
            r=await c.get("/wl36/dispatch/receipt",params={"stage":"interval","site_id":SITE,"start_utc":"2026-12-01T05:00:00Z"},headers=headers)
            receipt=r.json()["receipt"]
            check(r.status_code==200 and receipt["startUtc"]=="2026-12-01T05:00:00.000Z" and receipt["status"]=="partial","receipt UTC normalization and provisional truth")
            try: server._wl36_enabled(OTHER)
            except ValueError: denied=True
            else: denied=False
            check(denied,"MCP pilot guard rejects non-allowlisted site")
            server._wl36_enabled(SITE)
            check(True,"MCP pilot guard permits explicit site")
            plan=await server.wl36_scheduled_jobs("interval")
            check(len(plan["fresh"])==1 and plan["fresh"][0]["site_id"]==SITE and len(plan["recovery"])==2,"native task receives pilot jobs and bounded recovery")
            check(plan["recovery"][0]["reason"]=="late_evidence","recovery ordered oldest first")
            plan=await server.wl36_scheduled_jobs("day")
            check(plan["fresh"][0]["business_date"]=="2026-11-30" and plan["recovery"][0]["business_date"]=="2026-11-29","daily native job preserves completed business dates")
        async def broken(*args): raise RuntimeError("fixture internal details")
        with patch.object(server,"_call",broken),patch.dict(os.environ,ENV):
            r=await c.get("/wl36/dispatch/plan?stage=hour",headers=headers)
            check(r.status_code==503 and "internal details" not in r.text,"database failure fails closed without error details")
    bridge_calls=[]
    async def bridge_call(sql,*args):
        bridge_calls.append((sql,args))
        if "wl_interval_hour_inputs" in sql:
            return {"ok":True,"source_hash":"a"*32,"occupancy":[{"people_max":3,"event_ids":[1]}],"metrics":[{"value":None,"event_ids":[]}],"stills_reviewed":[1]}
        if "wl_save_interval_hour" in sql:
            return {"ok":True,"id":42}
        raise AssertionError("unexpected bridge call")
    hour="2026-12-01T05:00:00Z"
    async def denied(fn,*args):
        try: await fn(*args)
        except ValueError: return True
        return False
    with patch.object(server,"_call",bridge_call),patch.dict(os.environ,{"WL_INTERVAL_HOUR_ENABLED":"0","WL_INTERVAL_HOUR_SITE_IDS":SITE,"WL_INTERVAL_HOUR_WRITER_PAUSED":"0","WL36_SHADOW_ENABLED":"0"}):
        check(await denied(server.get_interval_hour_inputs,SITE,hour) and not bridge_calls,"legacy interval bridge disabled by default")
        with patch.dict(os.environ,{"WL_INTERVAL_HOUR_ENABLED":"1"}):
            check(await denied(server.get_interval_hour_inputs,OTHER,hour) and not bridge_calls,"bridge foreign site denied")
            result=await server.get_interval_hour_inputs(SITE,hour)
            check(result["source_hash"]=="a"*32 and "stills_reviewed" not in result and "event_ids" not in result["occupancy"][0],"read-only preview strips evidence references")
            check(await denied(server.save_interval_hour,SITE,hour,"a"*32) and len(bridge_calls)==1,"competing writer pause required")
            with patch.dict(os.environ,{"WL_INTERVAL_HOUR_WRITER_PAUSED":"1","WL36_SHADOW_ENABLED":"1","WL36_PILOT_SITE_IDS":SITE}):
                check(await denied(server.save_interval_hour,SITE,hour,"a"*32) and len(bridge_calls)==1,"governed WL36 pilot excludes legacy bridge")
            with patch.dict(os.environ,{"WL_INTERVAL_HOUR_WRITER_PAUSED":"1"}):
                check((await server.save_interval_hour(SITE,hour,"a"*32))["id"]==42 and bridge_calls[-1][1]==(SITE,hour,"a"*32),"explicit fenced save forwards no model-supplied counts")
    from datetime import datetime, timedelta
    import json
    sys.path.insert(0, str(ROOT/"reporter"))
    import interval_clock
    from unittest.mock import Mock
    for minute in (5, 20, 35, 50):
        boundary = 3600 + minute*60
        check(interval_clock.settled_slot(boundary-1)+1 == interval_clock.settled_slot(boundary),
              "five-minute settlement at minute " + str(minute))
    observed = []
    times = iter([3900,3901,3902,4800,5700,6600,6610,5700])
    def stop():
        try: return next(times)
        except StopIteration: raise EOFError
    def tick(*args):
        observed.append(1)
        if len(observed)==1: raise ValueError
        return {}
    try: interval_clock.run_clock("fixture", TOKEN, clock=stop, sleep=lambda _: None, tick=tick)
    except EOFError: pass
    check(len(observed)==5,"four reconciliations plus one retry without replay on clock rollback")
    post=Mock()
    post.return_value.status_code=302
    try: interval_clock.reconcile("https://fixture.invalid",TOKEN,post)
    except RuntimeError: pass
    else: raise AssertionError("redirect followed")
    check(post.call_args.kwargs["allow_redirects"] is False,"never forward credential to a redirect")
    route=Starlette(routes=[Route("/intervals/tick",server.interval_tick,methods=["POST"])])
    pilot={"WL_INTERVAL_CLOCK_ENABLED":"1","WL_INTERVAL_CLOCK_TOKEN_SHA256":hashlib.sha256(TOKEN.encode()).hexdigest(),
           "WL_INTERVAL_CLOCK_SCOPE":json.dumps([{"site_id":SITE,"tenant_id":TENANT}]),
           "WL_INTERVAL_HOUR_SITE_IDS":SITE,"WL_INTERVAL_HOUR_ENABLED":"1","WL_INTERVAL_CLOCK_SAVE":"0",
           "WL_INTERVAL_HOUR_WRITER_PAUSED":"0","WL36_SHADOW_ENABLED":"0"}
    writes=[]
    mode="ready"
    async def rpc(sql,*args):
        assert args[0]==SITE
        if "wl_review_manifest" in sql:return {"tenant_id":OTHER if mode=="foreign" else TENANT}
        if "wl_review_interval_status" in sql:
            start=datetime.fromisoformat(args[1].replace("Z","+00:00"))
            return [{"interval_start":(start+timedelta(minutes=15*(i if mode!="duplicate" else 0))).isoformat(),
                     "status":"complete","reviewed_at":"saved","observations":["private"]} for i in range(4)]
        if "wl_interval_hour_inputs" in sql:
            if mode=="waiting":return {"ok":False,"reason":"awaiting_four_saved_intervals","saved_intervals":3}
            return {"ok":True,"tenant_id":TENANT,"site_id":SITE,"hour_start":args[1],"saved_intervals":4,"source_hash":"a"*32}
        if "wl_save_interval_hour" in sql:
            writes.append(args)
            return {"ok":True,"id":8,"hour_start":args[1],"site_id":SITE,"source_hash":("b" if mode=="wrong" else "a")*32,
                    "already_saved":len(writes)>1}
        raise AssertionError(sql)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=route),base_url="https://fixture.invalid") as client:
        with patch.object(server,"_call",rpc),patch.dict(os.environ,pilot):
            async def call():
                return await client.post("/intervals/tick",headers={"Authorization":"Bearer "+TOKEN})
            check((await client.post("/intervals/tick")).status_code==403,"clock authentication")
            resp=await call()
            check(resp.status_code==200 and resp.json()["ready"]==1 and not writes and "private" not in resp.text,"monitor mode never writes or leaks")
            post.return_value=resp
            check(interval_clock.reconcile("https://fixture.invalid",TOKEN,post)["ready"]==1,"runner parses connector response")
            check((await server.get_review_quarters(SITE))["saved"]==4,"read back four independent slots")
            for mode in ("foreign","duplicate"):
                check((await call()).status_code==503 and not writes,"fail closed "+mode)
            os.environ["WL_INTERVAL_CLOCK_SAVE"]="1"
            mode="ready"
            check((await call()).status_code==503 and not writes,"competing writer guard")
            os.environ["WL_INTERVAL_HOUR_WRITER_PAUSED"]="1"
            mode="waiting"
            check((await call()).json()["waiting"]==1 and not writes,"missing fourth slot")
            mode="ready"
            check((await call()).json()["hours_saved"]==1,"verified write")
            check((await call()).json()["already_saved"]==1 and writes[0]==writes[1],"reconcile retry")
            mode="wrong"
            check((await call()).status_code==503,"reject mismatched receipt")
    print(f"{checks}/{checks} dispatcher HTTP checks passed")
if __name__=="__main__":
    asyncio.run(main())
