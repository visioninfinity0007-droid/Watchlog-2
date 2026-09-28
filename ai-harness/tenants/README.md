# Tenant context structure

Every implemented tenant/site uses a folder under `ai-harness/tenants/<tenant-site-slug>/`.

Required contents:
- `context.yaml` — stable tenant/site semantic overlay; no live IDs, secrets or transient evidence.
- `analysis/image-analysis-playbook.md` — how an AI must inspect raw visual evidence for this tenant.
- `reporting/README.md` — tenant reporting semantics.
- `reporting/daily-reports/` — the evidence-grounded daily report artifacts.

Use `_template/` for new tenants and `../skills/tenant-context-setup/SKILL.md` to perform setup.

Daily reports always contain a management summary and an auditable detailed report. "Yesterday" is resolved from the tenant's configured business/service calendar, not blindly from calendar date subtraction.
