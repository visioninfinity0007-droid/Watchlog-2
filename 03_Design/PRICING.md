# WatchLog Pricing

This file is the repository source of truth for the commercial plan structure currently published by WatchLog and enforced by the billing alignment test.

Currency: PKR. Standard billing interval: monthly, per site. Standard plans are month-to-month with no long-term commitment. A 14-day free trial is available without a payment card.

## Current plans

| | Starter | Growth | Enterprise |
|---|---:|---:|---:|
| Price | PKR 6,000 / site / month | PKR 12,000 / site / month | Talk to us |
| Cameras per site | Up to 8 | Up to 24 | Unlimited, commercially agreed |
| Daily WatchLog report | Included | Included | Included |
| Incident still retention | 7 days | 30 days | 90 days |
| Site health | Included | Included | Included |
| Analytics Studio | Included | Included | Included |
| Team members | Unlimited | Unlimited | Unlimited |
| Multi-site operation | Available | Available | Available |
| Standard agreement | Month-to-month | Month-to-month | Order-specific |

## System enforcement

Pricing values are mirrored into `billing_plans` through the billing migrations and are validated against the WordPress pricing page by `prototype/tests/test_pricing_alignment.py`.

Snapshot retention is enforced by `wl_prune_snapshots_by_plan()`:

- Starter: 7 days
- Growth: 30 days
- Enterprise: 90 days
- Trial or unrecognised plan: 14 days

The retention job deletes snapshot bytes only. Incident/event history and generated daily report documents are not deleted by that policy.

## Billing and documents

A successful payment creates an authoritative payment transaction and subscription state. The SaaS operations layer then creates an invoice record and the document materializer produces a branded PDF in the tenant document library.

The customer portal keeps three permanent document categories:

- Daily reports
- Invoices
- Service agreements / order forms

Standard plan acceptance records the customer legal name, selected plan, Terms version and acceptance timestamp. Enterprise orders may use a separate negotiated agreement.

## External provider boundaries

The billing model and sandbox path are product-owned and testable without a live merchant account. The production Switch adapter requires the provider API contract and credentials before a real charge can be accepted.

WhatsApp and email are delivery channels for the already-generated daily report. Their provider credentials do not affect report calculation, report PDF generation, report archiving, invoice generation or contract generation.
