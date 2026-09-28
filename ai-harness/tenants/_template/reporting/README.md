# Tenant reporting contract

Every WatchLog tenant context owns its reporting artifacts under this folder.

## Required structure

`daily-reports/YYYY-MM-DD-summary.md` is the short customer/management brief.
`daily-reports/YYYY-MM-DD-detailed.md` is the evidence-grounded detailed report.

The filename date is the **business reporting date**, not necessarily the generation date:
- restaurant overnight sites use the configured service-day date;
- offices use the relevant configured working-day date;
- "Yesterday" means the most recent completed working/service day, not blindly midnight-to-midnight.

Reports must be generated only after the evidence pass is complete. Recommendations belong in both the detailed report and, when material, the summary.

Do not store secrets, passwords, access tokens, raw face identity data or credentials in report files.
