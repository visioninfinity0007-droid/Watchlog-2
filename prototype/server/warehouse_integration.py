"""WL-30 vendor-neutral warehouse synchronization contract.

This is an offline/synthetic implementation. It does not implement a Z30
protocol, discover hardware, store provider credentials or contact any endpoint.
An authorized provider adapter must normalize source records into this contract.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import json
import re
import sqlite3
from pathlib import Path
from typing import Protocol
from uuid import UUID

MAX_PAGE = 200
MAX_RETRY_SECONDS = 900
KINDS = frozenset({"stock_movement", "goods_received", "dispatch",
                   "loading_schedule", "inventory_adjustment", "transaction",
                   "order_status", "exception"})
TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}\Z")
UTC = timezone.utc


class ContractError(ValueError):
    """A malformed or conflicting batch must not advance its checkpoint."""


class TransientAdapterError(RuntimeError):
    """Only explicitly classified transient provider errors are retried."""


class AdapterBlocked(RuntimeError):
    """Missing authorization, invalid configuration or unsupported adapter."""


def token(value):
    if not isinstance(value, str) or not TOKEN.fullmatch(value) or "://" in value:
        raise ContractError("invalid source reference")
    return value


def uuid_text(value):
    try:
        return str(UUID(str(value)))
    except (ValueError, TypeError, AttributeError):
        raise ContractError("invalid integration scope") from None


def instant(value):
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00")) if isinstance(value, str) else value
        if not isinstance(dt, datetime) or dt.tzinfo is None or dt.utcoffset() is None:
            raise ValueError()
        return dt.astimezone(UTC).isoformat(timespec="microseconds")
    except (TypeError, ValueError, OverflowError):
        raise ContractError("timezone-aware source timestamp required") from None


def cursor_text(value):
    # Opaque checkpoint, NOT an authenticated URL or bearer credential.
    if value is not None:
        return token(value)
    return None


@dataclass(frozen=True)
class Scope:
    tenant_id: str
    site_id: str
    integration_id: str

    def __post_init__(self):
        for field in ("tenant_id", "site_id", "integration_id"):
            object.__setattr__(self, field, uuid_text(getattr(self, field)))

    def key(self):
        return self.tenant_id, self.site_id, self.integration_id


@dataclass(frozen=True)
class Record:
    """A versioned source record, not an inventory quantity derived from footage.

    References must be opaque business identifiers, not names, secrets or raw
    customer payloads. Corrections require a monotonically higher source revision.
    """
    source_id: str
    revision: int
    kind: str
    occurred_at: str
    state: str
    zone_ref: str | None = None
    quantity: str | None = None
    unit: str | None = None

    def __post_init__(self):
        token(self.source_id)
        if type(self.revision) is not int or not 1 <= self.revision <= 2**31-1:
            raise ContractError("invalid source revision")
        if self.kind not in KINDS:
            raise ContractError("unsupported warehouse record kind")
        token(self.state)
        object.__setattr__(self, "occurred_at", instant(self.occurred_at))
        if self.zone_ref is not None:
            token(self.zone_ref)
        if self.quantity is None:
            if self.unit is not None:
                raise ContractError("quantity and unit must be supplied together")
        else:
            if not isinstance(self.quantity, str) or not re.fullmatch(r"-?[0-9]{1,12}(?:\.[0-9]{1,6})?", self.quantity):
                raise ContractError("bounded decimal string required")
            token(self.unit)
            try:
                amount = Decimal(self.quantity)
                if not amount.is_finite():
                    raise InvalidOperation()
            except InvalidOperation:
                raise ContractError("invalid quantity") from None
            object.__setattr__(self, "quantity", format(amount.normalize(), "f") if amount else "0")

    def payload(self):
        # Deliberate allowlist: no arbitrary provider JSON or camera-derived facts.
        return json.dumps({name: getattr(self, name) for name in (
            "source_id", "revision", "kind", "occurred_at", "state",
            "zone_ref", "quantity", "unit")}, sort_keys=True, separators=(",", ":"))


@dataclass(frozen=True)
class Page:
    scope: Scope
    requested_cursor: str | None
    next_cursor: str | None
    records: tuple[Record, ...]
    has_more: bool = False

    def validate(self, scope, cursor, limit):
        if self.scope != scope or self.requested_cursor != cursor:
            raise ContractError("page scope or checkpoint does not match request")
        cursor_text(self.next_cursor)
        if not isinstance(self.records, tuple) or len(self.records) > limit:
            raise ContractError("page exceeds requested bound")
        if type(self.has_more) is not bool or any(not isinstance(r, Record) for r in self.records):
            raise ContractError("invalid normalized page")
        if (self.records or self.has_more) and (
                self.next_cursor is None or self.next_cursor == cursor):
            raise ContractError("nonempty or continuing page must advance cursor")
        if cursor is not None and self.next_cursor is None:
            raise ContractError("checkpoint cannot reset")


class Adapter(Protocol):
    def fetch(self, scope: Scope, cursor: str | None, limit: int) -> Page: ...


class FixtureAdapter:
    """Explicit in-memory fake pages; never makes a network request."""
    def __init__(self, scope: Scope, pages):
        self.scope = scope
        self.pages = dict(pages)
        self.calls = []

    def fetch(self, scope, cursor, limit):
        if scope != self.scope:
            raise AdapterBlocked("fixture scope mismatch")
        self.calls.append((scope, cursor, limit))
        result = self.pages.get(cursor)
        if isinstance(result, Exception):
            raise result
        if not isinstance(result, Page):
            raise AdapterBlocked("fixture page unavailable")
        return result


SCHEMA = """
create table if not exists integrations(
 tenant_id text not null, site_id text not null, integration_id text not null,
 provider_ref text not null, enabled integer not null check(enabled in (0,1)),
 cursor text, failures integer not null default 0,
 state text not null default 'not_run',
 last_attempt text, last_success text, retry_at text,
 primary key(tenant_id,site_id,integration_id)
);
create table if not exists checkpoints(
 tenant_id text not null, site_id text not null, integration_id text not null,
 cursor text not null,
 primary key(tenant_id,site_id,integration_id,cursor),
 foreign key(tenant_id,site_id,integration_id)
 references integrations(tenant_id,site_id,integration_id)
);
create table if not exists source_records(
 tenant_id text not null, site_id text not null, integration_id text not null,
 source_id text not null, revision integer not null, kind text not null,
 occurred_at text not null, received_at text not null, payload text not null,
 primary key(tenant_id,site_id,integration_id,source_id,revision),
 foreign key(tenant_id,site_id,integration_id)
 references integrations(tenant_id,site_id,integration_id)
);
"""


class FixtureStore:
    """Transactional local test store. Not a production tenant authorization layer.

    All access requires an explicitly registered scope. Production needs a
    server-side tenant/site membership check, RLS, provider secret vault and
    durable polling leases; do not expose this SQLite fixture as a web API.
    """
    def __init__(self, path: Path):
        self.db = sqlite3.connect(path, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("pragma foreign_keys=on")
        self.db.executescript(SCHEMA)

    def close(self):
        self.db.close()

    def register(self, scope, provider_ref, enabled=False):
        token(provider_ref)
        if type(enabled) is not bool:
            raise ContractError("explicit enablement required")
        with self.db:
            self.db.execute("insert into integrations(tenant_id,site_id,integration_id,provider_ref,enabled) values(?,?,?,?,?)",
                            (*scope.key(), provider_ref, int(enabled)))

    def state(self, scope):
        r = self.db.execute("select * from integrations where tenant_id=? and site_id=? and integration_id=?",scope.key()).fetchone()
        if r is None:
            raise AdapterBlocked("integration scope not registered")
        return dict(r)

    def set_enabled(self, scope, enabled):
        if type(enabled) is not bool:
            raise ContractError("explicit enablement required")
        self.state(scope)
        self.db.execute("update integrations set enabled=?,state='not_run',retry_at=null,failures=0 where tenant_id=? and site_id=? and integration_id=?",
                        (int(enabled),*scope.key()))

    def apply(self, scope, page, expected_cursor, now, limit=MAX_PAGE):
        page.validate(scope, expected_cursor, limit)
        now = instant(now)
        self.db.execute("begin immediate")
        try:
            state = self.state(scope)
            if not state["enabled"] or state["cursor"] != expected_cursor:
                raise AdapterBlocked("integration disabled or checkpoint changed")
            if page.next_cursor is not None and page.next_cursor != expected_cursor:
                known = self.db.execute("select 1 from checkpoints where tenant_id=? and site_id=? and integration_id=? and cursor=?",(*scope.key(),page.next_cursor)).fetchone()
                if known:
                    raise ContractError("provider checkpoint cycle")
                self.db.execute("insert into checkpoints values(?,?,?,?)",(*scope.key(),page.next_cursor))
            inserted = 0
            for r in page.records:
                key = (*scope.key(), r.source_id, r.revision)
                old = self.db.execute("select payload from source_records where tenant_id=? and site_id=? and integration_id=? and source_id=? and revision=?", key).fetchone()
                body = r.payload()
                if old is not None:
                    if old["payload"] != body:
                        raise ContractError("same source revision has conflicting content")
                    continue
                latest = self.db.execute("select kind,revision from source_records where tenant_id=? and site_id=? and integration_id=? and source_id=? order by revision desc limit 1",key[:-1]).fetchone()
                if latest and latest["kind"] != r.kind:
                    raise ContractError("source record kind cannot change")
                # Retain late older versions as provenance without overwriting latest.
                self.db.execute("insert into source_records values(?,?,?,?,?,?,?,?,?)",
                                (*key,r.kind,r.occurred_at,now,body))
                inserted += 1
            self.db.execute("update integrations set cursor=?,failures=0,state='ok',last_attempt=?,last_success=?,retry_at=null where tenant_id=? and site_id=? and integration_id=?",
                            (page.next_cursor,now,now,*scope.key()))
            self.db.execute("commit")
            return inserted
        except BaseException:
            self.db.execute("rollback")
            raise

    def failure(self, scope, expected_cursor, now, category):
        """Do not record raw provider errors or advance cursor on failure."""
        if category not in ("retry", "blocked", "invalid_contract"):
            raise ContractError("invalid failure classification")
        current = self.state(scope)
        if not current["enabled"] or current["cursor"] != expected_cursor:
            return
        failures = min(1000000,current["failures"]+1)
        retry_at = None
        if category == "retry":
            retry_at = instant(now + timedelta(seconds=min(MAX_RETRY_SECONDS,15*2**min(6,failures-1))))
        self.db.execute("update integrations set state=?,failures=?,last_attempt=?,retry_at=? where tenant_id=? and site_id=? and integration_id=? and cursor is ? and enabled=1",
                        (category,failures,instant(now),retry_at,*scope.key(),expected_cursor))

    def latest(self, scope):
        self.state(scope)
        rows = self.db.execute("""select r.payload from source_records r
          where r.tenant_id=? and r.site_id=? and r.integration_id=?
          and not exists(select 1 from source_records n where n.tenant_id=r.tenant_id
          and n.site_id=r.site_id and n.integration_id=r.integration_id
          and n.source_id=r.source_id and n.revision>r.revision)
          order by r.source_id""", scope.key()).fetchall()
        return [Record(**json.loads(row["payload"])) for row in rows]


def sync_once(store, scope, adapter, now, limit=MAX_PAGE):
    """One bounded page per call. External scheduler may call again after retry_at."""
    now = datetime.fromisoformat(instant(now))
    if type(limit) is not int or not 1 <= limit <= MAX_PAGE:
        raise ContractError("invalid page size")
    current = store.state(scope)
    if not current["enabled"] or current["state"] in ("blocked","invalid_contract"):
        return {"state":"held","inserted":0}
    if current["retry_at"] and current["retry_at"] > instant(now):
        return {"state":"backoff","inserted":0}
    cursor = current["cursor"]
    try:
        page = adapter.fetch(scope,cursor,limit)
        if not isinstance(page,Page):
            raise ContractError("adapter returned invalid page")
        inserted = store.apply(scope,page,cursor,now,limit)
        return {"state":"ok","inserted":inserted,"has_more":page.has_more}
    except TransientAdapterError:
        category = "retry"
    except ContractError:
        category = "invalid_contract"
    except AdapterBlocked:
        category = "blocked"
    except Exception:
        # Unknown errors require review, not unlimited automated retries.
        category = "blocked"
    store.failure(scope,cursor,now,category)
    return {"state":category,"inserted":0}


@dataclass(frozen=True)
class Observation:
    scope: Scope
    zone_ref: str
    start: str
    end: str
    coverage: str   # complete, partial, unavailable; supplied by approved evidence pipeline
    activity: bool | None
    evidence_refs: tuple[int, ...]

    def __post_init__(self):
        token(self.zone_ref)
        object.__setattr__(self,"start",instant(self.start))
        object.__setattr__(self,"end",instant(self.end))
        if self.start >= self.end or self.coverage not in ("complete","partial","unavailable"):
            raise ContractError("invalid evidence window")
        if self.activity is not None and type(self.activity) is not bool:
            raise ContractError("activity must be boolean or unknown")
        if not isinstance(self.evidence_refs,tuple) or len(self.evidence_refs)>200 or any(type(i) is not int or i<=0 for i in self.evidence_refs):
            raise ContractError("invalid evidence references")
        if self.activity is not None and not self.evidence_refs:
            raise ContractError("observed activity requires evidence")
        if self.coverage == "unavailable" and (self.activity is not None or self.evidence_refs):
            raise ContractError("unavailable evidence cannot establish activity")


def reconcile_loading(store, scope, observation: Observation):
    """Compare scoped recorded receipt/dispatch activity with sampled zone evidence.

    Never infer inventory quantities, losses, sales or individual productivity.
    A mismatch is a candidate for authorized human review, not a proven discrepancy.
    """
    if scope != observation.scope:
        raise ContractError("observation scope mismatch")
    source = store.state(scope)
    records = store.latest(scope)
    relevant = [r for r in records if r.kind in ("goods_received","dispatch")
                and r.zone_ref == observation.zone_ref and observation.start <= r.occurred_at < observation.end]
    # No assumptions about vendor state labels or authoritative source completeness.
    # Even records without a visible sample are not proof of missing stock.
    if not source["enabled"] or source["state"] != "ok":
        status = "source_unavailable"
    elif observation.coverage != "complete" or observation.activity is None:
        status = "insufficient_evidence"
    elif relevant and observation.activity:
        status = "activity_and_records_observed"
    elif relevant:
        status = "records_without_observed_activity"
    elif observation.activity:
        status = "activity_without_matching_records"
    else:
        status = "no_activity_or_matching_records_in_window"
    # A successful poll does not prove complete provider history for the window.
    # Source rows are provenance, not a calibrated count of physical movements.
    return {"status":status,"record_count":len(relevant),
            "source_refs":tuple(sorted(r.source_id for r in relevant)),
            "source_last_success":source["last_success"],
            "source_window_completeness":"unknown",
            "evidence_refs":observation.evidence_refs,
            "inventory_quantity_from_camera":None,
            "requires_human_review":status in ("records_without_observed_activity","activity_without_matching_records")}

class RpcWarehouseWorker:
    """Explicit server-side worker adapter for the WL-30 RPC contract.

    Transport is injected and must be an approved server-only RPC client. This
    module never reads or persists credentials and never accepts caller-supplied
    endpoint URLs. The adapter map is configured by the service operator.
    """
    def __init__(self, rpc, adapters):
        self.rpc = rpc
        self.adapters = dict(adapters)
        for key in self.adapters:
            token(key)

    def run_once(self, integration_id, provider_ref, *, expected_scope=None):
        integration_id = uuid_text(integration_id)
        token(provider_ref)
        adapter = self.adapters.get(provider_ref)
        if adapter is None:
            return {"state":"adapter_unavailable","inserted":0}
        try:
            lease = self.rpc.call("wl_warehouse_claim",
                                  p_integration=integration_id,p_provider=provider_ref)
        except Exception:
            return {"state":"claim_unconfirmed","inserted":0}
        if lease is None:
            return {"state":"held","inserted":0}
        # A malformed or mismatched claim is not authority to contact a provider.
        try:
            if not isinstance(lease,dict) or lease.get("provider_ref")!=provider_ref:
                raise ContractError("invalid lease")
            scope=Scope(lease["tenant_id"],lease["site_id"],lease["integration_id"])
            if scope.integration_id!=integration_id or (expected_scope is not None and scope!=expected_scope):
                raise ContractError("invalid lease scope")
            lease_token=uuid_text(lease["lease_token"])
            cursor=cursor_text(lease["cursor"])
            limit=lease["limit"]
            if type(limit) is not int or not 1<=limit<=MAX_PAGE:
                raise ContractError("invalid lease bound")
            instant(lease["lease_until"])
        except (KeyError,TypeError,ContractError):
            return {"state":"claim_unconfirmed","inserted":0}

        try:
            page=adapter.fetch(scope,cursor,limit)
            if not isinstance(page,Page):
                raise ContractError("invalid adapter result")
            page.validate(scope,cursor,limit)
        except TransientAdapterError:
            return self._fail(integration_id,lease_token,"retry")
        except ContractError:
            return self._fail(integration_id,lease_token,"invalid_contract")
        except Exception:
            return self._fail(integration_id,lease_token,"blocked")

        try:
            result=self.rpc.call("wl_warehouse_commit",
                p_integration=scope.integration_id,p_tenant=scope.tenant_id,p_site=scope.site_id,
                p_lease=lease_token,p_cursor=cursor,p_next_cursor=page.next_cursor,
                p_has_more=page.has_more,p_records=[json.loads(r.payload()) for r in page.records])
        except Exception:
            # Transport failure is not proof of rollback. Do not retry the page
            # with guessed cursor or report failure against a potentially used lease.
            return {"state":"commit_unconfirmed","inserted":None}
        if (not isinstance(result,dict) or result.get("ok") is not True
            or result.get("cursor")!=page.next_cursor or result.get("has_more") is not page.has_more
            or type(result.get("inserted")) is not int or not 0<=result["inserted"]<=len(page.records)):
            return {"state":"commit_unconfirmed","inserted":None}
        return {"state":"ok","inserted":result["inserted"],"has_more":page.has_more}

    def _fail(self,integration_id,lease_token,category):
        try:
            receipt=self.rpc.call("wl_warehouse_fail",p_integration=integration_id,
                                  p_lease=lease_token,p_category=category)
        except Exception:
            receipt=None
        return {"state":category if receipt is True else "failure_unconfirmed","inserted":0}


@dataclass(frozen=True)
class ScheduledSource:
    scope: Scope
    provider_ref: str
    enabled: bool = False

    def __post_init__(self):
        if not isinstance(self.scope, Scope) or type(self.enabled) is not bool:
            raise ContractError("explicit scoped source configuration required")
        token(self.provider_ref)


class BoundedWarehouseScheduler:
    """One bounded tick, no automatic source activation or discovery.

    An approved service supplies explicit sources and calls tick on its own
    cadence. SQL remains the durable lease/backoff authority. No in-tick retry,
    even for ambiguous commits. Round-robin position is process-local, not a
    durable scheduling receipt. Adapter transports must enforce their own timeouts.
    """
    def __init__(self, worker, sources, *, max_sources=10):
        self.worker = worker
        self.sources = tuple(sources)
        if (type(max_sources) is not int or not 1 <= max_sources <= 20 or
                len(self.sources) > 200 or any(not isinstance(s, ScheduledSource) for s in self.sources)):
            raise ContractError("invalid scheduler bounds or source configuration")
        if len({s.scope.integration_id for s in self.sources}) != len(self.sources):
            raise ContractError("duplicate scheduled integration")
        self.enabled = tuple(s for s in self.sources if s.enabled)
        self.max_sources = max_sources
        self.offset = 0

    def tick(self):
        n = len(self.enabled)
        count = min(n, self.max_sources)
        results = []
        for i in range(count):
            source = self.enabled[(self.offset+i)%n]
            try:
                result = self.worker.run_once(source.scope.integration_id, source.provider_ref,
                                              expected_scope=source.scope)
            except Exception:
                result = {"state":"worker_unconfirmed","inserted":None}
            results.append({"integration_id":source.scope.integration_id, "result":result})
        if n:
            self.offset = (self.offset+count)%n
        return {"attempted":count,"deferred":n-count,"results":results}
