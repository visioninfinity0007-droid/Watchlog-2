#!/usr/bin/env python3
"""Static contract for portal, reporting and Windows-installer alignment.

Customer wording has its own contract. This test therefore protects behavior,
authorization, structure and release integration without pinning old engineering
phrases into customer-facing pages.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

def _surface(rel_dir):
    # AI-first: a route's page.js is a thin re-export of its *-workspace.js and helpers (delivery/,
    # detail, etc.). This contract protects behavior/authz/structure of the SURFACE, so read the active
    # implementation files of the route (excluding the retired legacy.js) rather than the stub page.js.
    parts = []
    for p in sorted((ROOT / "portal/app" / rel_dir).rglob("*.js")):
        if p.name == "legacy.js":
            continue
        parts.append(p.read_text(encoding="utf-8"))
    return "\n".join(parts)

REPORTS=_surface("reports")
# AI-first Settings split: /settings/ (settings/customer-v2.js) is the lean account+sites view; the
# full account/billing/plan/role-management surface — every viewer/role/billing control — moved to
# /settings/account/ (settings/legacy.js) and stays reachable via the "Billing & agreements" link. This
# contract reads the account surface where those SECURITY controls are actually enforced.
SETTINGS=(ROOT/"portal/app/settings/legacy.js").read_text()
SETTINGS_LEAN=_surface("settings")
NAV=(ROOT/"portal/app/nav-config.js").read_text()
# Owner-first portal: /dashboard/ is a compatibility redirect to Home.
HOME=_surface("home")
ATTENTION=_surface("notifications")
AI_HOME=_surface("ai")
TEAM=(ROOT/"portal/app/team/page.js").read_text()
ONBOARD=(ROOT/"portal/app/onboarding/page.js").read_text()
DASH=(ROOT/"portal/app/dashboard/page.js").read_text()
INCIDENTS=_surface("incidents")
SITE_HEALTH=_surface("site-health")
LAYOUT=(ROOT/"portal/app/layout.js").read_text()
PORTAL_SYSTEM=(ROOT/"portal/app/portal-system.css").read_text()
OWNER_CSS=(ROOT/"portal/app/owner/owner.css").read_text(encoding="utf-8")
ICONS=(ROOT/"portal/app/icons.js").read_text()
DOCKERFILE=(ROOT/"portal/Dockerfile").read_text()
RECIP=(ROOT/"prototype/supabase/migrations/0031_report_recipient_destinations.sql").read_text()
AUTHZ=(ROOT/"prototype/supabase/migrations/0032_portal_operational_authz.sql").read_text()
HEALTH=(ROOT/"prototype/supabase/migrations/0033_site_health_details.sql").read_text()
ENROLL=(ROOT/"prototype/supabase/migrations/0034_enrollment_code_read_authz.sql").read_text()
BILLING_AUTH=(ROOT/"prototype/supabase/migrations/0035_billing_read_authz.sql").read_text()
BILLING_POLICY_FIX=(ROOT/"prototype/supabase/migrations/0036_billing_owner_policy_execution.sql").read_text()
NSIS=(ROOT/"prototype/installer/nsis/watchlog.nsi").read_text()
REGISTER=(ROOT/"prototype/installer/register-service.ps1").read_text()
BUILD=(ROOT/"tools/build_windows_release.ps1").read_text()
AGENT_BUILD=(ROOT/"prototype/agent/build_exe.ps1").read_text()
RELEASE_ENTRY=(ROOT/"prototype/agent/release_agent.py").read_text()
WRAPPER=(ROOT/"tools/make_installer.ps1").read_text()
SETUP=(ROOT/"prototype/agent/setup_wizard.py").read_text()
AN_SETUP=(ROOT/"prototype/agent/analytics_setup.py").read_text()
DAILY_REPORT=(ROOT/"prototype/reporter/daily_report.py").read_text()
REPORT_SERVICE=(ROOT/"prototype/reporter/serve.py").read_text()
SEED=(ROOT/"tools/seed_demo.py").read_text()


def check():
    # WhatsApp+Email remains one UX choice backed by two provider-specific rows.
    assert "wl_add_recipient_v2" in RECIP
    assert "p_channel in ('whatsapp','both')" in RECIP
    assert "p_channel in ('email','both')" in RECIP
    assert "'whatsapp',v_wa" in RECIP and "'email',v_email" in RECIP
    assert "requires separate destinations" in RECIP
    assert 'rpc("wl_add_recipient_v2"' in REPORTS
    assert "p_whatsapp:" in REPORTS and "p_email:" in REPORTS
    # WhatsApp/Email/both channels remain offered (the picker is now select options, not a literal array).
    assert '"whatsapp"' in REPORTS and '"email"' in REPORTS and '"both"' in REPORTS
    assert "recipient" in REPORTS   # recipients/delivery management present (wording: "recipients" / "Delivery")
    # The fake "preview with no sample counts" placeholder was replaced by the real management brief; the
    # truth invariant (no sample metrics presented as tenant data) is enforced by test_reports_preview_truth.

    # One canonical daily-report composition path: security-event chapter + office brief (0060)
    # + Analytics intelligence, in that order, for both plain text and HTML.
    assert "def _compose_security" in DAILY_REPORT
    assert "office_reporting.compose_append(security, report)" in DAILY_REPORT
    assert "analytics_reporting.intelligence_lines(report)" in DAILY_REPORT
    assert "analytics_reporting.render_html(_render_base_html, report, portal_url)" in DAILY_REPORT
    assert "office_reporting.insert_html(rendered, report)" in DAILY_REPORT
    assert "monkey-patch" in REPORT_SERVICE.lower() and "does not monkey-patch" in REPORT_SERVICE.lower()
    assert "analytics_reporting" not in REPORT_SERVICE.replace("does not monkey-patch", "")

    # The account/billing/role surface is served at /settings/account/ and reachable from the lean
    # settings view, so none of the controls below are orphaned.
    assert (ROOT/"portal/app/settings/account/page.js").read_text().count("legacy")>=1
    assert '/settings/account/' in SETTINGS_LEAN
    # Viewer UI and server write permissions remain aligned.
    assert "Account &amp; Plan" in SETTINGS and "Sites &amp; Setup" in SETTINGS
    assert "canOperate" in SETTINGS and "canBill" in SETTINGS
    assert "copyCode" in SETTINGS and "Setup code copied" in SETTINGS
    assert "canOperate&&s.open_code" in SETTINGS and "Code ready" in SETTINGS
    assert "wl_require_role(array['owner','admin'])" in AUTHZ
    assert "create or replace function public.wl_add_site" in AUTHZ
    assert "create or replace function public.wl_issue_code" in AUTHZ
    assert "wl_require_role(array['owner','admin'])" in RECIP
    assert "ROLE_COPY" in TEAM and "navigator.clipboard.writeText" in TEAM
    assert "Revoke this pending invitation" in TEAM
    assert "v_can_manage boolean" in ENROLL
    assert "'has_open_code', agg.open_code is not null" in ENROLL
    assert "case when v_can_manage then agg.open_code else null end" in ENROLL
    assert "ec.tenant_id = v_tenant" in ENROLL

    # Billing fails closed; detailed financial state remains Owner-only.
    assert 'NEXT_PUBLIC_BILLING_PROVIDER||""' in SETTINGS
    assert 'NEXT_PUBLIC_BILLING_PROVIDER||"mock"' not in SETTINGS
    assert "billingConfigured" in SETTINGS
    assert "Online plan changes are not available" in SETTINGS
    assert 'if(nextRole==="owner")' in SETTINGS
    assert "Invoices &amp; agreements" in SETTINGS
    assert "create or replace function public.wl_is_owner" in BILLING_AUTH
    assert "m.role = 'owner'" in BILLING_AUTH
    for table in ("billing_customers","subscriptions","payment_transactions","billing_checkouts"):
        assert table in BILLING_AUTH and table in BILLING_POLICY_FIX
    assert "using (public.wl_is_owner(tenant_id))" in BILLING_AUTH
    assert "tenant_id = public.wl_my_tenant()" in BILLING_POLICY_FIX
    assert "public.wl_my_role() = 'owner'" in BILLING_POLICY_FIX
    assert "grant execute on function public.wl_is_owner" not in BILLING_POLICY_FIX
    assert "v_tenant uuid := wl_require_role(array['owner'])" in BILLING_AUTH

    # The canonical owner portal design layer is loaded after legacy compatibility CSS.
    assert 'import "./portal-system.css"' in LAYOUT
    assert 'import "./auth-system.css"' in LAYOUT
    assert 'import "./owner/owner.css"' in LAYOUT
    assert "--ow-violet" in OWNER_CSS and "--ow-paper" in OWNER_CSS
    assert ".ow-bottom" in OWNER_CSS
    assert "PortalIcon" in ICONS and 'key==="home"' in ICONS and 'key==="attention"' in ICONS

    # Owner-first customer hierarchy: Home tells first, Attention prioritizes, Incident Review handles
    # grouped incident episodes and lifecycle actions, while Ask WatchLog remains a primary question layer.
    assert 'location.replace("/home/"+location.search+location.hash)' in DASH
    for token in ('["Home","/home/","Home"]','["Attention","/notifications/","Notifications"]','["Insights","/analytics/","Analytics"]','["Reports","/reports/?view=yesterday","Reports"]','["Ask WatchLog","/ai/","WatchLog AI"]'):
        assert token.replace(" ","") in NAV.replace(" ","").replace("\n","")
    assert '["Incidents","/incidents/","Incidents"]' not in NAV
    assert 'rpc("wl_ai_context"' in HOME and 'rpc("wl_notifications"' in HOME
    assert 'title="Needs attention"' in HOME and "What changed" in HOME
    assert 'rpc("wl_notifications"' in ATTENTION and "What needs your attention" in ATTENTION
    assert 'rpc("wl_operations_incidents_v2"' in INCIDENTS
    assert 'rpc("wl_operations_incident_detail"' in INCIDENTS
    for rpc in ("wl_acknowledge_operations_incident","wl_resolve_operations_incident","wl_dismiss_operations_incident","wl_operations_incident_still_image","wl_incident_clip_chunk"):
        assert rpc in INCIDENTS
    assert "Management action" in INCIDENTS and "Supporting evidence" in INCIDENTS
    assert "Confidence" not in INCIDENTS
    assert 'functions.invoke("watchlog-ai"' in AI_HOME and 'rpc("wl_ai_context"' in AI_HOME
    assert 'rpc("wl_portal_overview"' in _surface("control-room")
    # Site Health uses tenant-scoped detail data and exposes the four useful signals.
    assert "create or replace function public.wl_site_health_details" in HEALTH
    assert "where c.tenant_id = v_tenant" in HEALTH
    assert "where e.tenant_id = v_tenant" in HEALTH
    assert "last_activity_at" in HEALTH
    assert "event_type in ('video_loss','tamper','disk_error','disk_full','offline')" in HEALTH
    # AI-first Site Health draws on tenant-scoped wl_sites + wl_ai_context (also validated in
    # test_analytics_portal_contract) and presents the same trust signals in customer language:
    # connection (WatchLog + camera system), per-camera Health + Recording, and faults needing
    # attention. The wl_site_health_details RPC (asserted tenant-scoped above) remains available.
    assert 'rpc("wl_ai_context"' in SITE_HEALTH and 'rpc("wl_sites"' in SITE_HEALTH
    assert "Connection" in SITE_HEALTH and "Needs attention" in SITE_HEALTH
    assert ">Health<" in SITE_HEALTH and ">Recording<" in SITE_HEALTH   # per-camera trust columns
    assert "Camera system" in SITE_HEALTH   # camera-system identity/issues surfaced

    # Demo fixtures are explicitly demo data, never customer data.
    for name in ("Karachi Head Office","Korangi Warehouse","Landhi Factory Floor"):
        assert name in SEED
    assert '"demo":True' in SEED or '"demo": True' in SEED
    assert "Rear Perimeter intentionally has no event in the last 24h" in SEED
    assert '"video_loss"' in SEED
    assert "demo+sample@watchlog.test" in SEED
    assert '"report_deliveries"' in SEED

    # Onboarding and the Windows installer still describe the same real workflow.
    assert "Nothing to install" not in ONBOARD
    assert "Download WatchLog for Windows" in ONBOARD
    assert "same network" in ONBOARD
    assert "setup code" in ONBOARD.lower()
    assert "normal internet connection" in ONBOARD
    assert "setup-progress-row" in ONBOARD
    assert '"Done"' in ONBOARD and '"In progress"' in ONBOARD and '"Pending"' in ONBOARD
    assert '[1/4]' not in SETUP
    for title in ("Find the recorder","Verify the recorder login","Discover the cameras","Link this site to WatchLog"):
        assert title in SETUP
    assert "Monitoring context (optional, recommended)" in AN_SETUP

    # Background agent and branded GUI remain separate release surfaces.
    assert '$entry = "agent\\release_agent.py"' in AGENT_BUILD
    # The packaged Agent refuses the console wizard (plain-text credential path); WatchLog Setup
    # configures the site (test_console_setup_retired.py).
    assert 'app.analytics_setup.run = _console_setup_retired' in RELEASE_ENTRY
    assert 'app.enhanced_cmd_run = _setup_validation_complete' in RELEASE_ENTRY
    assert '"--setup" in sys.argv' in RELEASE_ENTRY
    assert 'File "watchlog-setup-ui.exe"' in NSIS
    # --installer-child: NSIS ExecWaits this window, so a finished setup must close itself.
    # 5.1.7 appends --connected-marker after --config, so match the command up to there.
    gui_exec='ExecWait \'"$INSTDIR\\watchlog-setup-ui.exe" --installer-child --config "$INSTDIR\\watchlog.ini"'
    assert gui_exec in NSIS
    assert "WatchLog setup exited with code $0" in NSIS
    assert 'watchlog-agent.exe" --setup' not in NSIS

    # Installer completion is atomic before Add/Remove Programs registration.
    setup_pos=NSIS.index(gui_exec)
    task_exec='ExecWait \'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\\register-service.ps1"'
    task_pos=NSIS.index(task_exec)
    arp_pos=NSIS.index('WriteRegStr HKLM "${ARPKEY}" "DisplayName"')
    assert setup_pos < arp_pos and task_pos < arp_pos
    # Upgrades are transactional: the naive schtasks /Query + /End + /Run dance was replaced by the
    # wl-upgrade.ps1 stages (stop+verify-unlocked -> version truth -> start+alive -> rollback), which
    # is what makes a locked-binary upgrade incapable of a false success.
    assert 'StrCpy $8 "0"' in NSIS and '-Stage preflight' in NSIS and '-Stage verify-version' in NSIS \
        and '-Stage commit' in NSIS and '-Stage rollback' in NSIS
    assert 'nvr_credential.dpapi' in NSIS and NSIS.index('nvr_credential.dpapi') < task_pos
    assert "Register-ScheduledTask -TaskName $task" in REGISTER
    assert "-Force | Out-Null" in REGISTER
    assert "did not reach Running state" in REGISTER
    assert "schtasks /Delete" not in REGISTER
    assert "authoritative NSIS installer" in REGISTER

    version_match=re.search(r'!define APPVERSION "([0-9]+\.[0-9]+\.[0-9]+)"',NSIS)
    assert version_match
    app_version=version_match.group(1)
    # VIProductVersion derives from the ${APPVERSION} macro (single version source).
    assert 'VIProductVersion "${APPVERSION}.0"' in NSIS
    assert '!define PUBLISHER "Vision Infinity"' in NSIS
    assert '!include "LogicLib.nsh"' in NSIS
    assert "watchlog.example" not in NSIS and "watchlog.pk" not in NSIS
    assert '[string]$PublisherUrl = ""' in BUILD and '[string]$PublisherUrl = ""' in WRAPPER
    assert "if ($PublisherUrl)" in BUILD and "/DPUBLISHER_URL=$PublisherUrl" in BUILD
    assert "NSIS only" in BUILD and "makensis" in BUILD.lower()
    assert "build_windows_release.ps1" in WRAPPER
    assert not (ROOT/"prototype/installer/watchlog.iss").exists()

    # Final release signing order remains correct.
    sign_agent=BUILD.index("Sign-WatchLogArtifact $agentExe")
    stage_agent=BUILD.index('Copy-Item $agentExe (Join-Path $stage "watchlog-agent.exe")')
    sign_ui=BUILD.index("Sign-WatchLogArtifact $setupUiExe")
    stage_ui=BUILD.index('Copy-Item $setupUiExe (Join-Path $stage "watchlog-setup-ui.exe")')
    sign_setup=BUILD.index("Sign-WatchLogArtifact $setup")
    final_hash=BUILD.index("Get-FileHash $setup -Algorithm SHA256")
    assert sign_agent < stage_agent and sign_ui < stage_ui and sign_setup < final_hash
    assert 'Get-AuthenticodeSignature -FilePath $Path' in BUILD
    assert 'signature verification failed' in BUILD
    assert "FINAL SHA256" in BUILD

    # Every NEXT_PUBLIC_* the portal reads must be wired ARG->ENV in the Docker
    # build: Next inlines these at build time, so any that is not an ARG bakes
    # EMPTY into the static export regardless of runtime env. This gap silently
    # broke the marketing/installer/billing URLs on a domain switch until 2026-09.
    portal_src = " ".join(
        p.read_text(encoding="utf-8") for p in (ROOT / "portal").glob("**/*.js")
        if "node_modules" not in p.parts and ".next" not in p.parts)
    public_env = set(re.findall(r'NEXT_PUBLIC_[A-Z0-9_]+', portal_src))
    assert public_env, "expected the portal to read some NEXT_PUBLIC_* config"
    for name in sorted(public_env):
        assert re.search(rf'^ARG {name}$', DOCKERFILE, re.M), (
            f"{name} is read by the portal but not wired as ARG in portal/Dockerfile "
            f"- it would bake empty on a domain/config switch")


def main():
    check()
    print("Portal alignment contract: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
