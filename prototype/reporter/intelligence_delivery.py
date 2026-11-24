#!/usr/bin/env python3
"""Daily-intelligence delivery pipeline (items 1, 2, 8).

The default M1 path: wl_generate_daily_report (frozen snapshot, 0083) -> render WhatsApp + PDF
from THAT payload -> durable outbox (0084) with a provider idempotency key -> transport -> mark.

- One frozen snapshot per site/day; the PDF is generated and its reference saved to the snapshot.
- Delivery is durable + at-least-once: enqueue is idempotent, a crashed 'sending' attempt is
  reclaimed with the SAME idempotency key so a key-honoring provider dedups (effective-once).
- The transport is injected (mock in tests; Evolution WhatsApp in production).

Client delivery stays gated on a configured recipient — the pipeline never invents a destination.
"""
from __future__ import annotations

import hashlib

try:
    from intelligence_whatsapp import render_whatsapp
    import intelligence_pdf as ipdf
except ImportError:                                   # pragma: no cover - path shim
    import sys, pathlib
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    from intelligence_whatsapp import render_whatsapp
    import intelligence_pdf as ipdf


class MockTransport:
    """Deterministic transport that HONORS the idempotency key (a key-honoring provider): the
    same key never sends twice, so a crashed-then-reclaimed attempt is effective-once."""
    name = "whatsapp"

    def __init__(self, fail_dests=None):
        self.sent = []
        self.fail = set(fail_dests or [])
        self._by_key = {}

    def send(self, destination, text, idempotency_key):
        if idempotency_key in self._by_key:
            return (True, self._by_key[idempotency_key], None)     # provider dedup
        if destination in self.fail:
            return (False, None, "mock transport failure")
        pid = f"mock-{len(self.sent) + 1}"
        self.sent.append((destination, text, pid, idempotency_key))
        self._by_key[idempotency_key] = pid
        return (True, pid, None)


def enqueue_site_day(cur, site_id, tenant_id, report_date, *,
                     channels=("whatsapp",), destination=None):
    """Freeze the report and enqueue only the enabled recipients in scope."""
    gen = cur.execute("select wl_generate_daily_report(%s, %s::date)", (site_id, report_date)).fetchone()[0]
    rid, payload = gen["report_id"], gen["payload"]

    pdf = ipdf.render_pdf(payload)
    if pdf:
        cur.execute("select wl_set_report_pdf(%s, %s, %s)", (rid, hashlib.sha256(pdf).hexdigest(), len(pdf)))

    enabled = cur.execute("select wl_reporting_enabled(%s)", (tenant_id,)).fetchone()[0]
    if not enabled:
        cur.execute("select wl_set_report_delivery_status(%s, 'skipped')", (rid,))
        return {"report_id": rid, "enqueued": 0, "skipped": True, "pdf_saved": bool(pdf)}

    enqueued = 0
    for channel in channels:
        recips = cur.execute(
            """select distinct destination from report_recipients where tenant_id = %s and enabled
                and (site_id is null or site_id = %s) and channel in (%s, 'both')
                and (%s::text is null or destination = %s)""",
            (tenant_id, site_id, channel, destination, destination)).fetchall()
        for (dest,) in recips:
            cur.execute("select wl_outbox_enqueue(%s, %s, %s)", (rid, channel, dest))
        enqueued += len(recips)
    return {"report_id": rid, "enqueued": enqueued, "skipped": False, "pdf_saved": bool(pdf)}


def drain_outbox(cur, channel, transport, limit=100, stale_seconds=300, *,
                 site_id=None, report_date=None, destination=None):
    """Claim due deliveries in scope and render each from its frozen snapshot."""
    if site_id is not None or report_date is not None or destination is not None:
        claimed = cur.execute(
            "select wl_outbox_claim_scoped(%s, %s, %s, %s, %s, %s)",
            (channel, limit, stale_seconds, site_id, report_date, destination)).fetchone()[0]
    else:
        claimed = cur.execute(
            "select wl_outbox_claim(%s, %s, %s)", (channel, limit, stale_seconds)).fetchone()[0]
    res = {"attempted": len(claimed), "sent": 0, "failed": 0}
    reports = set()
    for row in claimed:
        snap = cur.execute("select wl_get_report_snapshot(%s)", (row["report_id"],)).fetchone()[0]
        payload = (snap or {}).get("payload") or {}
        text = render_whatsapp(payload)
        ok, provider_id, err = transport.send(row["destination"], text, row["idempotency_key"])
        cur.execute("select wl_outbox_mark(%s, %s, %s, %s)", (row["id"], ok, provider_id, err))
        if row["report_id"] is not None:
            reports.add(row["report_id"])
        res["sent" if ok else "failed"] += 1
    for report_id in sorted(reports):
        cur.execute("select wl_outbox_refresh_report_delivery(%s)", (report_id,))
    return res


def drain_unconfirmed_provider(cur, channel, transport, *, site_id=None, report_date=None,
                               destination=None, limit=100):
    """Commit the hold before calling a provider that cannot deduplicate retries."""
    result = {"attempted": 0, "sent": 0, "uncertain": 0}
    for _ in range(limit):
        row = cur.execute(
            "select wl_outbox_begin_provider_attempt(%s, %s, %s, %s)",
            (channel, site_id, report_date, destination)).fetchone()[0]
        if row is None:
            break
        cur.execute("select wl_outbox_refresh_report_delivery(%s)", (row["report_id"],))
        cur.connection.commit()
        result["attempted"] += 1

        snapshot = cur.execute("select wl_get_report_snapshot(%s)", (row["report_id"],)).fetchone()[0]
        payload = (snapshot or {}).get("payload")
        if not isinstance(payload, dict) or not payload:
            result["uncertain"] += 1
            cur.connection.commit()
            continue
        text = render_whatsapp(payload)
        ok, message_id, _ = transport.send(row["destination"], text, row["idempotency_key"])
        if ok:
            cur.execute("select wl_outbox_mark(%s, true, %s, null)", (row["id"], message_id))
            cur.execute("select wl_outbox_refresh_report_delivery(%s)", (row["report_id"],))
            result["sent"] += 1
        else:
            result["uncertain"] += 1
        cur.connection.commit()
    return result


def deliver_site_day(cur, site_id, tenant_id, report_date, *, transport, dry_run=False):
    """Convenience: enqueue this site's report then drain the WhatsApp outbox."""
    enq = enqueue_site_day(cur, site_id, tenant_id, report_date)
    if dry_run or enq["skipped"]:
        return {**enq, "attempted": 0, "sent": 0, "failed": 0}
    return {**enq, **drain_outbox(cur, "whatsapp", transport, site_id=site_id, report_date=report_date)}


__all__ = ["deliver_site_day", "enqueue_site_day", "drain_outbox", "MockTransport"]
