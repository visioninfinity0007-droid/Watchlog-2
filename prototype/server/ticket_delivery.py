"""Server-only WL-27 delivery worker; an approved adapter and RPC client are injected.

No network transport, provider secret, scheduler, or real device is configured here.
A provider must classify retry ONLY when nonacceptance is confirmed. Any ambiguous
response is unconfirmed and must not be automatically resent.
"""
from datetime import datetime, timezone
import re
from uuid import UUID

PATH = re.compile(r"/admin/tickets/\?site=([0-9a-f-]{36})&ticket=([1-9][0-9]{0,18})\Z")
DEVICE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}\Z")
OUTCOMES = frozenset({"provider_accepted","retry","failed","invalid_device","unconfirmed"})


class TicketDeliveryWorker:
    def __init__(self, rpc, adapters, clock=lambda: datetime.now(timezone.utc)):
        self.rpc, self.adapters, self.clock = rpc, dict(adapters), clock

    def run_once(self, provider, limit=20):
        if provider not in self.adapters:
            return {"state":"adapter_unavailable","jobs":[]}
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ValueError("bounded delivery limit required")
        try:
            jobs = self.rpc.call("wl_ticket_delivery_claim",p_provider=provider,p_limit=limit)
        except Exception:
            return {"state":"claim_unconfirmed","jobs":[]}
        if not isinstance(jobs,list) or len(jobs)>limit:
            return {"state":"claim_unconfirmed","jobs":[]}
        results=[]
        seen=set()
        for job in jobs:
            try:
                job_id=job["job_id"]
                if not isinstance(job_id,str) or not re.fullmatch(r"[1-9][0-9]{0,18}",job_id) or job_id in seen:
                    raise ValueError()
                lease=str(UUID(job["lease_token"]))
                deadline=datetime.fromisoformat(job["lease_until"].replace("Z","+00:00"))
                if deadline<=self.clock():
                    raise ValueError()
                seen.add(job_id)
            except (TypeError,KeyError,AttributeError,ValueError):
                results.append({"state":"claim_unconfirmed"})
                continue
            try:
                payload=self.rpc.call("wl_ticket_delivery_prepare",p_job=job_id,p_lease=lease)
            except Exception:
                results.append({"job_id":job_id,"state":"prepare_unconfirmed"})
                continue
            if payload is None:
                results.append({"job_id":job_id,"state":"held"})
                continue
            try:
                if not isinstance(payload,dict) or payload["job_id"]!=job_id or payload["provider"]!=provider:
                    raise ValueError()
                if payload["idempotency_key"]!="watchlog-ticket-"+job_id or not DEVICE.fullmatch(payload["device_ref"]):
                    raise ValueError()
                if payload["title"]!="WatchLog update" or payload["body"]!="Open WatchLog to review your notifications.":
                    raise ValueError()
                m=PATH.fullmatch(payload["path"])
                if not m or str(UUID(m[1]))!=m[1] or deadline<=self.clock():
                    raise ValueError()
            except (KeyError,TypeError,ValueError):
                results.append({"job_id":job_id,"state":"prepare_unconfirmed"})
                continue
            try:
                outcome=self.adapters[provider].send(device_ref=payload["device_ref"],
                    idempotency_key=payload["idempotency_key"],title=payload["title"],body=payload["body"],path=payload["path"])
                if not isinstance(outcome,str) or outcome not in OUTCOMES:
                    outcome="unconfirmed"
            except Exception:
                outcome="unconfirmed"
            try:
                receipt=self.rpc.call("wl_ticket_delivery_finish",p_job=job_id,p_lease=lease,p_outcome=outcome)
            except Exception:
                receipt=None
            results.append({"job_id":job_id,"state":outcome if receipt is True else "finish_unconfirmed"})
        return {"state":"processed","jobs":results}
