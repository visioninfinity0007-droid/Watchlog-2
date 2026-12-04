# WL-25 edge sampling reliability checkpoint — 2026-11-30

## Changes
- A successful empty channel inventory no longer falls back to obsolete startup cameras. An unavailable enumeration retains the last successful inventory (including empty), falling back to startup only before a successful enumeration.
- The same inventory rules apply to stream-sliced and separate periodic workers, with independent recorder state.
- Backoff arithmetic is bounded before exponentiation, avoiding overflow after prolonged failure.
- Tiny spool capacities reserve space for recorder events (capacity one permits no periodic sample); a pause advances the camera's due time without counting a recorder request.
- Request spacing and per-camera cadence are measured from request completion, preventing slow captures from immediately triggering a new request. Default cadence, jitter, channel scope, server capture ownership, JPEG limits, event format, recorder identity and upload path remain intact.

## Acceptance
Focused local regression: 90 passed, covering periodic stills, recorder identity/fan-out, view quality, analytics sampler and backoff, channel isolation, offline spool and recovery gaps. No production recorder settings changed. Tests include successful empty enumeration, fallback on failed enumeration, retained empty inventory after subsequent failure, very long outages and tiny spool capacities.

## Outstanding
This is a bounded reliability improvement, not the entire WL-25 design. Adaptive role-based policy, cloud-to-agent configuration, evidence-quality telemetry, deduplication with coverage accounting, site-wide bandwidth/load budgets, and installed-agent field acceptance remain open. No automatic suppression of identical pictures is introduced: a still view can itself be evidence of coverage. Do not claim deployment until installer build, update/rollback rehearsal and actual per-recorder capture verification pass.
