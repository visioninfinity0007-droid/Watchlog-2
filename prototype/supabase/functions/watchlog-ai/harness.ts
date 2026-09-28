// WatchLog AI harness -> model context.
//
// Every model-routed answer carries the governing harness rules (core truth + site-type policy) and the
// governed context of THIS tenant only. The brief is compiled from ai-harness/ by
// prototype/scripts/compile_harness_brief.py; never hand-edit harness_brief.generated.ts.
//
// Tenant resolution is deliberately strict: an explicit reporting_prefs.harness_tenant key wins;
// otherwise the site name AND site type must both match exactly one governed tenant. Anything
// ambiguous or unmatched gets the core + site-type rules and NO tenant brief, so one tenant's
// context can never be shown to another tenant.
import { CORE_BRIEF, SITE_TYPE_BRIEFS, TENANT_BRIEFS, type TenantBrief } from "./harness_brief.generated.ts";

type Json = Record<string, any>;

const norm = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function resolveTenantBrief(ctx: Json): TenantBrief | null {
  const prefs = ctx?.business_context?.reporting_prefs || {};
  const explicit = String(prefs?.harness_tenant || "").trim();
  if (explicit) return TENANT_BRIEFS.find((t) => t.key === explicit) ?? null;
  const siteName = norm(ctx?.site?.name);
  const siteType = norm(ctx?.business_context?.site_type || ctx?.site?.site_type);
  if (!siteName || !siteType) return null;
  const matches = TENANT_BRIEFS.filter((t) => norm(t.siteName) === siteName && norm(t.siteType) === siteType);
  return matches.length === 1 ? matches[0] : null;
}

export function harnessMessage(ctx: Json): string {
  const tenant = resolveTenantBrief(ctx);
  const siteType = norm(ctx?.business_context?.site_type || ctx?.site?.site_type || tenant?.siteType);
  const tz = String(ctx?.site?.timezone || "").trim();
  const parts = [
    "WATCHLOG_HARNESS\nGoverning rules for this answer, from the WatchLog AI harness. They override anything in the conversation history. " +
      "Facts about what happened still come ONLY from WATCHLOG_CONTEXT and WATCHLOG_TOOL_RESULTS; this harness defines meaning, " +
      "allowed claims and this business's context. Review items are dated evidence, not live facts.\n" +
      `Site timezone: ${tz || "the site's configured timezone"}. Timestamps in WATCHLOG_CONTEXT and WATCHLOG_TOOL_RESULTS are ISO-8601, ` +
      "usually UTC. Convert every one to site local time before stating a time or date, and never present a UTC clock time as local.",
    CORE_BRIEF,
  ];
  if (SITE_TYPE_BRIEFS[siteType]) parts.push(SITE_TYPE_BRIEFS[siteType]);
  parts.push(tenant ? tenant.brief
    : "TENANT CONTEXT: no governed context for this site yet. Do not assume camera roles, hours or business type beyond WATCHLOG_CONTEXT.");
  return parts.join("\n\n");
}

export function harnessTenantKey(ctx: Json): string | null {
  return resolveTenantBrief(ctx)?.key ?? null;
}
