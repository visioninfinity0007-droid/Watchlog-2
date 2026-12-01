import sys
from pathlib import Path
from datetime import datetime,timezone
from uuid import uuid4
import pytest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
from ticket_delivery import TicketDeliveryWorker

NOW=datetime(2026,12,1,8,tzinfo=timezone.utc)
class RPC:
 def __init__(self):
  self.job={"job_id":"42","lease_token":str(uuid4()),"lease_until":"2026-12-01T08:01:00Z"}
  self.payload={"job_id":"42","provider":"fixture","device_ref":"fixture-device","idempotency_key":"watchlog-ticket-42","title":"WatchLog update","body":"Open WatchLog to review your notifications.","path":"/admin/tickets/?site="+str(uuid4())+"&ticket=5"}
  self.calls=[];self.finish=True
 def call(self,name,**kw):
  self.calls.append((name,kw))
  if name.endswith("claim"):return [self.job]
  if name.endswith("prepare"):return self.payload
  if name.endswith("finish"):return self.finish
  raise AssertionError(name)
class Adapter:
 def __init__(self,outcome="provider_accepted"):self.outcome=outcome;self.calls=[]
 def send(self,**kw):
  self.calls.append(kw)
  if isinstance(self.outcome,Exception):raise self.outcome
  return self.outcome
def worker(r,a):return TicketDeliveryWorker(r,{"fixture":a},clock=lambda:NOW)

def test_confirmed_provider_acceptance_not_device_delivery():
 r=RPC();a=Adapter();w=worker(r,a)
 assert w.run_once("fixture")["jobs"]==[{"job_id":"42","state":"provider_accepted"}]
 assert a.calls[0]["idempotency_key"]=="watchlog-ticket-42"
 assert r.calls[-1][1]["p_outcome"]=="provider_accepted"

def test_no_unconfigured_provider_or_stale_preparation():
 r=RPC();a=Adapter();w=worker(r,a)
 assert w.run_once("missing")["state"]=="adapter_unavailable" and not r.calls
 r.payload=None
 assert w.run_once("fixture")["jobs"][0]["state"]=="held" and not a.calls

@pytest.mark.parametrize("change",[{"path":"https://external.invalid"},{"provider":"other"},{"device_ref":"https://unsafe.invalid"},{"body":"secret fixture"},{"idempotency_key":"wrong"}])
def test_mismatched_preparation_never_contacts_provider(change):
 r=RPC();r.payload.update(change);a=Adapter()
 assert worker(r,a).run_once("fixture")["jobs"][0]["state"]=="prepare_unconfirmed" and not a.calls

def test_unknown_response_never_retries_in_worker():
 r=RPC();a=Adapter(RuntimeError("fixture-sensitive"))
 assert worker(r,a).run_once("fixture")["jobs"][0]["state"]=="unconfirmed"
 assert len(a.calls)==1 and r.calls[-1][1]["p_outcome"]=="unconfirmed"
 assert "fixture-sensitive" not in str(r.calls)

def test_expired_claim_and_unconfirmed_finish():
 r=RPC();a=Adapter();r.job["lease_until"]="2026-12-01T07:59:59Z"
 assert worker(r,a).run_once("fixture")["jobs"][0]["state"]=="claim_unconfirmed"
 assert not a.calls
 r.job["lease_until"]="2026-12-01T08:01:00Z";r.finish=False
 assert worker(r,a).run_once("fixture")["jobs"][0]["state"]=="finish_unconfirmed"

@pytest.mark.parametrize("outcome",["retry","invalid_device","failed"])
def test_explicit_provider_outcome(outcome):
 r=RPC();a=Adapter(outcome)
 assert worker(r,a).run_once("fixture")["jobs"][0]["state"]==outcome
 assert r.calls[-1][1]["p_outcome"]==outcome
