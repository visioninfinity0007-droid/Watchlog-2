#!/usr/bin/env python3
"""WatchLog people worker (People module, migration 0211). Runs on the WatchLog server.

Loop: take work from wl_people_worker_jobs —
  * enrolment photos: find the one clear face, store its template (wl_people_worker_save_photo);
  * camera views from sites with the People module on: find faces at least min_face_px wide, compare
    each with that tenant's enrolled people and today's visitors (people_logic.classify), and save the
    sightings (wl_people_worker_save_view), which also advances the site's cursor.
  * follow the visit (0218): small or turned faces are saved as glimpses, never named one by one;
    after each view the worker groups that camera's faces into visits and names the glimpses that
    continue a named stay or whose averaged face matches one person (people_logic.name_visits).
Face detection: OpenCV YuNet (MIT); face templates: OpenCV SFace (Apache-2.0); CPU only.
It talks to the database only through the wl_people_worker_* functions (as service_role) and never
identifies anyone across tenants: templates are loaded per tenant and site.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import time

import cv2
import numpy as np
import psycopg

import people_logic

DATABASE_URL = os.environ["DATABASE_URL"]
MODELS = os.environ.get("PEOPLE_MODELS", "/app/models")
DETECTOR = os.path.join(MODELS, "face_detection_yunet_2023mar.onnx")
RECOGNISER = os.path.join(MODELS, "face_recognition_sface_2021dec.onnx")
DETECT_SCORE = float(os.environ.get("PEOPLE_DETECT_SCORE", "0.85"))
IDLE_SECONDS = float(os.environ.get("PEOPLE_IDLE_SECONDS", "5"))
TEMPLATE_TTL = 60.0
GLIMPSES = os.environ.get("PEOPLE_GLIMPSES", "1") != "0"   # follow the visit (0218)
VISIT_HOURS = 3


def log(msg: str) -> None:
    print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), msg, flush=True)


class Faces:
    def __init__(self) -> None:
        self.detector = cv2.FaceDetectorYN.create(DETECTOR, "", (320, 320), DETECT_SCORE, 0.3, 5000)
        self.weak = cv2.FaceDetectorYN.create(DETECTOR, "", (320, 320), people_logic.GLIMPSE_MIN_SCORE, 0.3, 5000)
        self.recogniser = cv2.FaceRecognizerSF.create(RECOGNISER, "")

    def detect(self, img) -> np.ndarray:
        h, w = img.shape[:2]
        self.detector.setInputSize((w, h))
        _, faces = self.detector.detect(img)
        return faces if faces is not None else np.zeros((0, 15), dtype=np.float32)

    def detect_small(self, img):
        """Faces at a lower confidence, on the view enlarged 2x when it is small. Returns
        (faces, scale, image searched); face boxes are in the searched image's pixels."""
        scale = 2.0 if img.shape[1] <= 1000 else 1.0
        big = img if scale == 1.0 else cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        h, w = big.shape[:2]
        self.weak.setInputSize((w, h))
        _, faces = self.weak.detect(big)
        return (faces if faces is not None else np.zeros((0, 15), dtype=np.float32)), scale, big

    def embed(self, img, face_row) -> list[float]:
        aligned = self.recogniser.alignCrop(img, face_row)
        feat = self.recogniser.feature(aligned)
        return people_logic.normalise(feat.flatten().tolist())


def decode(b64: str):
    data = np.frombuffer(base64.b64decode(b64), dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def do_photo(cur, faces: Faces, job: dict) -> None:
    img = decode(job["image_b64"])
    if img is None:
        cur.execute("select wl_people_worker_save_photo(%s,'failed','not a readable image',null)", (job["id"],))
        return
    scale = people_logic.enrolment_scale(img.shape[1], img.shape[0])
    if scale < 1.0:
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    found = faces.detect(img)
    boxes = [(int(r[0]), int(r[1]), int(r[2]), int(r[3]), float(r[14])) for r in found]
    verdict, idx = people_logic.pick_enrolment_face(boxes)
    if verdict != "ok":
        cur.execute("select wl_people_worker_save_photo(%s,%s,null,null)", (job["id"], verdict))
        return
    emb = faces.embed(img, found[idx])
    cur.execute("select wl_people_worker_save_photo(%s,'enrolled',null,%s::real[])", (job["id"], emb))


def clothes_signature(img, box) -> list[float] | None:
    """Colour signature (HSV 8x3x3 bins, sums to 1) of the clothing just below a face."""
    x, y, bw, bh = box
    H, W = img.shape[:2]
    x0, x1 = max(0, int(x - 0.6 * bw)), min(W, int(x + 1.6 * bw))
    y0, y1 = max(0, int(y + 1.3 * bh)), min(H, int(y + 3.5 * bh))
    if (x1 - x0) * (y1 - y0) < 200:
        return None
    hsv = cv2.cvtColor(img[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1, 2], None, [8, 3, 3], [0, 180, 0, 256, 0, 256]).flatten()
    s = float(hist.sum())
    return [round(float(v) / s, 5) for v in hist] if s > 0 else None


def overlaps(a, b) -> bool:
    ax1, ay1, bx1, by1 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    iw, ih = max(0, min(ax1, bx1) - max(a[0], b[0])), max(0, min(ay1, by1) - max(a[1], b[1]))
    inter = iw * ih
    return inter > 0.3 * float(a[2] * a[3] + b[2] * b[3] - inter)


def do_view(cur, faces: Faces, job: dict, site: people_logic.SiteTemplates) -> tuple[int, int]:
    """Save a view's faces: clear faces as sightings, small/turned ones as glimpses (0218).
    Returns (clear faces, glimpses)."""
    img = decode(job["image_b64"])
    rows, clear_boxes, glimpses = [], [], 0
    if img is not None:
        min_px = int(job.get("min_face_px") or 40)
        for r in faces.detect(img):
            w, h = int(r[2]), int(r[3])
            if min(w, h) < min_px:
                continue
            box = [int(r[0]), int(r[1]), w, h]
            emb = faces.embed(img, r)
            row = people_logic.classify(emb, site, float(job["match_threshold"]), float(job["possible_threshold"]))
            row.update({"face_box": box, "face_px": min(w, h), "embedding": emb,
                        "clothes": clothes_signature(img, box), "det_score": round(float(r[14]), 3)})
            rows.append(row)
            clear_boxes.append(box)
        if GLIMPSES and job.get("camera_id") and site.people:
            small, scale, big = faces.detect_small(img)
            for r in small:
                box = [int(v / scale) for v in r[:4]]
                if min(box[2], box[3]) < people_logic.GLIMPSE_MIN_PX or any(overlaps(box, c) for c in clear_boxes):
                    continue
                rows.append({"status": "glimpse", "face_box": box, "face_px": min(box[2], box[3]),
                             "det_score": round(float(r[14]), 3), "embedding": faces.embed(big, r),
                             "clothes": clothes_signature(img, box)})
                glimpses += 1
    cur.execute("select wl_people_worker_save_view(%s,%s::jsonb)", (job["id"], json.dumps(rows)))
    return len(rows) - glimpses, glimpses


def do_visits(cur, job: dict, site: people_logic.SiteTemplates) -> int:
    """Group this camera's faces around the view into visits and name the glimpses the rules allow
    (people_logic.name_visits). Returns how many glimpses were named."""
    cur.execute("select wl_people_worker_visit_window(%s,%s,%s)", (job["camera_id"], job["captured_at"], VISIT_HOURS))
    win = cur.fetchone()[0] or {}
    if not win.get("glimpses"):
        return 0
    cam = str(job["camera_id"])
    named = []
    for s in win.get("named") or []:
        clothes = s.get("clothes")
        if not clothes and s.get("snapshot_id"):           # named before 0218, or confirmed by hand
            cur.execute("select wl_people_worker_view_image(%s)", (s["snapshot_id"],))
            b64 = cur.fetchone()[0]
            view = decode(b64) if b64 else None
            clothes = clothes_signature(view, s["face_box"]) if view is not None else None
            if clothes:
                cur.execute("select wl_people_worker_set_clothes(%s,%s::real[])", (s["id"], clothes))
        named.append(people_logic.Seen(id=s["id"], camera_id=cam, t=float(s["t"]), box=tuple(s["face_box"]),
                                       clothes=clothes, embedding=s.get("embedding"), person_id=str(s["person_id"])))
    glimpses = [people_logic.Seen(id=g["id"], camera_id=cam, t=float(g["t"]), box=tuple(g["face_box"]),
                                  clothes=g.get("clothes"), embedding=g.get("embedding"))
                for g in win["glimpses"]]
    items = people_logic.name_visits(named, glimpses, site.people,
                                     float(job["match_threshold"]), float(job["possible_threshold"]))
    if not items:
        return 0
    cur.execute("select wl_people_worker_save_visits(%s::jsonb)", (json.dumps(items),))
    return cur.fetchone()[0] or 0


def run_once(conn, faces: Faces, cache: dict) -> bool:
    with conn.cursor() as cur:
        cur.execute("select wl_people_worker_jobs(10, 40)")
        jobs = cur.fetchone()[0] or {}
        for job in jobs.get("photos") or []:
            try:
                do_photo(cur, faces, job)
            except Exception as e:                                   # noqa: BLE001
                cur.execute("select wl_people_worker_save_photo(%s,'failed',%s,null)", (job["id"], type(e).__name__))
        seen = glimpsed = followed = 0
        for job in jobs.get("views") or []:
            key = (job["tenant_id"], job["site_id"])
            entry = cache.get(key)
            if entry is None or time.monotonic() - entry[0] > TEMPLATE_TTL:
                cur.execute("select wl_people_worker_templates(%s,%s)", key)
                entry = (time.monotonic(), people_logic.SiteTemplates.from_rpc(cur.fetchone()[0] or {}))
                cache[key] = entry
            try:
                clear, small = do_view(cur, faces, job, entry[1])
            except Exception as e:                                   # noqa: BLE001
                log(f"view {job['id']}: {type(e).__name__}")
                cur.execute("select wl_people_worker_save_view(%s,'[]'::jsonb)", (job["id"],))
                continue
            seen += clear
            glimpsed += small
            if small or clear:
                try:
                    followed += do_visits(cur, job, entry[1])
                except Exception as e:                               # noqa: BLE001
                    log(f"visits {job['id']}: {type(e).__name__}")
        did = bool(jobs.get("photos") or jobs.get("views"))
        if did:
            log(f"photos {len(jobs.get('photos') or [])}, views {len(jobs.get('views') or [])}, faces {seen}, "
                f"glimpses {glimpsed}, named by visit {followed}")
        return did


def main() -> int:
    faces = Faces()
    cache: dict = {}
    log("people worker started")
    while True:
        try:
            with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
                conn.execute("set role service_role")
                while True:
                    if not run_once(conn, faces, cache):
                        time.sleep(IDLE_SECONDS)
        except psycopg.OperationalError as e:
            log(f"database unavailable: {type(e).__name__}")
            time.sleep(15)


if __name__ == "__main__":
    sys.exit(main())
