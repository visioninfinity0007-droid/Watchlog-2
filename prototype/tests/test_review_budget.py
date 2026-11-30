"""Fair share of ChatGPT review views per site (review_budget, 19 Nov 2026)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "review_connector"))
import review_budget as rb  # noqa: E402


def test_small_site_keeps_four_per_camera():
    assert rb.hour_quota([10, 10, 3, 1, 0], 4, 48) == [4, 4, 3, 1, 0]


def test_big_site_is_capped_and_every_camera_seen():
    counts = [20] * 8 + [2] * 24          # 32 cameras, 8 busy
    q = rb.hour_quota(counts, 4, 48)
    assert sum(q) == 48
    assert all(x >= 1 for x in q)
    assert q[:8] == [3] * 8                 # busy cameras share what is left after one each
    assert q[8:] == [1] * 24


def test_budget_smaller_than_cameras_still_one_each():
    q = rb.hour_quota([5] * 60, 4, 48)
    assert q == [1] * 60


def test_moment_rank():
    assert rb.moment_rank({"detections": {"person": 2}}) == 0
    assert rb.moment_rank({"detections": {"tamper": 1, "motion": 3}}) == 0
    assert rb.moment_rank({"detections": {"motion": 5}}) == 1
    assert rb.moment_rank({"detections": {"recovered_activity": 1}}) == 2
    assert rb.moment_rank({"detections": {"recovered_snapshot": 1, "visual_sample": 2}}) == 2


def test_pick_moments_priority_then_newest_returned_oldest_first():
    ms = [
        {"started_at": "2026-11-16T15:17:06+00:00", "detections": {"recovered_activity": 1}},
        {"started_at": "2026-11-19T07:10:00+00:00", "detections": {"motion": 1}},
        {"started_at": "2026-11-19T07:20:00.5+00:00", "detections": {"motion": 1}},
        {"started_at": "2026-11-19T07:05:00+00:00", "detections": {"person": 1}},
    ]
    got = rb.pick_moments(ms, 2)
    assert [m["started_at"] for m in got] == ["2026-11-19T07:05:00+00:00", "2026-11-19T07:20:00.5+00:00"]


def test_site_moments_shrinks_with_more_sites():
    assert rb.site_moments(1, 4, 12, 120) == 12
    assert rb.site_moments(3, 4, 12, 120) == 10
    assert rb.site_moments(6, 4, 12, 120) == 5
    assert rb.site_moments(20, 4, 12, 120) == rb.MIN_SITE_MOMENTS


def test_evidence_available_beats_unreviewable_moment():
    empty = {"started_at": "2026-11-19T07:20:00Z", "detections": {"person": 1}, "frames": []}
    usable = {"started_at": "2026-11-19T07:10:00Z", "detections": {"motion": 1}, "frames": [123]}
    assert rb.pick_moments([empty, usable], 1) == [usable]
    assert rb.pick_moments([empty], 1) == [empty]


def test_site_moments_respects_requested_maximum_even_below_floor():
    for sites in (1, 3, 20):
        for asked in (0, 1, 2, 3):
            assert rb.site_moments(sites, 4, asked, 120) == asked
