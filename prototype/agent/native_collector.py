"""Event collector that preserves recorder-native AI decisions.

Generic motion still goes through WatchLog's local on-site detector. Recorder
SMD/IVS events explicitly tagged ``classification_source=recorder_ai`` are
already human/vehicle/line/zone classifications from the NVR, so running the
same frame through a second detector adds latency and can incorrectly discard a
valid native event. Those events are kept as recorder-native evidence instead.
"""
from __future__ import annotations

import base64
import threading
import time

import requests

import watchlog_agent as core
from drivers import DriverError


def collector(cfg, spool, stop: threading.Event) -> None:
    detector = core.vision.build(cfg, core.log)
    while not stop.is_set():
        driver = None
        try:
            driver, info = core.open_driver(cfg)
            core.log(f"driver {driver.name}: {info.vendor} {info.model or ''} fw={info.firmware or '?'}".rstrip())
            if not driver.verified_against_hardware:
                core.log(
                    f"NOTE: driver '{driver.name}' is in field acceptance; "
                    "do not generalize one recorder result to every firmware."
                )

            last_shot: dict[str, float] = {}
            for ev in driver.stream_events(stop):
                if stop.is_set():
                    break

                raw = None
                if cfg.snapshots and ev.event_type not in core.NO_SNAPSHOT_EVENTS:
                    clock = time.monotonic()
                    if clock - last_shot.get(ev.channel, 0.0) >= cfg.snapshot_min_interval:
                        last_shot[ev.channel] = clock
                        try:
                            raw = driver.get_snapshot(ev.channel)
                        except Exception as exc:  # noqa: BLE001
                            raw = None
                            core.log(
                                f"snapshot ch{ev.channel} failed: {type(exc).__name__}: {str(exc)[:120]}"
                            )
                        if raw and len(raw) <= core.SNAPSHOT_MAX_BYTES:
                            ev = ev.with_snapshot(base64.b64encode(raw).decode("ascii"))
                            core.log(f"snapshot ch{ev.channel} {len(raw) // 1024} KB")
                        elif raw:
                            core.log(
                                f"snapshot ch{ev.channel} discarded: {len(raw) // 1024} KB exceeds cap"
                            )
                            raw = None

                recorder_ai = ev.payload.get("classification_source") == "recorder_ai"
                if recorder_ai:
                    code = ev.payload.get("native_analytic_code") or ev.event_type
                    core.log(
                        f"kept ch{ev.channel} {ev.event_type}: recorder-native AI ({code}); "
                        "local detector not re-run"
                    )
                elif detector is not None and ev.event_type not in core.NO_SNAPSHOT_EVENTS:
                    keep, found = detector.classify_event(raw)
                    if not keep:
                        core.log(
                            f"discarded ch{ev.channel} {ev.event_type}: no person/vehicle in frame"
                        )
                        continue
                    if found:
                        ev.payload["objects"] = [d.as_dict() for d in found]
                        ev.payload["detector"] = detector.model_name
                        ev.payload["classification_source"] = "watchlog_local_ai"
                        core.log(
                            f"kept ch{ev.channel}: {', '.join(sorted({d.label for d in found}))} "
                            "(WatchLog on-site AI)"
                        )

                spool.add(ev.to_json(core.now_utc()))
                dropped = spool.trim()
                if dropped:
                    core.log(f"WARNING: spool over capacity, dropped {dropped} oldest events")

        except (DriverError, requests.RequestException, RuntimeError) as exc:
            for line in str(exc).splitlines():
                if line.strip():
                    core.log(f"ERROR: driver: {line.strip()[:200]}")
            core.log("run watchlog-agent.exe --probe to diagnose that recorder")
        except SystemExit as exc:
            core.log(f"ERROR: driver not configured: {str(exc).splitlines()[0][:200]}")
        except Exception as exc:  # noqa: BLE001
            core.log(f"ERROR: driver crashed: {type(exc).__name__}: {exc}")
        finally:
            if driver:
                try:
                    driver.close()
                except Exception:
                    pass

        if not stop.is_set():
            core.log(f"driver reconnecting in {core.DRIVER_RETRY_SECONDS}s")
            stop.wait(core.DRIVER_RETRY_SECONDS)
