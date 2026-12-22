"""Local anonymous cross-check of saved, scoped quarters. Never writes review receipts.
Run export inside the connector, pipe privately to detect in the people worker.
Do not log the intermediate stream or send it to an external provider.
"""
import asyncio
import base64
from datetime import datetime, timedelta, timezone
import json
import sys
from uuid import UUID


def instant(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("UTC offset required")
    return t.astimezone(timezone.utc)


def recent(t, now):
    return now - timedelta(hours=48) <= t < now


def inventory(site, start, allowed, hour, quarters, now):
    if (not allowed or hour["site_id"] != site or instant(hour["hour_start"]) != start
            or start.minute or start.second or start.microsecond or not recent(start, now)
            or start + timedelta(minutes=65) > now):
        raise ValueError("Out of scope or unsettled")
    lookup = {}
    for f in hour["stills"]:
        if f["camera_id"] not in allowed:
            continue
        if f["event_id"] in lookup:
            raise ValueError("Duplicate reference")
        lookup[f["event_id"]] = f
    slots = {start + timedelta(minutes=i) for i in (0, 15, 30, 45)}
    seen = set()
    groups = []
    for q in quarters:
        when = instant(q["interval_start"])
        if when not in slots:
            raise ValueError("Conflicting interval")
        slots.remove(when)
        if not q.get("reviewed_at") or q["status"] not in ("complete", "partial"):
            continue
        cameras = set()
        for o in q["observations"]:
            camera, ids = o["camera_id"], o["event_ids"]
            if camera not in allowed:
                continue
            if camera in cameras or not 1 <= len(ids) <= 2 or len(ids) != o["sample_count"]:
                raise ValueError("Invalid sample")
            cameras.add(camera)
            for eid in ids:
                f = lookup.get(eid)
                if not f or eid in seen or f["camera_id"] != camera or not (
                        when <= instant(f["captured_at"]) < when + timedelta(minutes=15)):
                    raise ValueError("Evidence mismatch")
                seen.add(eid)
            groups.append((when, o, [lookup[k] for k in ids]))
    if slots:
        raise ValueError("Missing inventory")
    return groups


async def export(site, value):
    if sys.stdout.isatty():
        raise ValueError("Use the private scanner pipe")
    import server as s
    site, start = str(UUID(site)), instant(value)
    now = lambda: datetime.now(timezone.utc)
    allowed = s._review_views(site)
    if not allowed or not recent(start, now()) or start + timedelta(minutes=65) > now():
        raise ValueError("Explicit selection and recent settled hour required")
    hour = await s._call("select public.wl_review_hour(%s::uuid,%s::timestamptz)", site, value)
    quarters = await s.get_intervals(site, value, (start + timedelta(hours=1)).isoformat())
    for when, o, frames in inventory(site, start, allowed, hour, quarters, now()):
        encoded = []
        for f in frames:
            if not recent(start, now()) or s._review_views(site) != allowed:
                raise ValueError("Review selection expired")
            item = await s._call("select public.wl_review_still(%s)", f["event_id"])
            if (item["site_id"] != site or item["event_id"] != f["event_id"]
                    or instant(item["captured_at"]) != instant(f["captured_at"])
                    or item["channel"] != f["channel"]):
                raise ValueError("Image mismatch")
            encoded.append(item["image_b64"])
        print(json.dumps([when.isoformat(), frames[0]["channel"], o["people_max"],
                          o["people_avg"], encoded]), flush=True)


def detect():
    import cv2
    import numpy as np
    from people_worker import Persons
    cv2.setNumThreads(1)
    detector = Persons()
    for line in sys.stdin:
        at, channel, peak, avg, encoded = json.loads(line)
        counts = []
        for b in encoded:
            if not recent(instant(at), datetime.now(timezone.utc)):
                raise ValueError("Expired interval")
            raw = base64.b64decode("".join(b.split()), validate=True).rstrip(b"\x00")
            if not raw.startswith(b"\xff\xd8") or not raw.endswith(b"\xff\xd9"):
                raise ValueError("Invalid image")
            img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
            if img is None:
                raise ValueError("Image unavailable")
            counts.append(len(detector.detect(img)))
        # Zero detections are not proof of an empty room.
        same = max(counts) == peak and abs(sum(counts) / len(counts) - avg) < 0.001
        print(json.dumps(dict(interval=at, channel=channel, reviewed_peak=peak,
                              reviewed_average=avg, detections=counts,
                              check="consistent" if same and min(counts) > 0 else "manual_check")))


if __name__ == "__main__":
    if sys.argv[1:] == ["detect"]:
        detect()
    elif len(sys.argv) == 4 and sys.argv[1] == "export":
        asyncio.run(export(*sys.argv[2:]))
    else:
        raise SystemExit("export SITE UTC_HOUR | detect")
