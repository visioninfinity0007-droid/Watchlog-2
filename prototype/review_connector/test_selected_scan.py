import unittest
from datetime import timedelta
from selected_scan import instant, inventory


class Selection(unittest.TestCase):
    def setUp(self):
        self.t = instant("2026-01-01T03:00:00Z")
        self.now = self.t + timedelta(hours=2)
        self.f = dict(camera_id="a", event_id=12, captured_at=self.t.isoformat())
        self.h = dict(site_id="site", hour_start=self.t.isoformat(), stills=[self.f])
        self.q = [dict(interval_start=(self.t+timedelta(minutes=n)).isoformat(),
                       status="missing") for n in (0, 15, 30, 45)]
        self.obs = dict(camera_id="a", event_ids=[12], sample_count=1)
        self.q[0].update(status="partial", reviewed_at=self.now.isoformat(), observations=[self.obs])

    def run_scan(self, allowed=("a",)):
        return inventory("site", self.t, allowed, self.h, self.q, self.now)

    def test_selected_only(self):
        self.assertEqual(len(self.run_scan()), 1)
        self.assertFalse(self.run_scan(("other",)))
        with self.assertRaises(ValueError):
            self.run_scan(())

    def test_clock(self):
        for age in (64, 2881, -10):
            self.now = self.t + timedelta(minutes=age)
            with self.assertRaises(ValueError):
                self.run_scan()

    def test_scope(self):
        for attr, key, val in [(self.h,"site_id","foreign"),(self.f,"camera_id","b"),
                               (self.f,"captured_at",self.q[1]["interval_start"]),
                               (self.obs,"event_ids",[55]), (self.obs,"sample_count",2)]:
            original = attr[key]
            attr[key] = val
            with self.assertRaises(ValueError):
                self.run_scan()
            attr[key] = original

    def test_unknown_is_not_zero(self):
        self.q[0]["status"] = "unavailable"
        self.assertEqual(self.run_scan(), [])

    def test_duplicate(self):
        self.q.append(self.q[0])
        with self.assertRaises(ValueError):
            self.run_scan()


if __name__ == "__main__":
    unittest.main()
