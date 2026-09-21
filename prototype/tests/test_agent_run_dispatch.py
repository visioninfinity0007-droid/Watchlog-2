#!/usr/bin/env python3
"""Guard the PACKAGED Site Connector run dispatch against signature drift.

The production entrypoint now binds the base resilient connector loop directly:
watchlog_agent.cmd_run -> incident_evidence.wrap_cmd_run(...), with the
connectivity-first collector replacing the old local-AI collector. This test
pins that exact packaged contract so the shipped connector cannot crash-loop
because a wrapper or collector signature drifted.
"""
import inspect
import sys
from pathlib import Path

AGENT = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT))

import watchlog_agent as core                 # noqa: E402
import connector_event_collector             # noqa: E402
import incident_evidence                     # noqa: E402
import release_agent                         # noqa: E402


def _binds_main_call(fn):
    try:
        inspect.signature(fn).bind(
            object(), {}, object(), once=False, device=None, channels=[]
        )
        return True, ""
    except TypeError as exc:
        return False, str(exc)


def main() -> int:
    problems = []

    ok, err = _binds_main_call(core.cmd_run)
    if not ok:
        problems.append(f"watchlog_agent.cmd_run rejects main() call: {err}")

    wrapped = incident_evidence.wrap_cmd_run(core.cmd_run)
    ok, err = _binds_main_call(wrapped)
    if not ok:
        problems.append(
            "packaged connector dispatch wrap_cmd_run(core.cmd_run) rejects "
            f"main() call: {err}"
        )

    ok, err = _binds_main_call(release_agent._setup_validation_complete)
    if not ok:
        problems.append(
            f"release_agent._setup_validation_complete rejects channels: {err}"
        )

    try:
        inspect.signature(connector_event_collector.collector).bind(
            object(), object(), object(), None
        )
    except TypeError as exc:
        problems.append(
            f"connector_event_collector.collector rejects health holder: {exc}"
        )

    release_src = (AGENT / "release_agent.py").read_text(encoding="utf-8")
    if "import analytics_agent" in release_src:
        problems.append("production release still imports analytics_agent")
    if "connector_event_collector" not in release_src:
        problems.append("production release does not bind connector collector")
    if "connector_capabilities.wrap_cmd_run" not in release_src:
        problems.append("production release does not bind connector capability reporter")
    if "incident_evidence.wrap_cmd_run" not in release_src:
        problems.append("production release does not bind incident evidence workers")
    if "self.detect = False" not in release_src:
        problems.append("production connector does not explicitly disable local AI")
    if "self.recovery_ai_enabled = False" not in release_src:
        problems.append("production connector recovery path still enables local AI")

    if problems:
        raise SystemExit("Site Connector run-dispatch contract FAILED:\n- " +
                         "\n- ".join(problems))

    print(
        "Site Connector run-dispatch contract: PASS "
        "(base resilient loop + evidence wrapper + no local AI)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
