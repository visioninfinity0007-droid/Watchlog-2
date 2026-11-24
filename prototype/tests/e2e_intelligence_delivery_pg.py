#!/usr/bin/env python3
"""Daily-intelligence delivery pipeline (items 1, 2, 8) — snapshot -> outbox -> provider.

Rolled-back txn over the full stack. Proves the production path: the report is a frozen snapshot,
a real PDF is generated and its reference saved to the snapshot, delivery goes through the durable
outbox, and the crash edge (provider accepted, process died before persisting) is recovered
effective-once via the idempotency key. Entitlement gates delivery.

    python prototype/tests/e2e_intelligence_delivery_pg.py
"""
from __future__ import annotations

import re, sys
from pathlib import Path
from unittest.mock import MagicMock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "reporter"))
ENV = {}
for line in (ROOT.parent / ".env").read_text(errors="ignore").splitlines() \
        if (ROOT.parent / ".env").exists() else []:
    m = re.match(r"^([A-Za-z0-9_]+)=(.*)$", line)
    if m: ENV.setdefault(m.group(1), m.group(2).strip().strip('"').strip("'"))
import os
for k in ("SUPABASE_DB_HOST","SUPABASE_DB_PORT","SUPABASE_DB_USER","SUPABASE_DB_PASSWORD","SUPABASE_DB_NAME"):
    if os.environ.get(k): ENV[k] = os.environ[k]
import psycopg  # noqa: E402
import intelligence_delivery as deliv  # noqa: E402

# This integration test intentionally uses the already-applied canonical schema.
# Replaying historical migrations here can downgrade hardened functions inside
# the test transaction and make the test exercise a schema that never exists
# after a real production migration sequence.
STEPS = []
def step(ok, name, detail=""):
    STEPS.append(bool(ok)); print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))


def run() -> int:
    dsn = dict(host=ENV["SUPABASE_DB_HOST"], port=int(ENV.get("SUPABASE_DB_PORT",5432)),
               user=ENV["SUPABASE_DB_USER"], password=ENV["SUPABASE_DB_PASSWORD"],
               dbname=ENV.get("SUPABASE_DB_NAME","postgres"), connect_timeout=30, autocommit=False)
    D="2026-06-01"
    with psycopg.connect(**dsn) as conn, conn.cursor() as cur:
        try:
            tid = cur.execute("insert into tenants (name,account_status,subscription_status,trial_started_at,trial_days) values ('dl','active','active',now(),30) returning id").fetchone()[0]
            sid = cur.execute("insert into sites (tenant_id,name,timezone) values (%s,'dl','Asia/Karachi') returning id",(tid,)).fetchone()[0]
            o = cur.execute("insert into cameras (tenant_id,site_id,channel,name,purpose) values (%s,%s,'2','Office','office') returning id",(tid,sid)).fetchone()[0]
            cur.execute("insert into site_business_context (site_id,tenant_id,open_time,close_time) values (%s,%s,'08:00','18:00')",(sid,tid))
            for i,m0 in enumerate(range(0,60,15)):
                cur.execute("""insert into events (tenant_id,site_id,camera_id,event_type,device_ts,agent_ts,received_at,dedupe_key)
                               values (%s,%s,%s,'person',%s::timestamptz,%s::timestamptz,now(),%s)""",(tid,sid,o,f"{D} 09:{m0:02d}:00+05",f"{D} 09:{m0:02d}:00+05",f"dl-{i}"))
            # The delivery runner is a server-side governed path. In production it
            # runs with service-role authority, so the disposable CI fixture must
            # supply the same auth context before calling report RPCs.
            cur.execute("select set_config('request.jwt.claim.role', 'service_role', true)")
            cur.execute("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)")

            d1="923001112222"
            cur.execute("insert into report_recipients (tenant_id,site_id,channel,destination,whatsapp_destination) values (%s,%s,'whatsapp',%s,%s)",(tid,sid,d1,d1))

            # enqueue: frozen snapshot + PDF saved + outbox row
            enq = deliv.enqueue_site_day(cur, sid, tid, D)
            step(enq["enqueued"]==1 and enq["pdf_saved"] is True, "enqueue: snapshot generated, PDF saved, recipient enqueued")
            snap = cur.execute("select wl_get_report_snapshot(%s)",(enq["report_id"],)).fetchone()[0]
            step(snap["pdf_sha256"] is not None and snap["pdf_bytes"]>800, "PDF artifact reference saved to the frozen snapshot")

            t = deliv.MockTransport()
            # simulate the crash edge: claim + provider-accept, but never mark (process dies)
            claimed = cur.execute("select wl_outbox_claim('whatsapp',50,300)").fetchone()[0]
            t.send(claimed[0]["destination"], "text", claimed[0]["idempotency_key"])   # provider accepted
            cur.execute("update delivery_outbox set updated_at = now() - interval '10 minutes' where status='sending'")
            drained = deliv.drain_outbox(cur, "whatsapp", t, stale_seconds=300)         # reclaim + re-send
            step(drained["sent"]==1 and len(t.sent)==1, "crash edge recovered EFFECTIVE-ONCE (provider dedup on key)", f"sends={len(t.sent)}")
            snap2 = cur.execute("select wl_get_report_snapshot(%s)",(enq["report_id"],)).fetchone()[0]
            step(snap2["delivery_status"]=="delivered", "snapshot delivery_status = delivered")

            # re-deliver: frozen snapshot, outbox already sent -> nothing re-sent
            r2 = deliv.deliver_site_day(cur, sid, tid, D, transport=deliv.MockTransport())
            step(r2["sent"]==0 and r2["attempted"]==0, "re-deliver sends nothing (frozen snapshot + sent outbox)")

            # Scope to one enabled recipient. Queue rows for another site, date and recipient
            # first to prove they are untouched even if already pending in the shared outbox.
            other_site = cur.execute(
                "insert into sites (tenant_id,name,timezone) values (%s,'other','Asia/Karachi') returning id",
                (tid,)).fetchone()[0]
            cur.execute("""
                insert into report_recipients (tenant_id,site_id,channel,destination,whatsapp_destination)
                values (%s,%s,'whatsapp','923001234567','923001234567'),
                       (%s,%s,'whatsapp','923001234568','923001234568')
                """, (tid, sid, tid, other_site))
            day = "2026-06-02"
            peer = "923001234567"
            deliv.enqueue_site_day(cur, other_site, tid, day)
            deliv.enqueue_site_day(cur, sid, tid, "2026-06-03")
            scoped = deliv.enqueue_site_day(cur, sid, tid, day, destination=peer)
            step(scoped["enqueued"] == 1, "pilot enqueue sees only the selected enabled recipient")
            cur.execute("select wl_outbox_enqueue(%s,'whatsapp',%s)", (scoped["report_id"], d1))
            transport = deliv.MockTransport()
            pilot = deliv.drain_outbox(cur, "whatsapp", transport, site_id=sid, report_date=day, destination=peer)
            step(pilot["sent"] == 1 and [sent[0] for sent in transport.sent] == [peer],
                 "pilot sends only to one destination on the selected site and date")
            waiting = cur.execute(
                "select count(*) from delivery_outbox where tenant_id=%s and status='pending'", (tid,)).fetchone()[0]
            step(waiting == 4, "other sites, dates and recipients stay pending")
            snapshot = cur.execute("select wl_get_report_snapshot(%s)", (scoped["report_id"],)).fetchone()[0]
            step(snapshot["delivery_status"] == "pending", "another pending recipient keeps the report pending")
            cur.execute("update report_recipients set enabled=false where tenant_id=%s and site_id=%s and destination=%s",
                        (tid, sid, d1))
            disabled = deliv.drain_outbox(cur, "whatsapp", transport, site_id=sid, report_date=day, destination=d1)
            step(disabled["attempted"] == 0, "pilot refuses a stale queued recipient after it is disabled")

            cur.execute("""
                insert into report_recipients (tenant_id,site_id,channel,destination,email_destination)
                values (%s,%s,'email','pilot@example.invalid','pilot@example.invalid')
                """, (tid, sid))
            with_email = deliv.enqueue_site_day(cur, sid, tid, day, channels=("email",))
            mail = deliv.MockTransport()
            delivered = deliv.drain_outbox(cur, "email", mail, site_id=sid, report_date=day)
            step(with_email["enqueued"] == 1 and delivered["sent"] == 1
                 and mail.sent[0][0] == "pilot@example.invalid" and "WatchLog" in mail.sent[0][1],
                 "email is opt-in and renders via the canonical frozen report")
            duplicate = deliv.drain_outbox(cur, "email", mail, site_id=sid, report_date=day)
            step(duplicate["attempted"] == 0, "recorded sent email is not resent")

            invalid_day = "2026-06-12"
            cur.execute("""insert into delivery_outbox (tenant_id,site_id,report_id,report_date,channel,destination,idempotency_key)
                           values (%s,%s,null,%s,'whatsapp',%s,'fixture-ad-hoc'),
                                  (%s,%s,gen_random_uuid(),%s,'whatsapp',%s,'fixture-orphan')""",
                        (tid,sid,invalid_day,peer,tid,sid,invalid_day,peer))
            invalid_new_attempt = cur.execute("select wl_outbox_begin_provider_attempt('whatsapp',%s,%s,%s)",
                                              (sid,invalid_day,peer)).fetchone()[0]
            count = cur.execute("""select count(*) from delivery_outbox where site_id=%s and report_date=%s
                                      and status='pending' and attempts=0""",(sid,invalid_day)).fetchone()[0]
            step(invalid_new_attempt is None and count == 2, "daily provider ignores ad hoc and orphan outbox rows")

            held_day = "2026-06-04"
            held_report = deliv.enqueue_site_day(cur, sid, tid, held_day, destination=peer)
            hold = cur.execute("select wl_outbox_begin_provider_attempt('whatsapp',%s,%s,%s)",
                               (sid, held_day, peer)).fetchone()[0]
            cur.execute("select wl_outbox_refresh_report_delivery(%s)", (held_report["report_id"],))
            step(hold["destination"] == peer, "real provider claims only the configured recipient")
            cur.execute("update delivery_outbox set updated_at = now() - interval '1 day' where id = %s", (hold["id"],))
            retried = cur.execute("select wl_outbox_begin_provider_attempt('whatsapp',%s,%s,%s)",
                                  (sid, held_day, peer)).fetchone()[0]
            old_claim = cur.execute("select wl_outbox_claim_scoped('whatsapp',50,300,%s,%s,%s)",
                                    (sid, held_day, peer)).fetchone()[0]
            held_status = cur.execute("select status from delivery_outbox where id=%s", (hold["id"],)).fetchone()[0]
            step(retried is None and old_claim == [] and held_status == "uncertain",
                 "unknown provider outcome cannot be retried by either worker")
            held_snapshot = cur.execute("select wl_get_report_snapshot(%s)", (held_report["report_id"],)).fetchone()[0]
            step(held_snapshot["delivery_status"] == "failed", "unknown provider outcome is visible in report status")
            cur.execute("select wl_outbox_mark(%s,true,'fixture-confirmed',null)", (hold["id"],))
            cur.execute("select wl_outbox_refresh_report_delivery(%s)", (held_report["report_id"],))
            confirmed = cur.execute("select wl_get_report_snapshot(%s)", (held_report["report_id"],)).fetchone()[0]
            step(confirmed["delivery_status"] == "delivered", "positive provider result clears the hold")

            missing_snapshot = MagicMock()
            missing_snapshot.execute.return_value.fetchone.side_effect = [
                ({"id": "fixture", "destination": peer, "report_id": "gone", "idempotency_key": "held"},),
                (None,),
            ]
            absent_transport = MagicMock()
            blocked = deliv.drain_unconfirmed_provider(missing_snapshot, "whatsapp", absent_transport, limit=1)
            step(blocked == {"attempted": 1, "sent": 0, "uncertain": 1}
                 and missing_snapshot.connection.commit.call_count == 2 and not absent_transport.send.called,
                 "missing snapshot after claim never calls provider")

            # reporting gate: since 0174 only an admin suspension stops reports (trial and
            # subscription state no longer do).
            cur.execute("update tenants set account_status='suspended' where id=%s",(tid,))
            se = cur.execute("insert into sites (tenant_id,name,timezone) values (%s,'dl2','Asia/Karachi') returning id",(tid,)).fetchone()[0]
            cur.execute("insert into report_recipients (tenant_id,site_id,channel,destination,whatsapp_destination) values (%s,%s,'whatsapp','923009998888','923009998888')",(tid,se))
            rg = deliv.deliver_site_day(cur, se, tid, D, transport=deliv.MockTransport())
            step(rg["skipped"] is True and rg["sent"]==0, "reporting disabled -> gated, nothing sent")
        finally:
            conn.rollback()
    ok=sum(1 for x in STEPS if x); print(f"\n  {ok}/{len(STEPS)} steps passed")
    return 0 if ok==len(STEPS) else 1


if __name__ == "__main__":
    sys.exit(run())
