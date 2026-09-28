from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
REPORT=(ROOT/"portal/app/reports/customer-workspace.js").read_text(encoding="utf-8")
HOOK=(ROOT/"portal/app/reports/use-report.js").read_text(encoding="utf-8")
AI=(ROOT/"prototype/supabase/functions/watchlog-ai/index.ts").read_text(encoding="utf-8")
CAL=(ROOT/"prototype/supabase/migrations/0129_business_calendar_reporting.sql").read_text(encoding="utf-8")
OFFICE=(ROOT/"prototype/supabase/migrations/0130_office_reporting_context.sql").read_text(encoding="utf-8")
OFFICE_HARNESS=(ROOT/"ai-harness/site-types/office.yaml").read_text(encoding="utf-8")
TENANT=(ROOT/"ai-harness/tenants/al-khalid-security-main/context.yaml").read_text(encoding="utf-8")
PLAYBOOK=(ROOT/"ai-harness/tenants/al-khalid-security-main/analysis/image-analysis-playbook.md").read_text(encoding="utf-8")
SETUP_SKILL=(ROOT/"ai-harness/skills/tenant-context-setup/SKILL.md").read_text(encoding="utf-8")
REPORT_SKILL=(ROOT/"ai-harness/skills/visual-daily-report/SKILL.md").read_text(encoding="utf-8")


def test_office_harness_is_implemented_and_business_calendar_aware():
    assert "id: office" in OFFICE_HARNESS
    assert "status: IMPLEMENTED" in OFFICE_HARNESS
    assert '"Yesterday" means the most recent completed configured working day' in OFFICE_HARNESS
    assert "last 7 completed configured working days" in OFFICE_HARNESS
    assert "last 30 calendar days" in OFFICE_HARNESS


def test_al_khalid_context_preserves_camera_mapping_uncertainty():
    assert "id: al_khalid_security_main" in TENANT
    assert "physical_camera_count: 8" in TENANT
    assert "needs_physical_view_reconfirmation" in TENANT
    for area in ("Reception","Directors Office","Armory Gate","Admin Entrance"):
        assert area in TENANT
    assert "Do not bind Reception, Directors Office, Armory Gate or Admin Entrance" in TENANT
    assert "office_ops_v1" in TENANT


def test_yesterday_is_resolved_by_completed_business_window_not_date_subtraction():
    assert "wl_my_last_completed_business_date" in CAL
    assert "v_end_local<=v_local" in CAL
    assert "extract(isodow from v_candidate)" in CAL
    assert 'rpc("wl_site_report_config"' in HOOK
    assert "last_completed_business_date" in HOOK
    assert "shiftDate(" not in HOOK
    assert "last completed working day" in HOOK.lower()


def test_office_period_contract_has_working_and_calendar_windows():
    assert "wl_office_period" in OFFICE
    assert "completed_working_days" in OFFICE
    assert "completed_calendar_days" in OFFICE
    assert "activity_detections" in OFFICE
    assert "Activity detections are camera detections, not unique people." in OFFICE
    assert "Role-specific office conclusions require confirmed physical camera mapping." in OFFICE


def test_office_portal_has_custom_four_window_layout_and_charts():
    assert 'OFFICE_VIEWS=[["daily","Today"],["yesterday","Yesterday"],["week","Last 7 days"],["monthly","Last 30 days"]]' in REPORT
    for text in (
        "Office operations",
        "Monitoring coverage",
        "After-hours observations",
        "Activity detections",
        "Camera mapping & reporting quality",
        "7-working-day office review",
        "30-day office management review",
        "Monitoring coverage by day",
        "Observed activity signal",
        "Working-day timing",
    ):
        assert text in REPORT
    assert 'profile==="office_ops_v1"' in HOOK
    assert 'rpc("wl_office_period"' in HOOK


def test_customer_ai_uses_same_business_calendar_and_office_contract():
    assert "wl_my_last_completed_business_date" in AI
    assert "wl_office_period" in AI
    assert "office_intelligence_context" in AI
    assert "activity detections are not unique people" in AI.lower()
    assert "latest completed configured business/service day" in AI
    assert "Write like an experienced operations/security manager." in AI


def test_visual_reporting_skill_is_raw_image_first_and_writes_two_artifacts():
    assert "do not build the business report from existing detector/event/AI summary counts first" in REPORT_SKILL
    assert "complete sequence camera-by-camera" in REPORT_SKILL
    assert "YYYY-MM-DD-summary.md" in REPORT_SKILL
    assert "YYYY-MM-DD-detailed.md" in REPORT_SKILL
    assert "latest completed configured working/service day" in REPORT_SKILL


def test_tenant_setup_skill_creates_context_analysis_reporting_and_validates():
    for text in (
        "Create the tenant folder",
        "Create the image-analysis playbook",
        "Define reporting windows",
        "Align customer AI and portal",
        "Validate",
        "Reconcile Git",
    ):
        assert text in SETUP_SKILL


def test_al_khalid_playbook_filters_legacy_transport_profiles():
    assert "8 canonical physical cameras" in PLAYBOOK
    assert "Hidden ONVIF MainStream/SubStream profile rows" in PLAYBOOK
    assert "Do not resurrect legacy mappings" in PLAYBOOK
    assert "role-specific claims unavailable" in PLAYBOOK
