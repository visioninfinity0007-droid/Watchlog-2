#!/usr/bin/env python3
"""Static contract for the WatchLog owner-first portal design system."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "portal" / "app"

shell = (APP / "shell.js").read_text(encoding="utf-8")
nav = (APP / "nav-config.js").read_text(encoding="utf-8")
entry = (APP / "page.js").read_text(encoding="utf-8")
layout = (APP / "layout.js").read_text(encoding="utf-8")
icons = (APP / "icons.js").read_text(encoding="utf-8")
system_css = (APP / "portal-system.css").read_text(encoding="utf-8")
# Phase 27: the owner surfaces render inside the Signal Ledger system (owner/owner.css + owner/ui.js).
owner_css = (APP / "owner" / "owner.css").read_text(encoding="utf-8")
owner_ui = (APP / "owner" / "ui.js").read_text(encoding="utf-8")
ai_css = (APP / "ai" / "customer.module.css").read_text(encoding="utf-8")
analytics = (APP / "analytics" / "page.js").read_text(encoding="utf-8")
ai_workspace = (APP / "ai" / "customer-workspace.js").read_text(encoding="utf-8")
evidence = (APP / "incidents" / "legacy.js").read_text(encoding="utf-8")
health = (APP / "site-health" / "health-workspace.js").read_text(encoding="utf-8")
home = (APP / "home" / "customer-workspace.js").read_text(encoding="utf-8")
attention = (APP / "notifications" / "customer-workspace.js").read_text(encoding="utf-8")
settings_hook = (APP / "settings" / "use-customer-settings.js").read_text(encoding="utf-8")
settings_sites = (APP / "settings" / "site-list.js").read_text(encoding="utf-8")
activity_studio = (APP / "analytics" / "studio" / "page.js").read_text(encoding="utf-8")
control_legacy = (APP / "control-room" / "legacy.js").read_text(encoding="utf-8")
camera_view = (APP / "control-room" / "customer-workspace.js").read_text(encoding="utf-8")
setup_details = (APP / "setup" / "site-details.js").read_text(encoding="utf-8")
setup_cameras = (APP / "setup" / "camera-setup.js").read_text(encoding="utf-8")
setup_review = (APP / "setup" / "review-setup.js").read_text(encoding="utf-8")
setup_connect = (APP / "setup" / "connect-site.js").read_text(encoding="utf-8")
setup_base = (APP / "setup" / "use-setup-base.js").read_text(encoding="utf-8")
setup_css = (APP / "setup" / "customer.module.css").read_text(encoding="utf-8")
reports = (APP / "reports" / "customer-workspace.js").read_text(encoding="utf-8")
unified_report = (APP / "reports" / "unified-restaurant-report.js").read_text(encoding="utf-8")
incidents = (APP / "incidents" / "customer-workspace.js").read_text(encoding="utf-8")
archive_history = (APP / "archive" / "saved-video-history.js").read_text(encoding="utf-8")
archive_detail = (APP / "archive" / "saved-video-detail.js").read_text(encoding="utf-8")
archive_hook = (APP / "archive" / "use-saved-video.js").read_text(encoding="utf-8")
archive_form = (APP / "archive" / "saved-video-form.js").read_text(encoding="utf-8")
archive_history = (APP / "archive" / "saved-video-history.js").read_text(encoding="utf-8")
error_helper = (ROOT / "portal" / "lib" / "supabase.js").read_text(encoding="utf-8")

problems = []

for token in (
    '["Home","/home/","Home"]',
    '["Attention","/notifications/","Notifications"]',
    '["Insights","/analytics/","Analytics"]',
    '["Reports","/reports/?view=yesterday","Reports"]',
    '["Ask WatchLog","/ai/","WatchLog AI"]',
):
    if token.replace(" ", "") not in nav.replace(" ", "").replace("\n", ""):
        problems.append(f"owner primary navigation missing: {token}")

if 'location.replace(tenant ? "/home/" : "/onboarding/")' not in entry:
    problems.append("signed-in customer entry must resolve to /home/")

if "PortalIcon" not in shell or 'from "./icons"' not in shell:
    problems.append("portal navigation must use the canonical PortalIcon component")

for name in (
    "home","attention","insights","reports","ask","cameras & evidence",
    "system health","camera settings","saved video","team","setup & support","more"
):
    if f'key==="{name}"' not in icons:
        problems.append(f"canonical icon missing: {name}")

if "ow-bottom" not in shell or ".ow-bottom{" not in owner_css:
    problems.append("mobile owner navigation missing")
if "MobileLauncher" in shell or "☰" in shell:
    problems.append("duplicate mobile hamburger must not return; bottom More is the secondary navigation entry")
if 'onClick={()=>setMobileOpen(true)}' not in shell:
    problems.append("mobile More must open the secondary navigation drawer")

for stylesheet in ('import "./portal-system.css";', 'import "./auth-system.css";', 'import "./owner/owner.css";'):
    if stylesheet not in layout:
        problems.append(f"root layout missing design layer: {stylesheet}")

for token in ("--ow-violet:", "--ow-paper:", "--ow-nav:", "--ow-verified:", "--ow-unknown:", ".ow-rail{", ".ow-summary", ".ow-ledger-strip", ".ow-bottom{"):
    if token not in owner_css:
        problems.append(f"owner portal design-system token/rule missing: {token}")
for component in ("export function OwnerPage", "export function Ledger", "export function Lead", "export function Summary", "<Nav active={active}"):
    if component not in owner_ui:
        problems.append(f"owner portal shared component missing: {component}")
# The coverage ledger shows a verified PROPORTION; it must not pretend to know when coverage was missing.
if "never a time axis" not in owner_ui:
    problems.append("coverage ledger must stay a proportion, not an implied timeline")
# Unknown stays Unknown: no coverage figure renders as a hatched "Not verified yet" strip, and partial
# coverage is worded "could not be verified" (Signal Ledger coverage component), never as zero or green.
for token in ('ow-ledger-strip none', "Not verified yet", "could not be verified"):
    if token not in owner_ui:
        problems.append(f"coverage ledger truth wording missing: {token}")
# Category/period tabs never clip on a phone: the shared tab strip scrolls rather than hiding tabs,
# and Attention keeps real tab semantics (was: a 2x2 grid pinned in notifications.module.css).
if ".ow-tabs{display:flex;" not in owner_css or "overflow-x:auto" not in owner_css.split(".ow-tabs{",1)[1].split("}",1)[0]:
    problems.append("owner tab strip must scroll horizontally instead of clipping tabs on mobile")
for token in ('role="tablist" aria-label="Attention categories"', 'role="tab" aria-selected={filter===key}'):
    if token not in attention:
        problems.append(f"Attention category tab semantics missing: {token}")

for surface_name, source, token in (
    ("Owner controls", owner_css, ".ow-btn,.ow .ow-btn,.ow select,.ow input{min-height:44px}"),
    ("Owner tabs", owner_css, ".ow-tab,.ow .ow-tab{min-height:44px}"),
    ("Owner row actions", owner_css, ".ow-row-act a,.ow-row-act button{min-height:44px;display:inline-flex;align-items:center}"),
    ("Owner bottom navigation", owner_css, "justify-content:center;gap:3px;min-height:56px"),
    ("Ask WatchLog", ai_css, ".suggestionRow a{min-height:44px;display:inline-flex;align-items:center}"),
    ("Ask WatchLog composer", ai_css, ".composer button{width:44px!important;height:44px!important;min-width:44px!important}"),
    ("Ask WatchLog nav clearance", ai_css, ".composerWrap{bottom:calc(64px + env(safe-area-inset-bottom));padding:10px 12px 13px}"),
):
    if token not in source:
        problems.append(f"{surface_name} mobile touch-target contract missing: {token}")

for phrase in ("Activity insights are not configured yet", "missing measurements into zero activity", 'aria-label="Choose insight period"', "7-day pattern", "Reliable comparison not ready yet", "Previous period:"):
    if phrase not in analytics:
        problems.append(f"Insights truth/interaction contract missing: {phrase}")
for token in ("structured_restaurant_metrics", "observed_service_days", "estimated_covers_pct", "median_time_to_food_delta_minutes", "coverage_delta_points"):
    if token not in analytics:
        problems.append(f"restaurant Insights must use governed rolling-period data: {token}")
if "Chai Wala" in analytics:
    problems.append("Insights must not hard-code one tenant/site name into the reusable restaurant surface")
if 'Intl.DateTimeFormat("en-PK"' not in analytics or 'timeZone:"UTC"' not in analytics:
    problems.append("Insights completed service dates must use deterministic Pakistan-English date formatting")
for phrase in ('role="log"', 'role="alert"', 'aria-controls="watchlog-context-rail"', 'aria-expanded={!railCollapsed}'):
    if phrase not in ai_workspace:
        problems.append(f"Ask WatchLog interaction semantics missing: {phrase}")

for phrase in ('Intl.DateTimeFormat("en-PK"', 'site?.timezone', "· site time"):
    if phrase not in activity_studio:
        problems.append(f"Activity Rules site-time contract missing: {phrase}")
if "snapshotCapturedAt).toLocaleString(" in activity_studio:
    problems.append("Activity Rules must not render camera-image timestamps in browser-local time")
if 'setStamp(new Date().toISOString())' not in control_legacy or 'updated ${ago(stamp)}' not in control_legacy:
    problems.append("multi-site advanced control refresh indicator must use timezone-neutral relative time")
if "toLocaleTimeString(" in control_legacy:
    problems.append("multi-site advanced control must not imply one browser-local clock across sites")
if 'c.purpose || "general"' in camera_view:
    problems.append("Cameras & Evidence must not display an unknown camera purpose as General")
for token in ('"Purpose not set"', 'type="button"', 'aria-busy={busy === c.id}'):
    if token not in camera_view:
        problems.append(f"Cameras & Evidence interaction/truth contract missing: {token}")

for forbidden in ('useState("08:00")','useState("19:00")','p_overnight:false'):
    if forbidden in setup_details:
        problems.append(f"Guided Setup must not invent customer business hours: {forbidden}")
for token in ('const overnight=close<open', 'p_overnight:overnight', 'WatchLog will not assume them.', 'aria-pressed={siteType===v}', 'aria-pressed={days.includes(n)}'):
    if token not in setup_details:
        problems.append(f"Guided Setup business-hours truth contract missing: {token}")
for forbidden in ('p_purpose:c.purpose||"general"', 'value={c.purpose||"general"}'):
    if forbidden in setup_cameras:
        problems.append(f"Guided Setup must not invent a camera purpose: {forbidden}")
if 'purpose:c.purpose||"general"' in setup_base:
    problems.append("Guided Setup base state must not rewrite an unknown camera purpose to General")
if 'purpose:c.purpose||""' not in setup_base:
    problems.append("Guided Setup base state must preserve an unknown camera purpose as unset")
for token in ('<option value="">Choose area</option>', 'Choose an area for every monitored camera before saving.', 'p_purpose:c.purpose||null'):
    if token not in setup_cameras:
        problems.append(f"Guided Setup camera-purpose truth contract missing: {token}")
for source_name, source in (("Camera setup", setup_cameras), ("Review setup", setup_review), ("Connect site", setup_connect)):
    if "<button onClick=" in source:
        problems.append(f"{source_name} action buttons must use explicit button types")
if 'className="ow-tab"' not in reports:
    problems.append("Reports period selector must use the shared owner tabs (44px mobile targets)")
for token in ('.card>button:disabled,.actions>button:disabled', 'cursor:not-allowed!important', 'opacity:1!important'):
    if token not in setup_css:
        problems.append(f"Guided Setup disabled-action visual contract missing: {token}")

for phrase in ("wl_ai_site_egress","wl_ai_set_site_text_egress","wl_ai_set_site_egress"):
    if phrase not in settings_hook:
        problems.append(f"owner privacy control missing governed backend contract: {phrase}")
for phrase in ("Ask WatchLog privacy","Written site information","Camera evidence"):
    if phrase not in settings_sites:
        problems.append(f"owner privacy control missing: {phrase}")
if 'kind==="text"&&privacy.evidence&&!allowed' not in settings_hook:
    problems.append("text-only consent must not appear independently disabled while broader evidence consent remains enabled")

for source_name, source in (("Reports", reports), ("Unified restaurant report", unified_report)):
    if "Chai Wala" in source:
        problems.append(f"{source_name} must remain tenant-neutral")
    if 'Intl.DateTimeFormat("en-PK"' not in source or 'timeZone:"UTC"' not in source:
        problems.append(f"{source_name} must use deterministic Pakistan-English service-date formatting")
if "4 PM–4 AM" in reports or "4 PM-4 AM" in reports:
    problems.append("reusable Reports must not hard-code one restaurant service window")
for source_name, source in (("Incident review", incidents), ("Saved Video", archive_history), ("Settings sites", settings_sites)):
    if 'Intl.DateTimeFormat("en-PK"' not in source or "· site time" not in source:
        problems.append(f"{source_name} must render customer timestamps in site-local time")

if '["Incidents","/incidents/","Incidents"]' in nav:
    problems.append("Incidents must not compete as a primary/More destination; use Attention then drill down")

for phrase in ("Camera evidence", "Camera event history", "Available for review"):
    if phrase not in evidence:
        problems.append(f"camera evidence semantic copy missing: {phrase}")
for source_name, source in (("Camera evidence", evidence), ("Saved Video detail", archive_detail)):
    if 'Intl.DateTimeFormat("en-PK"' not in source or "· site time" not in source:
        problems.append(f"{source_name} must render event/evidence timestamps in site-local time")
if "zoneFor(row)" not in evidence:
    problems.append("multi-site camera evidence must resolve timezone per event/site")
for token in ("inputInZone", "zonedDate", 'timezone||"Asia/Karachi"'):
    if token not in archive_hook:
        problems.append(f"Saved Video request-window timezone conversion missing: {token}")
if "new Date(form.from)" in archive_hook or "new Date(form.to)" in archive_hook:
    problems.append("Saved Video must not interpret datetime-local inputs in the viewer browser timezone")
if "Times are interpreted in this site’s local time" not in archive_form:
    problems.append("Saved Video must explain that request windows use site-local time")
for token in ('role="button" tabIndex={0} aria-pressed={s.id===settings.siteId}', 'onKeyDown={e=>{if(e.key==="Enter"||e.key===" ")'):
    if token not in settings_sites:
        problems.append(f"Settings site selector keyboard contract missing: {token}")
for token in ('role="tablist" aria-label="Reporting period"', 'role="tab" aria-selected={r.view===k}', 'aria-pressed={choice===code}'):
    if token not in reports:
        problems.append(f"Reports selection semantics missing: {token}")
if '<button type="button" className="ghost small"' not in archive_history:
    problems.append("Saved Video history action must use an explicit button type")
if 'type="button" className={styles.searchButton}' not in archive_form or 'aria-busy={v.busy}' not in archive_form:
    problems.append("Saved Video search action must expose explicit button/busy semantics")
for phrase in ("<strong>{rows.length}</strong>incident", "<small>Detection source</small>", "<small>Review state</small>"):
    if phrase in evidence:
        problems.append(f"camera event surface collapses semantic layers: {phrase}")

for phrase in ("Monitoring is not fully verified", "recording states are still unverified", "Unknown states are not treated as healthy"):
    if phrase not in health:
        problems.append(f"system-health truth language missing: {phrase}")
# One governed coverage truth per page: the rail, summary and "What could not be verified today" all read
# coverageTruth(ctx.coverage). "No unverified period today" may render ONLY when that truth is fully
# verified; partial coverage without exact windows says how much could not be verified, never when.
if "export function coverageTruth" not in owner_ui:
    problems.append("shared coverageTruth model missing from owner/ui.js")
if "coverageTruth(coverage)" not in health:
    problems.append("System Health must derive every coverage statement from coverageTruth")
if "coverage?.unverified_seconds" in health or "ratioPct(coverage" in health:
    problems.append("System Health must not read coverage fields outside the shared coverage truth")
if "No unverified period today" in health:
    guard = health[:health.index("No unverified period today")][-160:]
    if "truth.fullyVerified?" not in guard:
        problems.append("'No unverified period today' must be guarded by truth.fullyVerified")
if "could not be verified today" not in health or "Exact times are not available" not in health:
    problems.append("partial coverage without gap windows must state the unverified amount without inventing times")

for phrase in ('rpc("wl_my_saved_report_period"', 'rpc("wl_my_report_snapshot"', "What changed", "Change versus the preceding operating day is not verified.", "Missing periods are not treated as zero activity"):
    if phrase not in home:
        problems.append(f"owner Home governed-comparison contract missing: {phrase}")
brief = (APP / "home" / "saved-home-brief.mjs").read_text(encoding="utf-8")
for phrase in ("frozenBusinessMeasurements(snapshot,site)", "validSavedPeriod(period,site,7)", "current.revision!==snapshot.revision", 'current.status!=="reviewed"', 'previous?.status!=="reviewed"', "a.denominator===b.denominator", "a.denominator_unit===b.denominator_unit", "No verified saved business measurements are available."):
    if phrase not in brief:
        problems.append(f"owner Home saved-report comparison guard missing: {phrase}")
# 2026-11-11: Attention formats through the shared site-time helper (portal/app/time.js), which defaults
# to the site zone (Asia/Karachi); Home keeps its own formatter. Both must say "· site time".
time_helper = (APP / "time.js").read_text(encoding="utf-8")
for phrase in ('timeZone: tz || DEFAULT_TZ', 'DEFAULT_TZ = "Asia/Karachi"'):
    if phrase not in time_helper:
        problems.append(f"shared site-time helper missing: {phrase}")
for surface_name, source, phrases in (
    ("Home", home, ('Intl.DateTimeFormat("en-PK"', 'timeZone:timeZone||"Asia/Karachi"', "· site time")),
    ("Attention", attention, ('from "../time"', "siteDateTime(ts,timeZone", "· site time")),
):
    for phrase in phrases:
        if phrase not in source:
            problems.append(f"{surface_name} site-local timestamp contract missing: {phrase}")
if 'estimated_covers_pct' not in home or 'median_time_to_food_delta_minutes' not in home:
    problems.append("owner Home comparison must use governed period deltas, not raw detector counts")

for phrase in ("statement timeout", "schema cache", "WatchLog could not complete that request. Try again."):
    if phrase not in error_helper:
        problems.append(f"customer-safe error mapping missing: {phrase}")
if "return m" in error_helper:
    problems.append("shared customer error helper must not fall through to raw backend messages")

if problems:
    raise SystemExit("Portal design-system contract failed:\n- " + "\n- ".join(problems))
print("portal design-system contract: PASS")
