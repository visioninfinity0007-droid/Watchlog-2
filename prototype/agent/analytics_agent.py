#!/usr/bin/env python3
"""WatchLog agent entrypoint with Analytics Studio runtime.

The proven recorder/event collector remains in watchlog_agent.py. This entrypoint
adds the Analytics Studio worker and the analytics-aware first-run wizard while
preserving every existing CLI command and the outbound-only security model.
"""

from __future__ import annotations

import base64
import configparser
import io
import json
import os
import sys
import threading
import time
from pathlib import Path

import requests
from PIL import Image

import analytics
import analytics_setup
import watchlog_agent as core
from drivers import DriverError
from spool import Spool

AGENT_VERSION = "0.3.0-analytics"
ANALYTICS_UPLOAD_BATCH = 500


class Config(core.Config):
    def __init__(self):
        super().__init__()
        section = {}
        ini = configparser.ConfigParser()
        ini_path = core.base_dir() / "watchlog.ini"
        if ini_path.exists():
            try:
                ini.read(ini_path, encoding="utf-8-sig")
                if ini.has_section("watchlog"):
                    section = dict(ini.items("watchlog"))
            except configparser.Error:
                pass

        def get(key, default=None):
            return os.environ.get("WATCHLOG_" + key.upper()) or section.get(key) or default

        state_dir = self.state_path.parent
        self.analytics_enabled = str(get("analytics", "true")).strip().lower() \
            not in ("0", "false", "no", "off")
        self.analytics_config_path = Path(get("analytics_config_file") or
                                          state_dir / "analytics_config.json")
        self.analytics_spool_path = Path(get("analytics_spool_file") or
                                         state_dir / "analytics_spool.sqlite")
        self.analytics_bootstrap_marker = Path(get("analytics_bootstrap_marker") or
                                                state_dir / "analytics_bootstrap_sent.json")
        self.analytics_poll_seconds = max(10, int(get("analytics_poll_seconds") or 30))
        self.analytics_upload_seconds = max(5, int(get("analytics_upload_seconds") or 15))
        self.bootstrap_site_type = str(get("site_type") or "").strip()
        try:
            raw_profiles = get("camera_profiles_json") or "[]"
            self.bootstrap_camera_profiles = json.loads(raw_profiles)
            if not isinstance(self.bootstrap_camera_profiles, list):
                self.bootstrap_camera_profiles = []
        except (TypeError, json.JSONDecodeError):
            self.bootstrap_camera_profiles = []


def analytics_upload_once(cloud: core.Cloud, state: dict, spool: Spool) -> int:
    ids, rows = spool.take(ANALYTICS_UPLOAD_BATCH)
    if not ids:
        return 0
    res = cloud.call("wl_ingest_analytic_events",
                     p_agent_id=state["agent_id"],
                     p_agent_key=state["agent_key"],
                     p_events=rows)
    spool.ack(ids)
    core.log("analytics: uploaded "
             f"{res.get('received', 0)} measurements, "
             f"{res.get('inserted', 0)} new, "
             f"{res.get('promoted_incidents', 0)} promoted; "
             f"{spool.count()} queued")
    return int(res.get("inserted") or 0)


def _open_analytics_driver(cfg):
    driver, info = core.open_driver(cfg)
    core.log(f"analytics: recorder ready via {driver.name}: "
             f"{info.vendor} {info.model or ''}".rstrip())
    return driver


def _send_bootstrap_once(cloud, state, cfg):
    """Send site/camera classifications captured by the installer exactly once."""
    if cfg.analytics_bootstrap_marker.exists():
        return
    if not cfg.bootstrap_site_type and not cfg.bootstrap_camera_profiles:
        # Older install: there is nothing to bootstrap. Marking prevents a
        # pointless RPC on every restart; the portal can configure it later.
        cfg.analytics_bootstrap_marker.parent.mkdir(parents=True, exist_ok=True)
        cfg.analytics_bootstrap_marker.write_text(
            json.dumps({"site_id": state.get("site_id"), "skipped": True}),
            encoding="utf-8")
        return
    res = cloud.call("wl_agent_bootstrap_analytics",
                     p_agent_id=state["agent_id"],
                     p_agent_key=state["agent_key"],
                     p_site_type=cfg.bootstrap_site_type or "custom",
                     p_camera_profiles=cfg.bootstrap_camera_profiles)
    cfg.analytics_bootstrap_marker.parent.mkdir(parents=True, exist_ok=True)
    cfg.analytics_bootstrap_marker.write_text(json.dumps({
        "site_id": state.get("site_id"),
        "sent_at": core.iso(core.now_utc()),
        "version": res.get("version"),
        "updated_cameras": res.get("updated_cameras", 0),
    }, indent=2), encoding="utf-8")
    core.log("analytics: installer profile synced: "
             f"site={cfg.bootstrap_site_type or 'custom'}, "
             f"{res.get('updated_cameras', 0)} camera(s)")


def _service_snapshot_requests(cloud, state, driver, requests_list):
    for req in requests_list or []:
        channel = str(req.get("channel") or "")
        camera_id = req.get("camera_id")
        if not channel or not camera_id:
            continue
        try:
            raw = driver.get_snapshot(channel)
            if not raw:
                core.log(f"analytics: config snapshot ch{channel} returned no image")
                continue
            if len(raw) > core.SNAPSHOT_MAX_BYTES:
                core.log(f"analytics: config snapshot ch{channel} too large; skipped")
                continue
            cloud.call("wl_upload_config_snapshot",
                       p_agent_id=state["agent_id"],
                       p_agent_key=state["agent_key"],
                       p_camera_id=camera_id,
                       p_image_b64=base64.b64encode(raw).decode("ascii"),
                       p_content_type="image/jpeg")
            core.log(f"analytics: uploaded configuration still for ch{channel}")
        except Exception as e:  # noqa: BLE001
            core.log(f"analytics: configuration still ch{channel} failed: "
                     f"{type(e).__name__}: {str(e)[:120]}")


def analytics_worker(cfg: Config, state: dict, detector, stop: threading.Event) -> None:
    """Long-running local analytics sampler. Never opens an inbound socket."""
    if not cfg.analytics_enabled:
        core.log("analytics: disabled by configuration")
        return

    cloud = core.Cloud(cfg.supabase_url, cfg.publishable_key)
    spool = Spool(cfg.analytics_spool_path)
    cached = analytics.load_config(cfg.analytics_config_path)
    version = int(cached.get("version") or 0)
    engine = analytics.AnalyticsEngine(log=core.log)
    engine.configure(cached.get("config"))
    if cached.get("config"):
        core.log(f"analytics: loaded cached config v{version}")

    try:
        _send_bootstrap_once(cloud, state, cfg)
        # Force a fresh server config after bootstrap changed site/camera metadata.
        version = 0
    except (RuntimeError, requests.RequestException) as e:
        core.log("analytics: installer profile sync will retry next restart: "
                 + str(e).splitlines()[0][:180])

    driver = None
    next_config = 0.0
    next_upload = 0.0
    next_sample = {}
    warned_detector = False

    try:
        while not stop.is_set():
            clock = time.monotonic()

            if clock >= next_config:
                next_config = clock + cfg.analytics_poll_seconds
                try:
                    payload = cloud.call("wl_agent_analytics_config",
                                         p_agent_id=state["agent_id"],
                                         p_agent_key=state["agent_key"],
                                         p_known_version=version)
                    if payload.get("changed") and payload.get("config"):
                        version = int(payload.get("version") or version)
                        analytics.save_config(cfg.analytics_config_path, version,
                                              payload["config"])
                        engine.configure(payload["config"])
                        next_sample.clear()
                        core.log(f"analytics: config updated to v{version}; "
                                 f"{len(engine.sample_plan())} camera(s) active")
                    requests_list = payload.get("snapshot_requests") or []
                    if requests_list:
                        if driver is None:
                            driver = _open_analytics_driver(cfg)
                        _service_snapshot_requests(cloud, state, driver, requests_list)
                except (RuntimeError, requests.RequestException, DriverError) as e:
                    core.log("analytics: config poll failed; cached rules remain active: "
                             + str(e).splitlines()[0][:180])
                except Exception as e:  # noqa: BLE001
                    core.log(f"analytics: config error {type(e).__name__}: {str(e)[:160]}")

            plan = engine.sample_plan()
            if plan and detector is None:
                if not warned_detector:
                    warned_detector = True
                    core.log("analytics: AI detector unavailable; measurement sampling paused. "
                             "Incident collection continues with its normal fail-open policy.")
            elif plan:
                for channel, interval in plan:
                    if stop.is_set():
                        break
                    due = next_sample.get(channel, 0.0)
                    if clock < due:
                        continue
                    next_sample[channel] = clock + interval
                    try:
                        if driver is None:
                            driver = _open_analytics_driver(cfg)
                        raw = driver.get_snapshot(channel)
                        if not raw:
                            continue
                        found = detector.detect(raw)
                        # Analytics cannot infer a measurement when the model has
                        # no opinion. Do not fabricate a count. This differs from
                        # incident filtering, which correctly fails OPEN.
                        if found is None:
                            continue
                        img = Image.open(io.BytesIO(raw))
                        img.load()
                        events = engine.process(channel, found, img.size, core.now_utc())
                        for event in events:
                            spool.add(event)
                        dropped = spool.trim()
                        if dropped:
                            core.log(f"analytics: spool capacity exceeded; dropped {dropped} oldest measurements")
                    except (DriverError, requests.RequestException) as e:
                        core.log(f"analytics: sampler ch{channel} failed: {str(e)[:140]}")
                        if driver is not None:
                            try:
                                driver.close()
                            except Exception:
                                pass
                            driver = None
                    except Exception as e:  # noqa: BLE001
                        core.log(f"analytics: sampler ch{channel} error: "
                                 f"{type(e).__name__}: {str(e)[:140]}")

            if clock >= next_upload:
                next_upload = clock + cfg.analytics_upload_seconds
                try:
                    analytics_upload_once(cloud, state, spool)
                except (RuntimeError, requests.RequestException) as e:
                    core.log("analytics: upload failed, will retry: "
                             + str(e).splitlines()[0][:180])

            stop.wait(0.25)
    finally:
        if driver is not None:
            try:
                driver.close()
            except Exception:
                pass
        spool.close()


def enhanced_cmd_run(cfg: Config, state: dict, cloud: core.Cloud, once: bool,
                     device=None) -> None:
    """Core run loop plus analytics worker, sharing one detector instance."""
    original_build = core.vision.build
    detector = original_build(cfg, core.log)
    # core.collector calls vision.build itself. Point that call at the same
    # thread-safe detector so event filtering and analytics do not load the
    # ONNX model twice.
    core.vision.build = lambda _cfg, _log: detector

    spool = Spool(cfg.spool_path)
    core.log(f"spool: {cfg.spool_path} ({spool.count()} queued)")

    stop = threading.Event()
    collector = threading.Thread(target=core.collector,
                                 args=(cfg, spool, stop),
                                 daemon=True, name="collector")
    analytic = threading.Thread(target=analytics_worker,
                                args=(cfg, state, detector, stop),
                                daemon=True, name="analytics")
    collector.start()
    analytic.start()

    if once:
        core.log(f"collecting for {core.ONCE_COLLECT_SECONDS}s...")
        stop.wait(core.ONCE_COLLECT_SECONDS)
        stop.set()
        collector.join(timeout=5)
        analytic.join(timeout=5)
        try:
            core.upload_once(cloud, state, spool)
        except RuntimeError as e:
            core.log(f"ERROR: upload failed: {e}")
        core.heartbeat(cloud, state, device)
        spool.close()
        core.vision.build = original_build
        return

    core.log(f"running: events every {cfg.upload_seconds}s, analytics enabled, "
             f"heartbeat every {cfg.heartbeat_seconds}s, outbound only. Ctrl-C to stop.")
    next_up = next_beat = 0.0
    try:
        while True:
            clock = time.monotonic()
            if clock >= next_up:
                next_up = clock + cfg.upload_seconds
                try:
                    core.upload_once(cloud, state, spool)
                except (RuntimeError, requests.RequestException) as e:
                    core.log("ERROR: upload failed, will retry: "
                             + str(e).splitlines()[0][:200])
            if clock >= next_beat:
                next_beat = clock + cfg.heartbeat_seconds
                try:
                    core.heartbeat(cloud, state, device)
                except (RuntimeError, requests.RequestException) as e:
                    core.log("ERROR: heartbeat failed, will retry: "
                             + str(e).splitlines()[0][:200])
            time.sleep(1)
    except KeyboardInterrupt:
        core.log("stopping...")
    finally:
        stop.set()
        collector.join(timeout=5)
        analytic.join(timeout=5)
        spool.close()
        core.vision.build = original_build
        core.log("stopped")


def _cleanup_analytics(cfg):
    for p in (cfg.analytics_config_path, cfg.analytics_spool_path,
              cfg.analytics_bootstrap_marker,
              cfg.analytics_spool_path.with_name(cfg.analytics_spool_path.name + "-wal"),
              cfg.analytics_spool_path.with_name(cfg.analytics_spool_path.name + "-shm")):
        try:
            if p.exists():
                p.unlink()
                core.log(f"deleted {p}")
        except OSError as e:
            core.log(f"WARNING: could not delete {p}: {e}")


def main():
    core.AGENT_VERSION = AGENT_VERSION
    core.Config = Config
    core.cmd_run = enhanced_cmd_run
    # The core main() resolves setup_wizard.run from the module at runtime,
    # so this swaps only the first-run UX; recorder discovery/test stays in
    # the proven setup_wizard implementation.
    core.setup_wizard.run = analytics_setup.run

    was_reset = "--reset" in sys.argv
    was_status = "--status" in sys.argv
    core.main()

    if was_reset or was_status:
        cfg = Config()
        if was_reset:
            _cleanup_analytics(cfg)
        elif was_status:
            cached = analytics.load_config(cfg.analytics_config_path)
            core.log(f"analytics  config v{cached.get('version', 0)} at {cfg.analytics_config_path}")
            core.log("analytics  installer profile " +
                     ("synced" if cfg.analytics_bootstrap_marker.exists() else "pending"))
            if cfg.analytics_spool_path.exists():
                sp = Spool(cfg.analytics_spool_path)
                core.log(f"analytics  {sp.count()} measurements queued at {cfg.analytics_spool_path}")
                sp.close()


if __name__ == "__main__":
    main()
