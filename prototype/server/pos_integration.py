"""WL-11 offline POS adapter acceptance contract, not a live provider or ledger.

Only opaque IDs and normalized financial records. A vendor must establish the
window completeness assertion independently. No camera-derived sales or PII.
"""
from dataclasses import dataclass
from typing import Protocol
import re
from warehouse_integration import Scope, ContractError, token, instant, cursor_text

MAX_PAGE=200
MAX_PAGES=20
MAX_MINOR=10**12

@dataclass(frozen=True)
class PosWindow:
    scope: Scope
    start: str
    end: str
    currency: str
    def __post_init__(self):
        if not isinstance(self.scope, Scope):
            raise ContractError("explicit POS scope required")
        object.__setattr__(self,"start",instant(self.start))
        object.__setattr__(self,"end",instant(self.end))
        if self.start>=self.end or not isinstance(self.currency,str) or not re.fullmatch(r"[A-Z]{3}",self.currency):
            raise ContractError("invalid POS window or currency")

@dataclass(frozen=True)
class PosRecord:
    source_id: str
    revision: int
    kind: str
    status: str
    occurred_at: str
    amount_minor: int
    currency: str
    def __post_init__(self):
        token(self.source_id)
        if type(self.revision) is not int or not 1<=self.revision<=2**31-1:
            raise ContractError("invalid POS revision")
        if self.kind not in ("sale","refund") or self.status not in ("completed","pending","void"):
            raise ContractError("unsupported POS state")
        if type(self.amount_minor) is not int or not 0<=self.amount_minor<=MAX_MINOR:
            raise ContractError("bounded integer minor units required")
        if not isinstance(self.currency,str) or not re.fullmatch(r"[A-Z]{3}",self.currency):
            raise ContractError("invalid currency")
        object.__setattr__(self,"occurred_at",instant(self.occurred_at))

@dataclass(frozen=True)
class PosPage:
    window: PosWindow
    requested_cursor: str | None
    next_cursor: str | None
    records: tuple[PosRecord,...]
    has_more: bool
    complete: bool=False
    def validate(self,window,cursor,limit):
        if self.window!=window or self.requested_cursor!=cursor:
            raise ContractError("POS page scope or window mismatch")
        cursor_text(self.next_cursor)
        if type(self.has_more) is not bool or type(self.complete) is not bool or (self.has_more and self.complete):
            raise ContractError("invalid completeness assertion")
        if not isinstance(self.records,tuple) or len(self.records)>limit:
            raise ContractError("POS page bound exceeded")
        if (self.records or self.has_more) and (self.next_cursor is None or self.next_cursor==cursor):
            raise ContractError("POS cursor must advance")
        if cursor is not None and self.next_cursor is None:
            raise ContractError("POS cursor cannot reset")
        for r in self.records:
            if not isinstance(r,PosRecord) or r.currency!=window.currency or not window.start<=r.occurred_at<window.end:
                raise ContractError("POS record outside requested currency or time window")

class PosAdapter(Protocol):
    def fetch(self,window:PosWindow,cursor:str|None,limit:int)->PosPage: ...

class FixturePosAdapter:
    def __init__(self,window,pages):
        self.window=window;self.pages=dict(pages);self.calls=[]
    def fetch(self,window,cursor,limit):
        if window!=self.window:
            raise ContractError("fixture scope mismatch")
        self.calls.append(cursor)
        page=self.pages.get(cursor)
        if not isinstance(page,PosPage):
            raise ContractError("fixture page missing")
        return page

def reconcile_fixture(window,adapter,*,max_pages=MAX_PAGES,enabled=False):
    """Bounded full-window acceptance; atomic return, no persistent writes.

    Unknown or incomplete windows deliberately have no monetary totals. Older
    revisions are retained for conflict detection; only latest revision counts.
    The result is provider-recorded gross sales/refunds, not audited revenue.
    """
    if not isinstance(window,PosWindow) or type(enabled) is not bool or type(max_pages) is not int or not 1<=max_pages<=MAX_PAGES:
        raise ContractError("invalid POS fixture configuration")
    def result(state, pages=0, **values):
        return {"state":state,"scope":window.scope.key(),"start":window.start,"end":window.end,"currency":window.currency,"pages":pages,"sale_records":None,"refund_records":None,"gross_sales_minor":None,"refund_minor":None,**values}
    if not enabled:
        return result("disabled")
    cursor=None;seen=set();versions={};latest={}
    for n in range(1,max_pages+1):
        page=adapter.fetch(window,cursor,MAX_PAGE)
        if not isinstance(page,PosPage):
            raise ContractError("missing normalized POS page")
        page.validate(window,cursor,MAX_PAGE)
        if page.next_cursor!=cursor:
            if page.next_cursor in seen:
                raise ContractError("POS cursor cycle")
            seen.add(page.next_cursor)
        for r in page.records:
            k=(r.source_id,r.revision)
            if k in versions and versions[k]!=r:
                raise ContractError("conflicting POS revision")
            old=latest.get(r.source_id)
            if old and old.kind!=r.kind:
                raise ContractError("POS source kind changed")
            versions[k]=r
            if old is None or r.revision>old.revision:
                latest[r.source_id]=r
        cursor=page.next_cursor
        if not page.has_more:
            if not page.complete:
                return result("incomplete",n)
            sales=[r for r in latest.values() if r.status=="completed" and r.kind=="sale"]
            refunds=[r for r in latest.values() if r.status=="completed" and r.kind=="refund"]
            return result("source_complete",n,sale_records=len(sales),refund_records=len(refunds),gross_sales_minor=sum(r.amount_minor for r in sales),refund_minor=sum(r.amount_minor for r in refunds))
    return result("page_limit",max_pages)

def reconcile_and_record(window, adapter, *, approved_revision, business_date, expected_revision, request_id, rpc, enabled=False, max_pages=MAX_PAGES):
    """Authorized worker boundary: normalize a full window and submit only aggregate results.

    The supplied RPC transport must have service authority. Server revalidates source approval,
    date and exact operating window. Caller owns request IDs across ambiguous transport retries;
    no automatic retries or provider connection are created here.
    """
    from datetime import date
    from uuid import UUID
    if not isinstance(window, PosWindow) or type(enabled) is not bool:
        raise ContractError("explicit POS configuration required")
    if not enabled:
        return {"state":"disabled","receipt":None}
    if type(approved_revision) is not int or approved_revision<1 or type(expected_revision) is not int or expected_revision<0 or type(business_date) is not str or type(request_id) is not str:
        raise ContractError("explicit source approval and receipt reference required")
    try:
        if date.fromisoformat(business_date).isoformat()!=business_date or str(UUID(request_id))!=request_id:
            raise ValueError()
    except ValueError as exc:
        raise ContractError("invalid date or request reference") from exc
    result=reconcile_fixture(window,adapter,max_pages=max_pages,enabled=True)
    tenant,site,source=window.scope.key()
    result["scope"]=list(result["scope"])
    receipt=rpc("wl_record_pos_window",{"p_tenant":tenant,"p_site":site,"p_source":source,
        "p_source_revision":approved_revision,"p_date":business_date,"p_expected":expected_revision,
        "p_request":request_id,"p_result":result})
    if not isinstance(receipt,dict) or receipt.get("site_id")!=site or receipt.get("date")!=business_date or receipt.get("state")!=result["state"] or type(receipt.get("revision")) is not int or receipt["revision"]!=expected_revision+1 or type(receipt.get("source_revision")) is not int or receipt["source_revision"]!=approved_revision:
        raise ContractError("POS persistence receipt unconfirmed; reconcile before retrying")
    return {"state":result["state"],"receipt":receipt}
