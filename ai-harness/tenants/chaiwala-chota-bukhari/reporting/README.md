# Chai Wala reporting

This tenant uses the reusable tenant reporting contract plus restaurant-specific service-day semantics.

Daily report date = the configured restaurant service-day date (4 PM opening date), not midnight-to-midnight.

Required daily files:
- `daily-reports/YYYY-MM-DD-summary.md`
- `daily-reports/YYYY-MM-DD-detailed.md`

The detailed report must follow `../analysis/image-analysis-playbook.md`. Recommendations about camera placement, lighting, table calibration, staffing or service flow must be tied to repeated visible evidence and coverage quality.
