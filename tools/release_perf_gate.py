#!/usr/bin/env python3
"""Release performance gate: measured start-up of the packaged Setup UI and Agent.

Runs the frozen EXEs several times and gates percentiles against committed budgets
(prototype/packaging/perf-budgets.json), instead of one wall-clock run against a loose limit:

  setup_ui.unpack_s         launch -> Python running (one-file unpack; the 5.0.26 regression)
  setup_ui.first_visible_s  launch -> the setup window is shown
  setup_ui.lifecycle_s      launch -> the installer-child lifecycle self-test has exited
  setup_ui.cold.*           the same, for the first (cold) launch alone
  agent.version_s           launch -> `watchlog-agent.exe --version` has exited (warm runs)
  agent.cold.version_s      the first (cold) `--version` launch alone
  agent.selftest_s          launch -> `watchlog-agent.exe --selftest` has exited (3 runs)

Phase times inside the Setup UI come from WATCHLOG_UI_TIMING_PATH (setup_gui._mark). Every
run must also succeed (exit 0). Writes WatchLog-Perf-Report.json (samples, p50/p95/max, sizes,
verdicts) and exits 1 on any breached budget or failed run. Budgets marked provisional are
enforced too; they are ceilings until a 5.1.1 CI baseline exists.

    python tools/release_perf_gate.py --setup-ui prototype/dist/watchlog-setup-ui.exe \\
        --agent prototype/dist/watchlog-agent.exe --json dist-installer/WatchLog-Perf-Report.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BUDGETS = ROOT / "prototype" / "packaging" / "perf-budgets.json"
UI_PHASES = ("python_start", "qt_imported", "backend_imported", "qapplication",
             "window_constructed", "first_visible", "installer_child_closed", "selftest_done")


def phase_offsets(document, launched, wall):
    """Require the complete installer-child lifecycle, in order and within the run."""
    if not isinstance(document, dict) or document.get("schema") != "watchlog.ui_timing.v1":
        raise ValueError("invalid timing schema")
    phases = document.get("phases")
    if not isinstance(phases, dict) or set(phases) != set(UI_PHASES):
        raise ValueError("incomplete lifecycle phases")
    values = [phases[p] for p in UI_PHASES]
    if any(type(v) not in (int, float) or not math.isfinite(v) for v in values):
        raise ValueError("invalid phase timestamp")
    offsets = [v - launched for v in values]
    if offsets[0] < 0 or offsets != sorted(offsets) or offsets[-1] > wall:
        raise ValueError("phase outside measured lifecycle or out of order")
    return dict(zip(UI_PHASES, offsets))


def artifact_identity(path):
    with path.open("rb") as f:
        return {"bytes": path.stat().st_size, "sha256": hashlib.file_digest(f, "sha256").hexdigest()}



def percentile(samples: list[float], pct: float) -> float:
    """Nearest-rank percentile (no interpolation: with 5 runs, p95 is the slowest run)."""
    ordered = sorted(samples)
    rank = max(1, math.ceil(pct / 100.0 * len(ordered)))
    return ordered[rank - 1]


def summarize(samples: list[float]) -> dict:
    return {"n": len(samples), "samples": [round(s, 3) for s in samples],
            "p50": round(percentile(samples, 50), 3), "p95": round(percentile(samples, 95), 3),
            "max": round(max(samples), 3)}


def evaluate(metrics: dict[str, dict], budgets: dict[str, dict]) -> list[str]:
    """Breaches, as readable lines. A budgeted metric that was not measured is a breach."""
    breaches = []
    for name, budget in sorted(budgets.items()):
        got = metrics.get(name)
        if not got or not got.get("n"):
            breaches.append(f"{name}: not measured")
            continue
        for stat in ("p50", "p95", "max"):
            if stat in budget and got[stat] > float(budget[stat]):
                tag = " (provisional budget)" if budget.get("provisional") else ""
                breaches.append(f"{name}: {stat} {got[stat]:.2f} s > {float(budget[stat]):.2f} s{tag}")
    return breaches


def _timed(cmd: list[str], env: dict, timeout: float) -> tuple[float, float, int]:
    launched = time.time()
    started = time.monotonic()
    proc = subprocess.run(cmd, env=env, capture_output=True, timeout=timeout)
    return launched, time.monotonic() - started, proc.returncode


def measure_setup_ui(exe: Path, runs: int, *, diagnostics=None) -> tuple[dict[str, list[float]], list[str]]:
    # The first launch is cold (one-file unpack of ~50 MB onto a fresh disk, scanned by Defender:
    # what a technician sees once); the rest are warm. They are gated separately: mixing them
    # makes p95 just "the cold run" and the gate flaky.
    out: dict[str, list[float]] = {f"setup_ui{tag}.{name}": []
                                   for tag in (".cold", "")
                                   for name in ("unpack_s", "first_visible_s", "lifecycle_s")}
    failures = []
    for i in range(runs):
        key = "setup_ui.cold" if i == 0 else "setup_ui"
        with tempfile.TemporaryDirectory(prefix="wl-perf-ui-") as td:
            timing = Path(td) / "timing.json"
            env = {**os.environ, "QT_QPA_PLATFORM": "offscreen",
                   "WATCHLOG_UI_TIMING_PATH": str(timing)}
            try:
                launched, wall, code = _timed([str(exe), "--ui-selftest", "--installer-child"], env, 120)
            except (subprocess.TimeoutExpired, OSError) as exc:
                failures.append(f"setup UI run {i + 1}: {type(exc).__name__}")
                continue
            if code != 0:
                failures.append(f"setup UI run {i + 1}: exit {code}")
                continue
            try:
                offsets = phase_offsets(json.loads(timing.read_text(encoding="utf-8")), launched, wall)
            except (OSError, ValueError, OverflowError) as exc:
                failures.append(f"setup UI run {i + 1}: invalid phase timings ({type(exc).__name__})")
                continue
            out[f"{key}.unpack_s"].append(offsets["python_start"])
            out[f"{key}.first_visible_s"].append(offsets["first_visible"])
            out[f"{key}.lifecycle_s"].append(wall)
            if diagnostics is not None:
                diagnostics.append({"run": i + 1, "phase_offsets_s": offsets, "wall_s": wall})
    return out, failures


def measure_agent(exe: Path, runs: int, selftest_runs: int = 3) -> tuple[dict[str, list[float]], list[str]]:
    # As for the Setup UI, the first launch is cold (one-file unpack of ~90 MB, scanned by
    # Defender) and is gated on its own; --selftest runs several times so one slow runner
    # moment is not a release verdict, while a real slowdown still moves the median.
    out: dict[str, list[float]] = {"agent.cold.version_s": [], "agent.version_s": [],
                                   "agent.selftest_s": []}
    failures = []
    env = dict(os.environ)
    def measure(flag, i, timeout, key):
        try:
            _launched, wall, code = _timed([str(exe), flag], env, timeout)
        except (subprocess.TimeoutExpired, OSError) as exc:
            failures.append(f"agent {flag} run {i + 1}: {type(exc).__name__}")
            return
        if code != 0:
            failures.append(f"agent {flag} run {i + 1}: exit {code}")
            return
        out[key].append(wall)
    for i in range(runs):
        measure("--version", i, 120, "agent.cold.version_s" if i == 0 else "agent.version_s")
    for i in range(max(1, selftest_runs)):
        measure("--selftest", i, 600, "agent.selftest_s")
    return out, failures


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    ap.add_argument("--setup-ui", type=Path, required=True)
    ap.add_argument("--agent", type=Path, required=True)
    ap.add_argument("--budgets", type=Path, default=DEFAULT_BUDGETS)
    ap.add_argument("--runs", type=int, default=0, help="default: the budgets file's runs")
    ap.add_argument("--size", action="append", default=[], type=Path,
                    help="another artifact whose size is recorded (repeatable)")
    ap.add_argument("--json", type=Path, required=True)
    args = ap.parse_args(argv)

    spec = json.loads(args.budgets.read_text(encoding="utf-8"))
    runs = args.runs or int(spec.get("runs", 5))
    paths = [args.setup_ui, args.agent, *args.size]
    identities, failures, samples, phase_diagnostics = {}, [], {}, []
    for p in paths:
        try:
            identities[str(p)] = artifact_identity(p)
        except OSError as exc:
            failures.append(f"unavailable artifact: {p.name} ({type(exc).__name__})")
    if not failures:
        samples, ui_failures = measure_setup_ui(args.setup_ui, runs, diagnostics=phase_diagnostics)
        agent_samples, agent_failures = measure_agent(args.agent, runs)
        samples.update(agent_samples)
        failures += ui_failures + agent_failures
    metrics = {name: summarize(vals) for name, vals in samples.items() if vals}
    breaches = evaluate(metrics, spec["budgets"])
    for p in paths:
        if str(p) not in identities:
            continue
        try:
            unchanged = artifact_identity(p) == identities[str(p)]
        except OSError:
            unchanged = False
        if not unchanged:
            failures.append(f"artifact changed during measurement: {p.name}")
    report = {
        "schema": "watchlog.perf_report.v1",
        "runs": runs,
        "runner": {"image_os": os.environ.get("ImageOS"), "image_version": os.environ.get("ImageVersion")},
        "metrics": metrics,
        "artifact_identity": identities,
        "setup_phase_diagnostics": phase_diagnostics,
        "budgets": spec["budgets"],
        "sizes": {p.name: identities[str(p)]["bytes"] for p in paths if str(p) in identities},
        "failures": failures,
        "breaches": breaches,
        "ok": not failures and not breaches,
    }
    args.json.parent.mkdir(parents=True, exist_ok=True)
    args.json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    for name, m in sorted(metrics.items()):
        print(f"{name:28s} p50 {m['p50']:7.2f}  p95 {m['p95']:7.2f}  max {m['max']:7.2f}  (n={m['n']})")
    for line in failures + breaches:
        print(f"FAIL {line}", file=sys.stderr)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
