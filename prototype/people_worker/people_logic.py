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


# ---------------------------------------------------------------------------------------------
# Follow the visit (0218). Small or turned faces ("glimpses") are never named one by one. The worker
# groups faces on the SAME camera into visits: consecutive faces at nearly the same place in the view,
# in the same clothes, no more than FOLLOW_LINK_MINUTES apart. A visit is then named as a whole:
#   * "followed" — it contains a named sighting (a clear face or an owner-confirmed one): every
#     glimpse in it takes that name;
#   * "visit"    — no named sighting, but at least VISIT_MIN_FACES glimpses whose AVERAGED face matches
#     one enrolled person at the site's match level and points to nobody else at the possible level.
# A visit holding two different names is left alone.
# ---------------------------------------------------------------------------------------------
FOLLOW_LINK_MINUTES = 15        # longest gap between two faces of one visit
FOLLOW_PLACE_FACES = 1.5        # how far the face may move between faces, in face widths (+ FOLLOW_PLACE_PX)
FOLLOW_PLACE_PX = 15
FOLLOW_CLOTHES_MAX = 0.35       # Bhattacharyya distance between clothing colour signatures
VISIT_MIN_FACES = 3
GLIMPSE_MIN_PX = 16
GLIMPSE_MIN_SCORE = 0.75


@dataclass
class Seen:
    """A face on one camera at one moment. person_id is set for named sightings."""
    id: object
    camera_id: str
    t: float                     # seconds (epoch)
    box: tuple[int, int, int, int]
    clothes: list[float] | None
    embedding: list[float] | None = None
    person_id: str | None = None


def clothes_distance(a, b) -> float:
    """Bhattacharyya distance of two colour histograms: 0 = same, 1 = nothing alike (or missing)."""
    if not a or not b or len(a) != len(b):
        return 1.0
    sa, sb = sum(a), sum(b)
    if sa <= 0 or sb <= 0:
        return 1.0
    bc = sum(math.sqrt(max(x, 0.0) / sa * max(y, 0.0) / sb) for x, y in zip(a, b))
    return math.sqrt(max(0.0, 1.0 - bc))


def same_place(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    ax, ay = a[0] + a[2] / 2, a[1] + a[3] / 2
    bx, by = b[0] + b[2] / 2, b[1] + b[3] / 2
    reach = FOLLOW_PLACE_FACES * max(a[2], a[3], b[2], b[3]) + FOLLOW_PLACE_PX
    return math.hypot(ax - bx, ay - by) <= reach


def links(a: Seen, b: Seen) -> bool:
    return (a.camera_id == b.camera_id and abs(a.t - b.t) <= FOLLOW_LINK_MINUTES * 60
            and same_place(a.box, b.box) and clothes_distance(a.clothes, b.clothes) <= FOLLOW_CLOTHES_MAX)


def visits(faces: list[Seen]) -> list[list[Seen]]:
    """Group faces into visits: each face joins the visit whose latest face it links to (closest in
    time); otherwise it starts a new visit. Faces are taken in time order."""
    out: list[list[Seen]] = []
    for f in sorted(faces, key=lambda x: x.t):
        best, gap = None, None
        for v in out:
            last = v[-1]
            if links(last, f) and (gap is None or f.t - last.t < gap):
                best, gap = v, f.t - last.t
        if best is None:
            out.append([f])
        else:
            best.append(f)
    return out


def mean_embedding(faces: list[Seen]) -> list[float] | None:
    embs = [f.embedding for f in faces if f.embedding]
    if not embs:
        return None
    return normalise([sum(col) / len(embs) for col in zip(*embs)])


def name_visits(named: list[Seen], glimpses: list[Seen], people: dict[str, list[list[float]]],
                match_threshold: float, possible_threshold: float) -> list[dict]:
    """[{"glimpse_id", "person_id", "basis": "followed"|"visit", "anchor_id", "similarity"}] for the
    glimpses this decides; everything else stays unnamed."""
    out: list[dict] = []
    for v in visits(list(named) + list(glimpses)):
        gl = [f for f in v if f.person_id is None]
        if not gl:
            continue
        owners = {f.person_id for f in v if f.person_id}
        if len(owners) > 1:
            continue
        if owners:
            pid = owners.pop()
            for g in gl:
                anchor = min((f for f in v if f.person_id), key=lambda f: abs(f.t - g.t))
                _, sim = best_match(g.embedding, {pid: people.get(pid, [])}) if g.embedding else (None, 0.0)
                out.append({"glimpse_id": g.id, "person_id": pid, "basis": "followed",
                            "anchor_id": anchor.id, "similarity": round(max(sim, 0.0), 4)})
            continue
        if len(gl) < VISIT_MIN_FACES:
            continue
        avg = mean_embedding(gl)
        if avg is None:
            continue
        pid, score = best_match(avg, people)
        if pid is None or score < match_threshold:
            continue
        other, other_score = best_match(avg, {k: t for k, t in people.items() if k != pid})
        if other is not None and other_score >= possible_threshold:
            continue
        for g in gl:
            out.append({"glimpse_id": g.id, "person_id": pid, "basis": "visit", "anchor_id": None,
                        "similarity": round(score, 4)})
    return out
