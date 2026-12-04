"""Synthetic-only contract tests for WL-30. No vendor credentials or network."""
import sys
from pathlib import Path
from datetime import datetime,timedelta,timezone
from uuid import uuid4
import pytest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
from warehouse_integration import (
    Scope,Record,Page,FixtureAdapter,FixtureStore,ContractError,AdapterBlocked,
    TransientAdapterError,Observation,reconcile_loading,sync_once,RpcWarehouseWorker,
)

NOW=datetime(2026,12,1,8,tzinfo=timezone.utc)
def scope():
    return Scope(str(uuid4()),str(uuid4()),str(uuid4()))
def record(source="receipt-1",revision=1,quantity="2.00",**kw):
    args=dict(source_id=source,revision=revision,kind="goods_received",
              occurred_at="2026-12-01T12:30:00+05:00",state="received",
              zone_ref="loading-a",quantity=quantity,unit="carton" if quantity is not None else None)
    args.update(kw)
    return Record(**args)

@pytest.fixture
def fixture(tmp_path):
    s=scope(); db=FixtureStore(tmp_path/"warehouse.sqlite")
    db.register(s,"fixture",enabled=True)
    yield s,db
    db.close()

def test_polling_duplicate_revisions_and_corrections(fixture):
    s,db=fixture
    a=FixtureAdapter(s,{None:Page(s,None,"c1",(record(),),True),
                      "c1":Page(s,"c1","c2",(record(quantity="2"),record(revision=2,quantity="3")),True),
                      "c2":Page(s,"c2","c3",(record(),),False)})
    assert sync_once(db,s,a,NOW)=={"state":"ok","inserted":1,"has_more":True}
    assert sync_once(db,s,a,NOW)["inserted"]==1
    assert sync_once(db,s,a,NOW)["inserted"]==0
    assert db.latest(s)==[record(revision=2,quantity="3")]
    assert db.state(s)["cursor"]=="c3"
    assert db.db.execute("select count(*) from source_records").fetchone()[0]==2

def test_conflict_is_atomic_and_checkpoint_preserved(fixture):
    s,db=fixture
    a=FixtureAdapter(s,{None:Page(s,None,"c1",(record(),)),
                      "c1":Page(s,"c1","c2",(record("receipt-2"),record(quantity="999")))})
    assert sync_once(db,s,a,NOW)["state"]=="ok"
    assert sync_once(db,s,a,NOW)["state"]=="invalid_contract"
    assert db.latest(s)==[record()]
    assert db.state(s)["cursor"]=="c1"
    assert sync_once(db,s,a,NOW)["state"]=="held"

def test_scope_isolation_and_disabled_gate(fixture):
    s,db=fixture
    other=scope()
    with pytest.raises(AdapterBlocked):
        db.latest(other)
    db.register(other,"fixture",enabled=False)
    a=FixtureAdapter(other,{None:Page(other,None,"x",(record(),))})
    assert sync_once(db,other,a,NOW)["state"]=="held" and not a.calls
    malicious=FixtureAdapter(s,{None:Page(other,None,"x",(record(),))})
    assert sync_once(db,s,malicious,NOW)["state"]=="invalid_contract"
    assert db.latest(s)==[] and db.latest(other)==[]

def test_retry_is_bounded_and_raw_error_not_persisted(fixture):
    s,db=fixture
    a=FixtureAdapter(s,{None:TransientAdapterError("fixture-sensitive-message")})
    assert sync_once(db,s,a,NOW)["state"]=="retry"
    assert sync_once(db,s,a,NOW+timedelta(seconds=1))["state"]=="backoff"
    assert len(a.calls)==1
    a.pages[None]=Page(s,None,"c1",(record(),))
    assert sync_once(db,s,a,NOW+timedelta(seconds=15))["state"]=="ok"
    st=db.state(s)
    assert st["failures"]==0 and st["retry_at"] is None
    assert "fixture-sensitive-message" not in str(st)

@pytest.mark.parametrize("page_factory",[
    lambda s:Page(s,"wrong","x",(record(),)),
    lambda s:Page(s,None,None,(record(),)),
    lambda s:Page(s,None,None,(),True),
    lambda s:Page(s,None,"x",(record(),record("receipt-2"))),
])
def test_bad_page_never_advances_checkpoint(fixture,page_factory):
    s,db=fixture
    assert sync_once(db,s,FixtureAdapter(s,{None:page_factory(s)}),NOW,limit=1)["state"]=="invalid_contract"
    assert db.state(s)["cursor"] is None and not db.latest(s)

@pytest.mark.parametrize("bad",[
    {"source_id":"with spaces"}, {"revision":True}, {"quantity":"NaN"},
    {"quantity":2.5}, {"occurred_at":"2026-12-01T12:30:00"}, {"kind":"camera_quantity"},
    {"quantity":"1","unit":None},{"zone_ref":"https://example.com"}
])
def test_strict_normalization(bad):
    args=dict(source_id="a",revision=1,kind="dispatch",occurred_at="2026-12-01T08:00:00Z",state="sent")
    args.update(bad)
    with pytest.raises(ContractError):
        Record(**args)

def test_scope_same_source_ids_remain_independent(fixture):
    s,db=fixture
    o=scope();db.register(o,"fixture",enabled=True)
    for scope_,qty in [(s,"5"),(o,"9")]:
        a=FixtureAdapter(scope_,{None:Page(scope_,None,"1",(record(quantity=qty),))})
        assert sync_once(db,scope_,a,NOW)["inserted"]==1
    assert db.latest(s)[0].quantity=="5" and db.latest(o)[0].quantity=="9"

def test_reconciliation_does_not_infer_inventory_or_extrapolate(fixture):
    s,db=fixture
    sync_once(db,s,FixtureAdapter(s,{None:Page(s,None,"1",(record(),))}),NOW)
    obs=Observation(s,"loading-a","2026-12-01T07:00:00Z","2026-12-01T08:00:00Z","partial",True,(1,))
    result=reconcile_loading(db,s,obs)
    assert result["status"]=="insufficient_evidence" and result["inventory_quantity_from_camera"] is None
    obs=Observation(s,"loading-a",obs.start,obs.end,"complete",False,(1,2))
    result=reconcile_loading(db,s,obs)
    assert result["status"]=="records_without_observed_activity" and result["requires_human_review"]
    assert result["inventory_quantity_from_camera"] is None
    with pytest.raises(ContractError):
        reconcile_loading(db,scope(),obs)
    with pytest.raises(ContractError):
        Observation(s,"loading-a",obs.start,obs.end,"unavailable",False,(1,))

def test_empty_success_does_not_reset_existing_checkpoint(fixture):
    s,db=fixture
    a=FixtureAdapter(s,{None:Page(s,None,"1",(record(),)),"1":Page(s,"1","1",())})
    assert sync_once(db,s,a,NOW)["inserted"]==1
    assert sync_once(db,s,a,NOW)["state"]=="ok"
    assert db.state(s)["cursor"]=="1"

def test_durable_checkpoint_and_revisions(tmp_path):
    path=tmp_path/"warehouse.sqlite";s=scope()
    d=FixtureStore(path);d.register(s,"fixture",enabled=True)
    sync_once(d,s,FixtureAdapter(s,{None:Page(s,None,"1",(record(),))}),NOW);d.close()
    d=FixtureStore(path)
    try:
        assert d.state(s)["cursor"]=="1" and d.latest(s)==[record()]
    finally:d.close()

def test_cursor_cycle_is_rejected_without_losing_checkpoint(fixture):
    s,db=fixture
    a=FixtureAdapter(s,{None:Page(s,None,"c1",(record(),)),
                         "c1":Page(s,"c1","c2",(record("receipt-2"),)),
                         "c2":Page(s,"c2","c1",(record("receipt-3"),))})
    assert sync_once(db,s,a,NOW)["state"]=="ok"
    assert sync_once(db,s,a,NOW)["state"]=="ok"
    assert sync_once(db,s,a,NOW)["state"]=="invalid_contract"
    assert db.state(s)["cursor"]=="c2"
    assert len(db.latest(s))==2


def test_reconciliation_reads_only_registered_scope_and_marks_stale_source(fixture):
    s,db=fixture
    other=scope();db.register(other,"fixture",enabled=True)
    sync_once(db,other,FixtureAdapter(other,{None:Page(other,None,"1",(record(),))}),NOW)
    obs=Observation(s,"loading-a","2026-12-01T07:00:00Z","2026-12-01T08:00:00Z","complete",True,(9,))
    assert reconcile_loading(db,s,obs)["status"]=="source_unavailable"
    sync_once(db,s,FixtureAdapter(s,{None:Page(s,None,"1",())}),NOW)
    r=reconcile_loading(db,s,obs)
    assert r["status"]=="activity_without_matching_records"
    assert r["record_count"]==0 and r["source_window_completeness"]=="unknown"
    assert r["requires_human_review"]
    db.set_enabled(s,False)
    assert reconcile_loading(db,s,obs)["status"]=="source_unavailable"


def test_stale_checkpoint_cannot_overwrite_committed_batch(fixture):
    s,db=fixture
    db.apply(s,Page(s,None,"1",(record(),)),None,NOW)
    with pytest.raises(AdapterBlocked):
        db.apply(s,Page(s,None,"2",(record("other"),)),None,NOW)
    assert db.latest(s)==[record()] and db.state(s)["cursor"]=="1"


def test_batch_rejects_kind_change_for_same_source(fixture):
    s,db=fixture
    db.apply(s,Page(s,None,"1",(record(),)),None,NOW)
    with pytest.raises(ContractError):
        db.apply(s,Page(s,"1","2",(record(revision=2,kind="dispatch"),)),"1",NOW)
    assert db.latest(s)==[record()] and db.state(s)["cursor"]=="1"

class FakeRpc:
    def __init__(self,s,**changes):
        self.s=s
        self.lease=dict(integration_id=s.integration_id,tenant_id=s.tenant_id,site_id=s.site_id,
                        provider_ref="fixture",lease_token=str(uuid4()),cursor=None,
                        lease_until="2026-12-01T08:02:00Z",limit=200)
        self.lease.update(changes)
        self.calls=[]
        self.commit_error=False
    def call(self,name,**args):
        self.calls.append((name,args))
        if name=="wl_warehouse_claim": return self.lease
        if name=="wl_warehouse_commit":
            if self.commit_error: raise RuntimeError("fixture connection lost")
            return dict(ok=True,cursor=args["p_next_cursor"],has_more=args["p_has_more"],inserted=len(args["p_records"]))
        if name=="wl_warehouse_fail":return True
        raise AssertionError(name)

def test_rpc_worker_preserves_exact_scope_and_normalized_page():
    s=scope(); rpc=FakeRpc(s)
    adapter=FixtureAdapter(s,{None:Page(s,None,"c1",(record(),))})
    w=RpcWarehouseWorker(rpc,{"fixture":adapter})
    assert w.run_once(s.integration_id,"fixture")=={"state":"ok","inserted":1,"has_more":False}
    assert rpc.calls[-1][1]["p_tenant"]==s.tenant_id and rpc.calls[-1][1]["p_site"]==s.site_id
    assert rpc.calls[-1][1]["p_records"][0]["quantity"]=="2"
    assert rpc.calls[-1][1]["p_records"][0]["occurred_at"]=="2026-12-01T07:30:00.000000+00:00"

def test_rpc_worker_does_not_contact_unconfigured_or_mismatched_adapter():
    s=scope();rpc=FakeRpc(s,integration_id=str(uuid4()))
    a=FixtureAdapter(s,{})
    w=RpcWarehouseWorker(rpc,{"fixture":a})
    assert w.run_once(s.integration_id,"missing")["state"]=="adapter_unavailable"
    assert not rpc.calls
    assert w.run_once(s.integration_id,"fixture")["state"]=="claim_unconfirmed"
    assert not a.calls and len(rpc.calls)==1

def test_rpc_worker_reports_unknown_commit_without_retry_or_false_receipt():
    s=scope();rpc=FakeRpc(s);rpc.commit_error=True
    a=FixtureAdapter(s,{None:Page(s,None,"c1",(record(),))})
    w=RpcWarehouseWorker(rpc,{"fixture":a})
    assert w.run_once(s.integration_id,"fixture")=={"state":"commit_unconfirmed","inserted":None}
    assert [name for name,_ in rpc.calls]==["wl_warehouse_claim","wl_warehouse_commit"]

def test_rpc_worker_reports_classified_failure_only():
    s=scope();rpc=FakeRpc(s)
    a=FixtureAdapter(s,{None:TransientAdapterError("fixture-sensitive")})
    w=RpcWarehouseWorker(rpc,{"fixture":a})
    assert w.run_once(s.integration_id,"fixture")["state"]=="retry"
    assert rpc.calls[-1][0]=="wl_warehouse_fail"
    assert rpc.calls[-1][1]["p_category"]=="retry"
    assert "fixture-sensitive" not in str(rpc.calls)


from warehouse_integration import ScheduledSource, BoundedWarehouseScheduler

def test_scheduler_explicit_activation_and_fair_bounded_ticks():
    sources=[ScheduledSource(scope(),"fixture",True) for _ in range(3)]
    disabled=ScheduledSource(scope(),"fixture")
    class Worker:
        def __init__(self): self.calls=[]
        def run_once(self,ident,provider,*,expected_scope):
            self.calls.append((ident,expected_scope));return {"state":"commit_unconfirmed","inserted":None}
    w=Worker();scheduler=BoundedWarehouseScheduler(w,[*sources,disabled],max_sources=2)
    assert scheduler.tick()["deferred"]==1
    assert scheduler.tick()["attempted"]==2
    assert [x[0] for x in w.calls]==[s.scope.integration_id for s in [sources[0],sources[1],sources[2],sources[0]]]
    assert all(ident==s.integration_id for ident,s in w.calls)
    assert BoundedWarehouseScheduler(w,[disabled]).tick()=={"attempted":0,"deferred":0,"results":[]}
    with pytest.raises(ContractError): BoundedWarehouseScheduler(w,[sources[0],sources[0]])
    with pytest.raises(ContractError): BoundedWarehouseScheduler(w,sources,max_sources=21)

def test_scheduler_refuses_claim_for_wrong_site_before_provider_contact():
    s=scope();rpc=FakeRpc(s,site_id=str(uuid4()));a=FixtureAdapter(s,{})
    worker=RpcWarehouseWorker(rpc,{"fixture":a})
    result=BoundedWarehouseScheduler(worker,[ScheduledSource(s,"fixture",True)]).tick()
    assert result["results"][0]["result"]["state"]=="claim_unconfirmed"
    assert not a.calls and len(rpc.calls)==1

def test_scheduler_isolates_unexpected_worker_failure():
    sources=[ScheduledSource(scope(),"fixture",True) for _ in range(2)]
    class Worker:
        def run_once(self,ident,provider,*,expected_scope):
            if ident==sources[0].scope.integration_id:raise RuntimeError("private details")
            return {"state":"held","inserted":0}
    result=BoundedWarehouseScheduler(Worker(),sources).tick()
    assert [x["result"]["state"] for x in result["results"]]==["worker_unconfirmed","held"]
    assert "private details" not in str(result)
