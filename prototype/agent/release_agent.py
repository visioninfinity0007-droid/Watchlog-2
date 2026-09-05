#!/usr/bin/env python3
"""Production entrypoint for the packaged WatchLog Site Agent.

Normal runtime adds two bounded field features around the proven Analytics
Studio loop:

* recorder-native SMD/IVS events are preserved as NVR AI rather than being
  redundantly reclassified by WatchLog's local detector;
* a separate outbound-only worker retrieves short incident clips only after a
  portal user explicitly requests one.

The explicit NSIS ``--setup`` path remains deterministic and exits after local
recorder + WatchLog enrollment validation.
"""
from __future__ import annotations

import sys
import threading

import analytics_agent as app
import incident_evidence
import native_collector

_ORIGINAL_SETUP = app.analytics_setup.run
_ORIGINAL_RUNTIME = app.enhanced_cmd_run


def _strict_setup(*args, **kwargs):
    values = _ORIGINAL_SETUP(*args, **kwargs)
    if not values:
        raise SystemExit(1)
    return values


def _setup_validation_complete(cfg, state, cloud, once, device=None):
    app.core.log(
        "setup validation complete: recorder + WatchLog enrollment proven; "
        "returning control to installer"
    )


def _runtime_with_incident_evidence(cfg, state, cloud, once, device=None):
    """Run the normal agent plus the on-demand clip queue.

    ``--once`` remains a short diagnostic path and does not claim footage jobs.
    """
    if once:
        return _ORIGINAL_RUNTIME(cfg, state, cloud, once, device)

    stop = threading.Event()
    evidence = threading.Thread(
        target=incident_evidence.worker,
        args=(cfg, state, cloud, stop),
        daemon=True,
        name="incident-evidence",
    )
    evidence.start()
    try:
        return _ORIGINAL_RUNTIME(cfg, state, cloud, once, device)
    finally:
        stop.set()
        evidence.join(timeout=5)


def main() -> None:
    explicit_setup = "--setup" in sys.argv

    # Runtime event provenance: native recorder AI stays native; generic motion
    # still benefits from WatchLog's on-site false-alarm detector.
    app.core.collector = native_collector.collector

    if explicit_setup:
        app.analytics_setup.run = _strict_setup
        app.enhanced_cmd_run = _setup_validation_complete
    else:
        app.enhanced_cmd_run = _runtime_with_incident_evidence

    app.main()


if __name__ == "__main__":
    main()
