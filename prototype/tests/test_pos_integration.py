"""WL-11 offline provider contract tests; no network or live money writes."""
import sys
from pathlib import Path
from dataclasses import replace
from uuid import uuid4
import pytest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
from warehouse_integration import Scope, ContractError
from pos_integration import PosWindow,PosRecord,PosPage,FixturePosAdapter,reconcile_fixture

def window():
    return PosWindow(Scope(*[str(uuid4()) for _ in range(3)]),"2026-12-01T00:00:00+05:00","2026-12-02T00:00:00+05:00","PKR")
def row(id="sale-a",**kw):
    return PosRecord(**dict({"source_id":id,"revision":1,"kind":"sale","status":"completed","occurred_at":"2026-12-01T12:00:00+05:00","amount_minor":12345,"currency":"PKR"},**kw))
def run(w,pages,**kw):
    return reconcile_fixture(w,FixturePosAdapter(w,pages),enabled=True,**kw)
def test_corrections_replays_and_separate_refunds():
    w=window();r=row();p1=PosPage(w,None,"a",(r,row("refund",kind="refund",amount_minor=500)),True);p2=PosPage(w,"a","b",(r,replace(r,revision=2,amount_minor=15000),row("void",status="void"),row("pending",status="pending")),False,True)
    result=run(w,{None:p1,"a":p2});assert result["state"]=="source_complete" and result["gross_sales_minor"]==15000 and result["refund_minor"]==500 and result["sale_records"]==result["refund_records"]==1
    assert "net_revenue" not in result

def test_no_completeness_no_totals():
    w=window();a=FixturePosAdapter(w,{None:PosPage(w,None,"a",(row(),),False)});assert reconcile_fixture(w,a,enabled=True)["gross_sales_minor"] is None
    assert reconcile_fixture(w,a)["state"]=="disabled" and a.calls==[None]

def test_complete_empty_window_is_observed_zero():
    w=window();r=run(w,{None:PosPage(w,None,None,(),False,True)});assert r["gross_sales_minor"]==r["refund_minor"]==0

@pytest.mark.parametrize("change",[{"amount_minor":True},{"amount_minor":-1},{"amount_minor":1.2},{"currency":"pkr"},{"revision":0},{"occurred_at":"2026-12-01T12:00:00"},{"source_id":"https://secret.example"}])
def test_invalid_records(change):
    with pytest.raises(ContractError):row(**change)

@pytest.mark.parametrize("mode",["scope","currency","outside","conflict","cycle","kind","continuing_complete"])
def test_scope_conflict_and_window_fail_closed(mode):
    w=window();r=row();p1=PosPage(w,None,"a",(r,),True);p2=PosPage(w,"a","b",(row("b"),),False,True)
    if mode=="scope":p2=replace(p2,window=window())
    if mode=="currency":p2=replace(p2,records=(row("b",currency="USD"),))
    if mode=="outside":p2=replace(p2,records=(row("b",occurred_at="2026-12-02T00:00:00+05:00"),))
    if mode=="conflict":p2=replace(p2,records=(replace(r,amount_minor=1),))
    if mode=="cycle":p2=replace(p2,next_cursor="a")
    if mode=="kind":p2=replace(p2,records=(replace(r,revision=2,kind="refund"),))
    if mode=="continuing_complete":p2=replace(p2,has_more=True)
    with pytest.raises(ContractError):run(w,{None:p1,"a":p2})

def test_page_limit_and_stale_revision():
    w=window();r=row(revision=2,amount_minor=500);p1=PosPage(w,None,"a",(r,),True);p2=PosPage(w,"a","b",(row(revision=1),),False,True)
    assert run(w,{None:p1,"a":p2},max_pages=1)["gross_sales_minor"] is None
    assert run(w,{None:p1,"a":p2})["gross_sales_minor"]==500

def test_approved_worker_persists_only_aggregate_and_verifies_receipt():
    from pos_integration import reconcile_and_record
    w=window();a=FixturePosAdapter(w,{None:PosPage(w,None,"end",(row(),),False,True)})
    calls=[]
    def rpc(name,p):
        calls.append((name,p))
        assert name=="wl_record_pos_window" and p["p_result"]["gross_sales_minor"]==12345
        assert p["p_result"]["scope"]==list(w.scope.key()) and "sale-a" not in str(p)
        return {"site_id":w.scope.site_id,"date":"2026-12-01","state":"source_complete","source_revision":2,"revision":1}
    kw=dict(approved_revision=2,business_date="2026-12-01",expected_revision=0,request_id=str(uuid4()),rpc=rpc)
    assert reconcile_and_record(w,a,**kw)=={"state":"disabled","receipt":None}
    assert not a.calls and not calls
    assert reconcile_and_record(w,a,enabled=True,**kw)["receipt"]["revision"]==1 and len(calls)==1
    with pytest.raises(ContractError):reconcile_and_record(w,a,enabled=True,**{**kw,"rpc":lambda *_:{"site_id":"foreign"}})
    with pytest.raises(ContractError):reconcile_and_record(w,a,enabled=True,**{**kw,"approved_revision":0})

def test_incomplete_worker_keeps_amounts_unknown():
    from pos_integration import reconcile_and_record
    w=window();a=FixturePosAdapter(w,{None:PosPage(w,None,"end",(row(),),False,False)})
    def rpc(name,p):
        assert p["p_result"]["gross_sales_minor"] is None and p["p_result"]["refund_minor"] is None
        return {"site_id":w.scope.site_id,"date":"2026-12-01","state":"incomplete","source_revision":1,"revision":1}
    assert reconcile_and_record(w,a,enabled=True,approved_revision=1,business_date="2026-12-01",expected_revision=0,request_id=str(uuid4()),rpc=rpc)["state"]=="incomplete"
