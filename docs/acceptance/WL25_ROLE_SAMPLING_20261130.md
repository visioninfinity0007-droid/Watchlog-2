# WL-25 opt-in role sampling — follow-up, 30 November 2026

## Implemented
- Local explicit camera-purpose policy: WATCHLOG_PERIODIC_STILL_ROLE_CADENCES_JSON (or corresponding watchlog.ini key) maps a configured purpose to a shorter interval in seconds. Requires periodic_still_recorder_requests_per_minute, an integer 1–30. Example for isolated acceptance only: {"entrance":120} with budget 3/min and baseline 300 seconds. Defaults remain unchanged; no automatic purpose inference.
- Invalid, conflicting or infeasible policy does not silently reduce baseline sampling. Ambiguous camera purpose remains at baseline. Demand admission accounts for configured interval floor and jitter. An accelerated camera yields to a normal camera whose request slot is approaching. Recorder request completion spacing bounds periodic request rate, not total recorder traffic or site-wide bandwidth.
- Both stream-sliced and separate workers use their own recorder inventory and role policy. The normal event schema, monitor/ignore selection, server ownership, spool pause and retry safeguards remain intact.
- Local aggregate diagnostics distinguish delegated-to-server, spool-paused, recorder unavailable, unusable still, spooled, and returned-to-collector outcomes. They are local operational logs, not proof of cloud receipt or continuous coverage. A local successful capture is not necessarily uploaded. No identical-image suppression or fabricated evidence.
- No policy or deployed recorder settings were changed in production.

## Test evidence
99 focused tests passed (periodic stills, multi-recorder identity/fan-out, quality, analytics sampler, backoff, channel isolation, offline spool and recovery). Added tests verify admitted role cadence, baseline priority, invalid/infeasible policy fallback, ambiguous roles, per-recorder scope, and coverage-gap counters. Synthetic clocks cannot guarantee field timing under actual network or recorder load.

## Remaining acceptance
Site-wide bandwidth/CPU constraints, cloud policy synchronization, persistent quality/coverage metrics, safe deduplication, packaged installer/rollback and actual multi-recorder capture acceptance remain open. Do not enable acceleration in a live site before its role configuration, throughput and coverage are approved and measured.
