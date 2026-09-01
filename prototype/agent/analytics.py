"""WatchLog local analytics engine.

This module deliberately contains no cloud code and no recorder code. It accepts
object detections from the existing on-site YOLO detector, tracks them with a
small centroid tracker, and evaluates business monitoring rules.

The tracker is intentionally NOT re-identification. A track lives only for a
few seconds on one camera and exists to avoid counting the same person/car on
every sampled frame. No face embeddings or biometric identity are produced.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

TRACK_TTL_SECONDS = 8.0
MATCH_DISTANCE = 0.16
LINE_EPSILON = 0.002


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def center(box, frame_size):
    """Detection box centre normalized to 0..1."""
    w, h = frame_size
    x1, y1, x2, y2 = box
    return (((x1 + x2) / 2) / max(1, w), ((y1 + y2) / 2) / max(1, h))


def line_side(p, a, b):
    """Signed 2D cross product: which side of directed line a->b is p?"""
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


def point_in_polygon(point, polygon):
    """Ray casting; polygon points are normalized coordinates."""
    if len(polygon) < 3:
        return False
    x, y = point
    inside = False
    j = len(polygon) - 1
    for i in range(len(polygon)):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        crosses = ((yi > y) != (yj > y)) and (
            x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi
        )
        if crosses:
            inside = not inside
        j = i
    return inside


def _hm(value):
    hh, mm = str(value).split(":", 1)
    return int(hh) * 60 + int(mm)


def schedule_contains(schedule_json, when: datetime, timezone_name: str) -> bool:
    """Return whether *when* is inside a weekly schedule.

    Canonical JSON:
      {"days":{"mon":[["08:00","18:00"]], ...}}

    Overnight windows are supported, e.g. 22:00 -> 06:00.
    An empty/missing schedule means always active.
    """
    if not schedule_json or not schedule_json.get("days"):
        return True
    try:
        local = when.astimezone(ZoneInfo(timezone_name or "Asia/Karachi"))
    except Exception:
        local = when.astimezone(ZoneInfo("Asia/Karachi"))
    key = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][local.weekday()]
    windows = (schedule_json.get("days") or {}).get(key) or []
    minute = local.hour * 60 + local.minute
    for raw in windows:
        if not isinstance(raw, (list, tuple)) or len(raw) != 2:
            continue
        try:
            start, end = _hm(raw[0]), _hm(raw[1])
        except Exception:
            continue
        if start <= end:
            if start <= minute < end:
                return True
        else:  # overnight window
            if minute >= start or minute < end:
                return True
    return False


def load_config(path: Path) -> dict:
    if not path.exists():
        return {"version": 0, "config": None}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("not an object")
        return data
    except Exception:
        return {"version": 0, "config": None}


def save_config(path: Path, version: int, config: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"version": int(version), "config": config}, indent=2),
                   encoding="utf-8")
    tmp.replace(path)


@dataclass
class Track:
    id: str
    label: str
    point: tuple
    first_seen: datetime
    last_seen: datetime


class CentroidTracker:
    """Small per-camera tracker: nearest centroid, same class, short TTL."""

    def __init__(self, max_distance=MATCH_DISTANCE, ttl=TRACK_TTL_SECONDS):
        self.max_distance = float(max_distance)
        self.ttl = float(ttl)
        self._tracks = {}
        self._counter = 0

    def update(self, channel: str, detections: list, frame_size, when: datetime):
        bucket = self._tracks.setdefault(str(channel), {})
        # Expire old tracks first.
        dead = [k for k, t in bucket.items()
                if (when - t.last_seen).total_seconds() > self.ttl]
        for k in dead:
            del bucket[k]

        observations = [(d.label, center(d.box, frame_size), d) for d in detections]
        unused = set(bucket)
        matched = []
        for label, pt, det in observations:
            best = None
            best_dist = self.max_distance
            for key in list(unused):
                tr = bucket[key]
                if tr.label != label:
                    continue
                dist = math.dist(pt, tr.point)
                if dist < best_dist:
                    best, best_dist = key, dist
            if best is None:
                self._counter += 1
                best = f"{channel}:{label}:{self._counter}"
                bucket[best] = Track(best, label, pt, when, when)
            else:
                tr = bucket[best]
                tr.point = pt
                tr.last_seen = when
                unused.discard(best)
            matched.append((bucket[best], det))
        return matched

    def active(self, channel: str, label: str | None = None):
        values = list(self._tracks.get(str(channel), {}).values())
        return [t for t in values if label is None or t.label == label]


class AnalyticsEngine:
    def __init__(self, log=print):
        self.log = log
        self.tracker = CentroidTracker()
        self.config = None
        self.schedules = {}
        self.cameras = {}
        self.state = {}      # (rule_id, track_id) -> rule-specific state
        self.occupancy = {}  # rule_id -> last emitted count

    def configure(self, config: dict | None):
        self.config = config or None
        self.schedules = {str(s["id"]): s for s in (config or {}).get("schedules", [])}
        self.cameras = {str(c["channel"]): c for c in (config or {}).get("cameras", [])}
        # Rule state from an old config must not leak into new geometry.
        self.state.clear()
        self.occupancy.clear()

    def sample_plan(self):
        """List (channel, minimum sampling seconds) for enabled configured cameras."""
        plan = []
        for ch, cam in self.cameras.items():
            rules = [r for r in cam.get("rules", []) if r.get("enabled", True)]
            if not rules:
                continue
            interval = min(max(0.5, float(r.get("sample_seconds") or 2.0)) for r in rules)
            plan.append((ch, interval))
        return plan

    def _schedule_allows(self, rule, when):
        sid = rule.get("schedule_id")
        if not sid:
            # An after-hours rule without a schedule cannot define "after hours".
            return rule.get("rule_type") != "schedule_activity"
        sch = self.schedules.get(str(sid))
        if not sch or not sch.get("enabled", True):
            return True
        inside = schedule_contains(sch.get("schedule") or {}, when,
                                   sch.get("timezone") or (self.config or {}).get("timezone") or "Asia/Karachi")
        mode = (rule.get("direction") or {}).get("schedule_mode")
        if rule.get("rule_type") == "schedule_activity":
            mode = mode or "outside"
        return (not inside) if mode == "outside" else inside

    @staticmethod
    def _event(rule, channel, track, event_type, when, direction=None,
               duration=None, metadata=None):
        raw = f"{rule['id']}|{track.id}|{event_type}|{iso(when)}|{direction or ''}"
        dedupe = hashlib.sha256(raw.encode()).hexdigest()
        return {
            "rule_id": str(rule["id"]),
            "channel": str(channel),
            "event_type": event_type,
            "object_class": track.label,
            "track_key": track.id,
            "direction": direction,
            "occurred_at": iso(when),
            "duration_seconds": round(float(duration), 2) if duration is not None else None,
            "dedupe_key": dedupe,
            "metadata": metadata or {},
        }

    def process(self, channel: str, detections: list, frame_size, when: datetime | None = None):
        when = when or datetime.now(timezone.utc)
        cam = self.cameras.get(str(channel))
        if not cam or not cam.get("analytics_enabled", True):
            return []
        matched = self.tracker.update(str(channel), detections or [], frame_size, when)
        emitted = []
        rules = [r for r in cam.get("rules", []) if r.get("enabled", True)]

        for rule in rules:
            allowed_classes = set(rule.get("object_classes") or [])
            rule_type = rule.get("rule_type")
            if rule_type == "health":
                continue
            for track, _det in matched:
                if allowed_classes and track.label not in allowed_classes:
                    continue
                key = (str(rule["id"]), track.id)
                st = self.state.setdefault(key, {})
                geom = rule.get("geometry") or {}

                if rule_type == "line_crossing":
                    pts = geom.get("points") or []
                    if len(pts) != 2:
                        continue
                    side = line_side(track.point, pts[0], pts[1])
                    if abs(side) <= LINE_EPSILON:
                        continue
                    prev = st.get("side")
                    st["side"] = side
                    if prev is None or prev * side >= 0:
                        continue
                    if not self._schedule_allows(rule, when):
                        continue
                    mapping = rule.get("direction") or {}
                    direction = (mapping.get("negative_to_positive", "in")
                                 if prev < 0 < side else
                                 mapping.get("positive_to_negative", "out"))
                    emitted.append(self._event(rule, channel, track,
                                               "line_crossing", when, direction))

                elif rule_type in ("zone_entry", "zone_dwell"):
                    poly = geom.get("points") or []
                    inside = point_in_polygon(track.point, poly)
                    was = st.get("inside")
                    st["inside"] = inside
                    if inside and not was:
                        st["entered_at"] = when
                        st["dwell_emitted"] = False
                        if rule_type == "zone_entry" and self._schedule_allows(rule, when):
                            emitted.append(self._event(rule, channel, track,
                                                       "zone_entry", when))
                    if not inside:
                        st.pop("entered_at", None)
                        st["dwell_emitted"] = False
                    elif rule_type == "zone_dwell" and st.get("entered_at") and not st.get("dwell_emitted"):
                        elapsed = (when - st["entered_at"]).total_seconds()
                        threshold = int(rule.get("dwell_seconds") or 60)
                        if elapsed >= threshold and self._schedule_allows(rule, when):
                            emitted.append(self._event(rule, channel, track,
                                                       "dwell_completed", when,
                                                       duration=elapsed))
                            st["dwell_emitted"] = True

                elif rule_type == "schedule_activity":
                    active = self._schedule_allows(rule, when)
                    if active and not st.get("schedule_emitted"):
                        emitted.append(self._event(rule, channel, track,
                                                   "schedule_activity", when))
                        st["schedule_emitted"] = True
                    elif not active:
                        st["schedule_emitted"] = False

            if rule_type == "occupancy":
                poly = (rule.get("geometry") or {}).get("points") or []
                count = sum(1 for tr, _ in matched
                            if (not allowed_classes or tr.label in allowed_classes)
                            and point_in_polygon(tr.point, poly))
                rid = str(rule["id"])
                if self.occupancy.get(rid) != count and self._schedule_allows(rule, when):
                    # Occupancy is a camera-level measurement, represented with a synthetic track.
                    synthetic = Track(f"{channel}:occupancy", "person", (0, 0), when, when)
                    emitted.append(self._event(rule, channel, synthetic,
                                               "occupancy", when,
                                               metadata={"count": count}))
                    self.occupancy[rid] = count

        return emitted
