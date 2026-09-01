#!/usr/bin/env python3
"""Deterministic tests for WatchLog Analytics Studio local rule engine."""

from __future__ import annotations

import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "agent"))

import analytics  # noqa: E402


class D:
    def __init__(self, label, x, y, w=20, h=20):
        self.label = label
        self.box = (x - w // 2, y - h // 2, x + w // 2, y + h // 2)


SITE = {
    "site_id": "site-1",
    "site_type": "warehouse_logistics",
    "timezone": "Asia/Karachi",
    "version": 2,
    "schedules": [{
        "id": "business",
        "name": "Business hours",
        "timezone": "Asia/Karachi",
        "enabled": True,
        "schedule": {"days": {
            "mon": [["08:00", "18:00"]], "tue": [["08:00", "18:00"]],
            "wed": [["08:00", "18:00"]], "thu": [["08:00", "18:00"]],
            "fri": [["08:00", "18:00"]], "sat": [], "sun": []
        }}
    }],
    "cameras": [{
        "id": "cam-1", "channel": "1", "name": "Main Gate",
        "purpose": "main_gate", "analytics_enabled": True,
        "rules": []
    }]
}


def configured(*rules):
    cfg = {**SITE, "cameras": [{**SITE["cameras"][0], "rules": list(rules)}]}
    e = analytics.AnalyticsEngine(log=lambda _m: None)
    e.configure(cfg)
    return e


class GeometryTests(unittest.TestCase):
    def test_polygon(self):
        poly = [[.2, .2], [.8, .2], [.8, .8], [.2, .8]]
        self.assertTrue(analytics.point_in_polygon((.5, .5), poly))
        self.assertFalse(analytics.point_in_polygon((.9, .5), poly))

    def test_schedule(self):
        schedule = SITE["schedules"][0]["schedule"]
        # Monday 09:00 PKT = 04:00 UTC.
        inside = datetime(2026, 8, 31, 4, 0, tzinfo=timezone.utc)
        outside = datetime(2026, 8, 31, 20, 0, tzinfo=timezone.utc)
        self.assertTrue(analytics.schedule_contains(schedule, inside, "Asia/Karachi"))
        self.assertFalse(analytics.schedule_contains(schedule, outside, "Asia/Karachi"))


class RuleTests(unittest.TestCase):
    def test_line_crossing_direction_and_no_double_count(self):
        rule = {
            "id": "r-line", "name": "Visitor Flow", "rule_type": "line_crossing",
            "object_classes": ["person"], "enabled": True, "sample_seconds": 1,
            "geometry": {"type": "line", "points": [[.5, .1], [.5, .9]]},
            "direction": {"positive_to_negative": "in", "negative_to_positive": "out"},
            "schedule_id": None
        }
        eng = configured(rule)
        t = datetime(2026, 8, 31, 5, 0, tzinfo=timezone.utc)
        # Same track moves from left to right across vertical line.
        self.assertEqual([], eng.process("1", [D("person", 200, 500)], (1000, 1000), t))
        events = eng.process("1", [D("person", 550, 500)], (1000, 1000), t + timedelta(seconds=1))
        self.assertEqual(1, len(events))
        self.assertEqual("line_crossing", events[0]["event_type"])
        self.assertIn(events[0]["direction"], ("in", "out"))
        # Staying on the same side does not recount.
        self.assertEqual([], eng.process("1", [D("person", 600, 500)], (1000, 1000), t + timedelta(seconds=2)))

    def test_zone_entry(self):
        rule = {
            "id": "r-zone", "name": "Restricted area", "rule_type": "zone_entry",
            "object_classes": ["person"], "enabled": True, "sample_seconds": 1,
            "geometry": {"type": "polygon", "points": [[.4,.4],[.8,.4],[.8,.8],[.4,.8]]},
            "direction": {}, "schedule_id": None
        }
        eng = configured(rule)
        t = datetime.now(timezone.utc)
        eng.process("1", [D("person", 200, 500)], (1000, 1000), t)
        ev = eng.process("1", [D("person", 500, 500)], (1000, 1000), t + timedelta(seconds=1))
        self.assertEqual(1, len(ev))
        self.assertEqual("zone_entry", ev[0]["event_type"])

    def test_dwell_once(self):
        rule = {
            "id": "r-dwell", "name": "Dwell", "rule_type": "zone_dwell",
            "object_classes": ["person"], "enabled": True, "sample_seconds": 1,
            "geometry": {"type": "polygon", "points": [[.1,.1],[.9,.1],[.9,.9],[.1,.9]]},
            "direction": {}, "schedule_id": None, "dwell_seconds": 5
        }
        eng = configured(rule)
        t = datetime.now(timezone.utc)
        eng.process("1", [D("person", 500, 500)], (1000,1000), t)
        self.assertEqual([], eng.process("1", [D("person", 510, 500)], (1000,1000), t+timedelta(seconds=4)))
        ev = eng.process("1", [D("person", 520, 500)], (1000,1000), t+timedelta(seconds=6))
        self.assertEqual(1, len(ev))
        self.assertEqual("dwell_completed", ev[0]["event_type"])
        self.assertGreaterEqual(ev[0]["duration_seconds"], 5)
        self.assertEqual([], eng.process("1", [D("person", 530, 500)], (1000,1000), t+timedelta(seconds=7)))

    def test_after_hours_schedule(self):
        rule = {
            "id": "r-after", "name": "After hours", "rule_type": "schedule_activity",
            "object_classes": ["person"], "enabled": True, "sample_seconds": 1,
            "geometry": {}, "direction": {"schedule_mode": "outside"},
            "schedule_id": "business"
        }
        eng = configured(rule)
        # Monday 21:00 PKT.
        t = datetime(2026, 8, 31, 16, 0, tzinfo=timezone.utc)
        ev = eng.process("1", [D("person", 500,500)], (1000,1000), t)
        self.assertEqual(1, len(ev))
        self.assertEqual("schedule_activity", ev[0]["event_type"])
        # Same local track is emitted once, not every sampled frame.
        self.assertEqual([], eng.process("1", [D("person",510,500)], (1000,1000), t+timedelta(seconds=1)))

    def test_class_filter(self):
        rule = {
            "id": "r-vehicle", "name": "Vehicle Flow", "rule_type": "line_crossing",
            "object_classes": ["car","motorcycle"], "enabled": True, "sample_seconds": 1,
            "geometry": {"type": "line", "points": [[.5,.1],[.5,.9]]},
            "direction": {}, "schedule_id": None
        }
        eng = configured(rule)
        t = datetime.now(timezone.utc)
        eng.process("1", [D("person",200,500)], (1000,1000), t)
        self.assertEqual([], eng.process("1", [D("person",600,500)], (1000,1000), t+timedelta(seconds=1)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
