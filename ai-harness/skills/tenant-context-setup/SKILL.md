---
name: watchlog-tenant-context-setup
description: >
  Set up or refresh a WatchLog tenant's governed AI context, site-type policy,
  reporting structure, image-analysis method and runtime context from live evidence.
trigger: "Setup WatchLog tenant context for <tenant/site>"
---

# WatchLog tenant context setup

Use this skill when onboarding a tenant, repairing an incomplete tenant context, or converting a generic site into a site-type-aware WatchLog deployment.

## Inputs

Required:
- tenant/site name or site ID;
- canonical repository: `Alkalid-security/Watchlog`;
- access to the live WatchLog database.

Optional:
- customer description of the business;
- known business hours;
- known camera roles;
- owner reporting priorities.

Treat customer-supplied context as a hypothesis until it is reconciled with the database and, where relevant, visual evidence.

## Procedure

1. **Resolve live identity.** Find tenant, site, timezone, active agents, recorder/vendor/model/driver, configured working hours/days, cameras and capabilities.
2. **Use canonical physical cameras only.** Hidden transport profiles, duplicate ONVIF profiles and historical aliases are not separate physical cameras.
3. **Choose/inherit a site type.** Prefer an implemented policy under `ai-harness/site-types/`. Create a reusable site-type policy only when no existing category fits.
4. **Audit physical camera meaning.** Use actual snapshots to understand each view. Never bind a business role to a camera just because a legacy name says so when the view is contradictory.
5. **Establish truth boundaries.** Explicitly define what is observed, estimated, unsupported and forbidden. Record mapping uncertainty rather than guessing.
6. **Create the tenant folder.** Use `ai-harness/tenants/<tenant-slug>/context.yaml`, `analysis/`, and `reporting/daily-reports/`.
7. **Create the image-analysis playbook.** Adapt the generic evidence workflow to the tenant's site type, cameras, business day and business questions.
8. **Define reporting windows.** Today, Yesterday, Last 7 days and Last 30 days must follow the tenant's business/service calendar. Yesterday is the last completed configured working/service day.
9. **Define the report profile.** Specify headline questions, sections, allowed metrics, quality checks and recommendation topics.
10. **Project stable semantics into runtime context.** Update `site_business_context.reporting_prefs` only with stable semantic/reporting policy. Keep changing facts/evidence in database tables, not harness YAML.
11. **Align customer AI and portal.** The customer AI must consume the same context and should speak in natural management language, not internal pipeline vocabulary. Recommendations must surface in Reports, not only chat.
12. **Validate.** Smoke-test tenant auth, report window/date resolution, camera coverage, context schema, portal profile and AI response. Run security advisors after database function changes.
13. **Reconcile Git.** Commit the tenant/site-type/reporting changes to canonical `Alkalid-security/Watchlog`. Do not treat mirror branches as production truth.

## Output contract

A complete setup contains:
- reusable site-type policy;
- tenant `context.yaml`;
- tenant image-analysis playbook;
- reporting README + daily report folder;
- runtime reporting profile/context;
- portal/report behavior appropriate to the site type;
- validation notes and unresolved limitations.

## Prompt template

Use:

`Setup WatchLog tenant context for <tenant/site>. Business context: <customer context>. First inspect canonical Git and live database/agents/cameras. Visually verify camera roles where snapshots exist. Then create/update the site-type policy, tenant context folder, image-analysis playbook, reporting structure, runtime context and report profile. Do not guess camera mappings or unsupported metrics. Validate end-to-end before merging.`
