#!/usr/bin/env python3
"""WatchLog people worker (People module, migration 0211). Runs on the WatchLog server.

Loop: take work from wl_people_worker_jobs —
  * enrolment photos: find the one clear face, store its template (wl_people_worker_save_photo);
  * camera views from sites with the People module on: find faces at least min_face_px wide, compare
    each with that tenant's enrolled people and today's visitors (people_logic.classify), and save the
    sightings (wl_people_worker_save_view), which also advances the site's cursor.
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


def log(msg: str) -> None:
    print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), msg, flush=True)


class Faces:
    def __init__(self) -> None:
        self.detector = cv2.FaceDetectorYN.create(DETECTOR, "", (320, 320), DETECT_SCORE, 0.3, 5000)
        self.recogniser = cv2.FaceRecognizerSF.create(RECOGNISER, "")

    def detect(self, img) -> np.ndarray:
        h, w = img.shape[:2]
        self.detector.setInputSize((w, h))
        _, faces = self.detector.detect(img)
        return faces if faces is not None else np.zeros((0, 15), dtype=np.float32)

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


def do_view(cur, faces: Faces, job: dict, site: people_logic.SiteTemplates) -> int:
    img = decode(job["image_b64"])
    rows = []
    if img is not None:
        min_px = int(job.get("min_face_px") or 40)
        for r in faces.detect(img):
            w, h = int(r[2]), int(r[3])
            if min(w, h) < min_px:
                continue
            emb = faces.embed(img, r)
            row = people_logic.classify(emb, site, float(job["match_threshold"]), float(job["possible_threshold"]))
            row.update({"face_box": [int(r[0]), int(r[1]), w, h], "face_px": min(w, h), "embedding": emb})
            rows.append(row)
    cur.execute("select wl_people_worker_save_view(%s,%s::jsonb)", (job["id"], json.dumps(rows)))
    return len(rows)


def run_once(conn, faces: Faces, cache: dict) -> bool:
    with conn.cursor() as cur:
        cur.execute("select wl_people_worker_jobs(10, 40)")
        jobs = cur.fetchone()[0] or {}
        for job in jobs.get("photos") or []:
            try:
                do_photo(cur, faces, job)
            except Exception as e:                                   # noqa: BLE001
                cur.execute("select wl_people_worker_save_photo(%s,'failed',%s,null)", (job["id"], type(e).__name__))
        seen = 0
        for job in jobs.get("views") or []:
            key = (job["tenant_id"], job["site_id"])
            entry = cache.get(key)
            if entry is None or time.monotonic() - entry[0] > TEMPLATE_TTL:
                cur.execute("select wl_people_worker_templates(%s,%s)", key)
                entry = (time.monotonic(), people_logic.SiteTemplates.from_rpc(cur.fetchone()[0] or {}))
                cache[key] = entry
            try:
                seen += do_view(cur, faces, job, entry[1])
            except Exception as e:                                   # noqa: BLE001
                log(f"view {job['id']}: {type(e).__name__}")
                cur.execute("select wl_people_worker_save_view(%s,'[]'::jsonb)", (job["id"],))
        did = bool(jobs.get("photos") or jobs.get("views"))
        if did:
            log(f"photos {len(jobs.get('photos') or [])}, views {len(jobs.get('views') or [])}, faces {seen}")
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
