"""How many camera views each site gets from one ChatGPT review run (19 Nov 2026).

A ChatGPT run can only open so many camera views. Eden College (32 cameras) asked for 128 views an hour
from the hourly review alone and left the event review 500 detections behind, so every site now gets a
fair share and, inside it, the moments that matter come first:

  * hourly review: at most SITE_HOUR_VIEWS per site, at least one per camera with views, the rest to the
    busiest cameras (never more than the per-camera number asked for);
  * event review: people, vehicles, crossings, intrusions and camera tampering before plain motion, and
    re-sent catch-up views from a past outage last; newest first inside each group; each site's moment
    count shrinks when more sites are waiting in the same run.
"""
from __future__ import annotations

import os
from datetime import datetime

SITE_HOUR_VIEWS = int(os.environ.get("REVIEW_SITE_HOUR_VIEWS", "48"))
RUN_EVENT_VIEWS = int(os.environ.get("REVIEW_RUN_EVENT_VIEWS", "120"))
MIN_SITE_MOMENTS = 4

_FIRST = ("person", "human", "face", "vehicle", "car", "line", "crossing", "intrusion", "region", "tamper",
          "loiter", "fire", "smoke")
_LAST = ("recovered", "visual_sample", "periodic")


def hour_quota(counts: list[int], per_camera: int, budget: int = SITE_HOUR_VIEWS) -> list[int]:
    """Views to sample per camera (same order as counts). Each camera with views gets one, then the
    rest of the budget goes one at a time to the camera with the most views not yet sampled."""
    per_camera = max(1, int(per_camera))
    quota = [1 if c > 0 else 0 for c in counts]
    left = max(0, int(budget) - sum(quota))
    while left > 0:
        best, best_rest = -1, 0
        for i, c in enumerate(counts):
            rest = min(c, per_camera) - quota[i]
            if rest > 0 and c - quota[i] > best_rest:
                best, best_rest = i, c - quota[i]
        if best < 0:
            break
        quota[best] += 1
        left -= 1
    return quota


def moment_rank(moment: dict) -> int:
    """0: people, vehicles, crossings, intrusion, tampering; 1: motion and other alerts; 2: catch-up views."""
    kinds = [str(k).lower() for k in (moment.get("detections") or {})]
    if any(any(f in k for f in _FIRST) for k in kinds):
        return 0
    if kinds and all(any(x in k for x in _LAST) for k in kinds):
        return 2
    return 1


def pick_moments(moments: list[dict], limit: int) -> list[dict]:
    """Prefer moments with evidence, then rank and recency; return selected moments oldest first."""
    ranked = sorted(moments, key=lambda m: (not bool(m.get("frames")), moment_rank(m), _neg_time(m.get("started_at"))))
    chosen = ranked[: max(0, int(limit))]
    return sorted(chosen, key=lambda m: -_neg_time(m.get("started_at")))


def site_moments(sites_waiting: int, frames_per_moment: int, asked: int, budget: int = RUN_EVENT_VIEWS) -> int:
    """Moments one site may take in a run when `sites_waiting` sites share the run's views."""
    share = budget // max(1, int(sites_waiting)) // max(1, int(frames_per_moment))
    # The fairness floor must never override the caller's requested maximum.
    return min(max(0, int(asked)), max(MIN_SITE_MOMENTS, share))


def _neg_time(value) -> float:
    """Minus the moment's time in seconds, so newer moments sort first; unreadable times go last."""
    try:
        return -datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return float("inf")
