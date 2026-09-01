#!/usr/bin/env python3
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "prototype" / "reporter"))

from documents import daily_report_pdf, daily_report_html, invoice_pdf, invoice_html, contract_pdf, contract_html  # noqa: E402


def check(name, cond):
    if not cond:
        raise AssertionError(name)
    print(f"PASS {name}")


def main():
    report = {
        "site": "Warehouse A", "date": "2026-09-01", "timezone": "Asia/Karachi",
        "total_events": 27, "after_hours_events": 8,
        "by_camera": [{"camera": "Gate 1", "count": 11}, {"camera": "Loading Bay", "count": 7}],
        "by_type": {"person": 14, "vehicle": 9, "motorcycle": 4},
        "faults": {"offline": 1},
        "analytics": {"measurements": 40, "visitor_in": 428, "visitor_out": 401,
                      "vehicles_in": 36, "vehicles_out": 31, "checkout_peak": 6,
                      "zone_entries": 18, "after_hours": 3},
    }
    profile = {"legal_name": "Demo Trading Pvt Ltd", "billing_email": "billing@example.com",
               "billing_address": "Karachi, Pakistan", "tax_id": "NTN-DEMO"}
    invoice = {"invoice_number": "WL-2026-000001", "status": "paid", "issue_date": "2026-09-01",
               "due_date": "2026-09-01", "paid_at": "2026-09-01T10:00:00+05:00", "currency": "PKR",
               "subtotal_minor": 600000, "tax_minor": 0, "total_minor": 600000, "plan": "starter",
               "line_items": [{"description": "WatchLog Starter subscription", "quantity": 1,
                               "amount_minor": 600000}], "notes": "Automated test invoice"}
    contract = {"contract_number": "WL-SA-2026-000001", "terms_version": "2026-09-01",
                "plan": "starter", "status": "accepted", "effective_date": "2026-09-01",
                "accepted_at": "2026-09-01T10:00:00+05:00", "legal_name_snapshot": profile["legal_name"]}

    for name, pdf in (("daily report pdf", daily_report_pdf(report)),
                      ("invoice pdf", invoice_pdf(invoice, profile, profile["legal_name"])),
                      ("contract pdf", contract_pdf(contract, profile, profile["legal_name"]))):
        check(name + " header", pdf.startswith(b"%PDF"))
        check(name + " nontrivial size", len(pdf) > 1500)
        check(name + " under DB ceiling", len(pdf) < 5 * 1024 * 1024)

    for name, html in (("daily report html", daily_report_html(report)),
                       ("invoice html", invoice_html(invoice, profile, profile["legal_name"])),
                       ("contract html", contract_html(contract, profile, profile["legal_name"]))):
        check(name + " branded", "WatchLog" in html)
        check(name + " complete html", html.startswith("<!doctype html>") and html.endswith("</html>"))

    migration = (ROOT / "prototype" / "supabase" / "migrations" / "0031_saas_documents_commercial.sql").read_text()
    for token in ["create table if not exists public.tenant_documents",
                  "create table if not exists public.daily_reports",
                  "create table if not exists public.invoices",
                  "create table if not exists public.contracts",
                  "wl_document_content", "wl_accept_service_agreement",
                  "wl_platform_issue_invoice", "wl_prune_snapshots_by_plan"]:
        check("schema contains " + token.split()[-1], token in migration)

    customer_page = (ROOT / "portal" / "app" / "documents" / "page.js").read_text()
    admin_page = (ROOT / "portal" / "app" / "admin" / "documents" / "page.js").read_text()
    check("customer document download is authenticated RPC", "wl_document_content" in customer_page)
    check("customer agreement acceptance present", "wl_accept_service_agreement" in customer_page)
    check("platform document download is role-gated RPC", "wl_platform_document_content" in admin_page)
    check("platform manual invoice action present", "wl_platform_issue_invoice" in admin_page)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
