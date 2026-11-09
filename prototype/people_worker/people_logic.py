"""People worker decisions (People module, migration 0211) — pure Python, no OpenCV, unit-tested.

A face template is SFace's 128 numbers, L2-normalised; two faces are compared by cosine similarity.
Per site: similarity >= match_threshold -> "match" (named), >= possible_threshold -> "possible"
(the owner confirms), otherwise "visitor" — matched to today's anonymous visitors so each visitor is
counted once a day.
"""
from __future__ import annotations

import math
import uuid
from dataclasses import dataclass, field

VISITOR_SAME_THRESHOLD = 0.42


def normalise(vec) -> list[float]:
    v = [float(x) for x in vec]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v] if n > 0 else v


def cosine(a, b) -> float:
    return float(sum(x * y for x, y in zip(a, b)))


@dataclass
class SiteTemplates:
    """One site's enrolled people (person_id -> templates) and today's visitors (key -> templates)."""
    people: dict[str, list[list[float]]] = field(default_factory=dict)
    visitors: dict[str, list[list[float]]] = field(default_factory=dict)

    @classmethod
    def from_rpc(cls, payload: dict) -> "SiteTemplates":
        st = cls()
        for row in payload.get("people") or []:
            st.people.setdefault(str(row["person_id"]), []).append(normalise(row["embedding"]))
        for row in payload.get("visitors") or []:
            st.visitors.setdefault(str(row["visitor_key"]), []).append(normalise(row["embedding"]))
        return st


def best_match(embedding, groups: dict[str, list[list[float]]]) -> tuple[str | None, float]:
    best_key, best = None, -1.0
    for key, templates in groups.items():
        for t in templates:
            s = cosine(embedding, t)
            if s > best:
                best_key, best = key, s
    return best_key, best


def classify(embedding, site: SiteTemplates, match_threshold: float, possible_threshold: float,
             new_key=lambda: "v-" + uuid.uuid4().hex[:12]) -> dict:
    """The sighting row for one face (embedding already normalised). Updates today's visitors in place."""
    person, score = best_match(embedding, site.people)
    if person is not None and score >= match_threshold:
        return {"status": "match", "person_id": person, "similarity": round(score, 4)}
    if person is not None and score >= possible_threshold:
        return {"status": "possible", "person_id": person, "similarity": round(score, 4)}
    key, vscore = best_match(embedding, site.visitors)
    if key is not None and vscore >= VISITOR_SAME_THRESHOLD:
        return {"status": "visitor", "visitor_key": key, "similarity": round(max(score, 0.0), 4), "new_visitor": False}
    key = new_key()
    site.visitors.setdefault(key, []).append(embedding)
    return {"status": "visitor", "visitor_key": key, "similarity": round(max(score, 0.0), 4), "new_visitor": True}


ENROL_MAX_SIDE = 640


def enrolment_scale(width: int, height: int, max_side: int = ENROL_MAX_SIDE) -> float:
    """How much to shrink an enrolment photo before looking for the face (1.0 = leave it).

    The face detector is trained on modest face sizes: a phone close-up whose face fills
    ~450 px scored 0.79 and was refused as "no face", the same photo at 640 px scored 0.94.
    """
    longest = max(int(width), int(height))
    return 1.0 if longest <= max_side else max_side / longest


def pick_enrolment_face(faces: list[tuple[int, int, int, int, float]], min_face_px: int = 40) -> tuple[str, int | None]:
    """For an enrolment photo: ('ok', index) for one clear face, else ('no_face'|'many_faces'|'too_small', None).
    faces: (x, y, w, h, score). Several faces are fine when one is at least twice as large as the next."""
    if not faces:
        return "no_face", None
    order = sorted(range(len(faces)), key=lambda i: faces[i][2] * faces[i][3], reverse=True)
    first = faces[order[0]]
    if len(faces) > 1:
        second = faces[order[1]]
        if first[2] * first[3] < 2 * second[2] * second[3]:
            return "many_faces", None
    if min(first[2], first[3]) < min_face_px:
        return "too_small", None
    return "ok", order[0]
