#!/usr/bin/env python3
"""Offline gate for WatchLog's contractual handoff artifacts.

This does not replace field validation or provider credentials. It makes the
buildable SOW artifacts non-regressible: NSIS release path, bundled local AI,
n8n schedule, customer onboarding, isolation gate, runbooks and platform-admin
recovery tooling.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASES = []


def case(name):
    def deco(fn):
        CASES.append((name, fn))
        return fn
    return deco


def text(path):
    return (ROOT / path).read_text(encoding="utf-8", errors="ignore")


@case("contractual NSIS installer is the production release path")
def t_nsis():
    nsi = text("prototype/installer/nsis/watchlog.nsi")
    build = text("tools/build_windows_release.ps1")
    assert 'OutFile "${OUTFILE}"' in nsi
    assert 'WriteUninstaller "$INSTDIR\\uninstall.exe"' in nsi
    assert 'watchlog-agent.exe" --setup' in nsi
    assert "register-service.ps1" in nsi
    assert 'if (-not $Lean) { $buildArgs += "-WithAI" }' in build
    assert "makensis" in build.lower()
    assert "Get-FileHash" in build and "SHA256" in build
    return "NSIS + install/uninstall + AI-by-default + checksum"


@case("release agent bundles and tests the local ONNX model")
def t_ai_package():
    model = ROOT / "prototype/models/yolov8n.onnx"
    build = text("prototype/agent/build_exe.ps1")
    assert model.exists() and model.stat().st_size > 1_000_000
    assert '"--collect-all","onnxruntime"' in build
    assert '"--add-data","$model;."' in build
    assert "--selftest" in build
    return f"ONNX model present ({model.stat().st_size // 1024 // 1024} MiB), packaged and self-tested"


@case("n8n daily report workflow is version controlled")
def t_n8n():
    workflow = json.loads(text("automation/n8n/watchlog-daily-report.json"))
    types = {n.get("type") for n in workflow.get("nodes", [])}
    assert "n8n-nodes-base.scheduleTrigger" in types
    assert "n8n-nodes-base.httpRequest" in types
    raw = json.dumps(workflow)
    assert "REPORT_RUNNER_TOKEN" in raw
    assert "WATCHLOG_REPORT_RUNNER_URL" in raw
    assert workflow.get("settings", {}).get("timezone") == "Asia/Karachi"
    return "scheduled n8n trigger -> authenticated report runner"


@case("branded HTML email delivery is wired beside WhatsApp")
def t_email():
    reporter = text("prototype/reporter/daily_report.py")
    template = text("prototype/reporter/email_template.py")
    assert "render_html" in reporter and '"text/html"' in reporter
    assert "sendgrid.com/v3/mail/send" in reporter
    assert "WatchLog" in template
    return "SendGrid multipart text + branded HTML"


@case("five-stage self-serve recorder setup has live cloud progress")
def t_onboarding():
    onboarding = text("portal/app/onboarding/page.js")
    shell = text("portal/app/shell.js")
    for state in ("awaiting_agent", "enrolled", "recorder_connected", "cameras_discovered", "ready"):
        assert state in shell
    assert "NEXT_PUBLIC_INSTALLER_URL" in onboarding
    assert 'sb.rpc("wl_sites")' in onboarding
    assert "SETUP_STEPS.map" in onboarding
    return "agent provisioning, recorder connection, camera discovery and ready state"


@case("tenant-isolation hard gate remains present")
def t_isolation():
    gate = text("prototype/tests/test_tenant_isolation.py")
    assert "cross" in gate.lower() and "tenant" in gate.lower()
    assert "anon" in gate.lower()
    return "live HTTP/PostgREST tenant isolation regression gate"


@case("all five signed handoff runbook topics are present")
def t_runbooks():
    required = [
        "docs/runbooks/ADDING_TENANT.md",
        "docs/runbooks/KEY_ROTATION.md",
        "docs/runbooks/LOG_ACCESS.md",
        "docs/runbooks/WEBHOOK_REPLAY.md",
        "docs/runbooks/NVR_TROUBLESHOOTING.md",
    ]
    missing = [path for path in required if not (ROOT / path).exists()]
    assert not missing, missing
    return "tenant add, key rotation, logs, webhook replay, NVR troubleshooting"


@case("platform-admin control plane and recovery tooling are present")
def t_platform_admin():
    for path in (
        "portal/app/admin/page.js",
        "portal/app/admin/tenants/page.js",
        "portal/app/admin/operations/page.js",
        "portal/app/admin/billing/page.js",
        "portal/app/admin/audit/page.js",
        "portal/app/admin/admins/page.js",
        "tools/provision_platform_owner.py",
        "docs/runbooks/PLATFORM_ADMIN.md",
    ):
        assert (ROOT / path).exists(), path
    return "overview, tenants, operations, billing, audit, admins + recovery"


def run() -> int:
    print("WatchLog handoff artifact gate")
    print("=" * 68)
    passed = failed = 0
    for name, fn in CASES:
        try:
            detail = fn()
            print(f"  PASS  {name}\n          {detail}")
            passed += 1
        except Exception as exc:  # noqa: BLE001
            print(f"  FAIL  {name}\n          {exc}")
            failed += 1
    print("=" * 68)
    print(f"  {passed} passed, {failed} failed")
    return 1 if failed else 0


def test_handoff_contract():
    assert run() == 0


if __name__ == "__main__":
    sys.exit(run())
