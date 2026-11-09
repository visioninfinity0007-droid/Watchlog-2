#!/usr/bin/env python3
"""People worker decisions (People module, 0211): match / possible / visitor, daily visitor counting,
and choosing the face in an enrolment photo. Pure Python, no OpenCV."""
from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "people_worker"))

import people_logic as pl  # noqa: E402


def vec(seed: int, noise: float = 0.0, base: int | None = None):
    """A unit vector; with base, the base vector plus a little of another (a near face)."""
    v = [math.sin(seed * (i + 1)) for i in range(128)]
    if base is not None:
        b = [math.sin(base * (i + 1)) for i in range(128)]
        v = [bi + noise * vi for bi, vi in zip(b, v)]
    return pl.normalise(v)


def at_similarity(base_seed: int, other_seed: int, cos: float):
    """A unit vector whose cosine similarity to vec(base_seed) is exactly cos."""
    b = vec(base_seed)
    o = vec(other_seed)
    d = pl.cosine(o, b)
    orth = pl.normalise([oi - d * bi for oi, bi in zip(o, b)])
    k = math.sqrt(1 - cos * cos)
    return [cos * bi + k * oi for bi, oi in zip(b, orth)]


def site_with(person_seed: int):
    return pl.SiteTemplates.from_rpc({"people": [{"person_id": "ahmed", "embedding": vec(person_seed)}], "visitors": []})


def test_same_face_is_a_match_a_near_face_possible_a_stranger_a_visitor():
    site = site_with(3)
    assert pl.classify(vec(0, 0.2, base=3), site, 0.42, 0.33)["status"] == "match"
    near = at_similarity(3, 5, 0.38)
    assert abs(pl.cosine(near, vec(3)) - 0.38) < 1e-9
    r = pl.classify(near, site, 0.42, 0.33)
    assert r["status"] == "possible" and r["person_id"] == "ahmed"
    r = pl.classify(at_similarity(3, 11, 0.2), site, 0.42, 0.33)
    assert r["status"] == "visitor" and r["new_visitor"] is True


def test_a_visitor_is_counted_once_a_day():
    site = site_with(3)
    keys = iter(["v-1", "v-2"])
    first = pl.classify(vec(11), site, 0.42, 0.33, new_key=lambda: next(keys))
    again = pl.classify(vec(0, 0.2, base=11), site, 0.42, 0.33, new_key=lambda: next(keys))
    other = pl.classify(vec(17), site, 0.42, 0.33, new_key=lambda: next(keys))
    assert (first["visitor_key"], first["new_visitor"]) == ("v-1", True)
    assert (again["visitor_key"], again["new_visitor"]) == ("v-1", False)
    assert other["visitor_key"] == "v-2"


def test_todays_visitors_come_from_the_database_too():
    site = pl.SiteTemplates.from_rpc({"people": [], "visitors": [{"visitor_key": "v-9", "embedding": vec(11)}]})
    r = pl.classify(vec(0, 0.2, base=11), site, 0.42, 0.33)
    assert r == {"status": "visitor", "visitor_key": "v-9", "similarity": 0.0, "new_visitor": False}


def test_enrolment_photo_needs_one_clear_face():
    assert pl.pick_enrolment_face([]) == ("no_face", None)
    assert pl.pick_enrolment_face([(0, 0, 100, 100, 0.9), (200, 0, 90, 90, 0.9)]) == ("many_faces", None)
    assert pl.pick_enrolment_face([(0, 0, 30, 30, 0.9)]) == ("too_small", None)
    assert pl.pick_enrolment_face([(0, 0, 40, 40, 0.9), (0, 0, 160, 160, 0.95)]) == ("ok", 1)


def test_big_enrolment_photos_are_shrunk_before_face_detection():
    assert pl.enrolment_scale(960, 1280) == 0.5            # phone portrait close-up
    assert pl.enrolment_scale(4000, 3000) == 0.16
    assert pl.enrolment_scale(640, 480) == 1.0             # already small: untouched
    assert pl.enrolment_scale(300, 400) == 1.0
    src = (Path(__file__).resolve().parents[1] / "people_worker" / "people_worker.py").read_text(encoding="utf-8")
    photo = src[src.index("def do_photo("):src.index("def do_view(")]
    assert "enrolment_scale(" in photo and "cv2.resize(" in photo
    assert photo.index("cv2.resize(") < photo.index("faces.detect(")


def test_worker_only_uses_the_worker_functions():
    src = (Path(__file__).resolve().parents[1] / "people_worker" / "people_worker.py").read_text(encoding="utf-8")
    calls = {w for w in __import__("re").findall(r"select (wl_\w+)\(", src)}
    assert calls == {"wl_people_worker_jobs", "wl_people_worker_save_photo", "wl_people_worker_save_view",
                     "wl_people_worker_templates", "wl_people_worker_visit_window", "wl_people_worker_view_image",
                     "wl_people_worker_set_clothes", "wl_people_worker_save_visits"}, calls
    assert 'set role service_role' in src


# --- follow the visit (0218) -------------------------------------------------------------------
NAVY = [0.0] * 72
NAVY[10] = 1.0
TEAL = [0.0] * 72
TEAL[30] = 1.0
SEAT = (760, 45, 22, 26)


def seen(i, minute, box=SEAT, clothes=NAVY, emb=None, person=None, cam="cam-2"):
    return pl.Seen(id=i, camera_id=cam, t=minute * 60.0, box=box, clothes=clothes, embedding=emb, person_id=person)


PEOPLE = {"haris": [vec(3)], "bilal": [vec(7)]}


def test_clothes_and_place_rules():
    assert pl.clothes_distance(NAVY, NAVY) == 0.0
    assert pl.clothes_distance(NAVY, TEAL) == 1.0
    assert pl.clothes_distance(NAVY, None) == 1.0
    assert pl.same_place(SEAT, (770, 50, 22, 26))
    assert not pl.same_place(SEAT, (480, 65, 41, 45))


def test_a_named_face_names_the_rest_of_that_stay():
    named = [seen(1, 0, person="haris")]
    gl = [seen(10, 1, emb=at_similarity(3, 11, 0.25)), seen(11, 3, emb=at_similarity(3, 12, 0.10)),
          seen(12, 10, emb=at_similarity(3, 13, 0.30))]
    out = pl.name_visits(named, gl, PEOPLE, 0.42, 0.33)
    assert sorted(o["glimpse_id"] for o in out) == [10, 11, 12]
    assert all(o["person_id"] == "haris" and o["basis"] == "followed" and o["anchor_id"] == 1 for o in out)


def test_followed_needs_same_camera_place_clothes_and_time():
    named = [seen(1, 0, person="haris")]
    gl = [seen(20, 2, cam="cam-4"),                         # other camera
          seen(21, 2, box=(480, 65, 41, 45)),               # other place in the view
          seen(22, 2, clothes=TEAL),                        # other clothes
          seen(23, 40)]                                     # too long after (no link within 15 min)
    assert pl.name_visits(named, gl, PEOPLE, 0.42, 0.33) == []


def test_a_stay_with_two_names_is_left_alone():
    named = [seen(1, 0, person="haris"), seen(2, 4, person="bilal")]
    assert pl.name_visits(named, [seen(30, 2), seen(31, 6)], PEOPLE, 0.42, 0.33) == []


def test_small_faces_together_name_a_stay_when_their_average_matches():
    # each face alone is below the match level; their average is well above it
    gl = [seen(40 + k, k * 2, emb=at_similarity(3, 20 + k, 0.36)) for k in range(4)]
    assert all(pl.cosine(g.embedding, vec(3)) < 0.42 for g in gl)
    out = pl.name_visits([], gl, PEOPLE, 0.42, 0.33)
    assert len(out) == 4 and {o["person_id"] for o in out} == {"haris"} and {o["basis"] for o in out} == {"visit"}
    assert out[0]["similarity"] >= 0.42


def test_a_stay_is_not_named_from_too_few_faces_or_a_weak_average():
    two = [seen(50, 0, emb=at_similarity(3, 21, 0.6)), seen(51, 2, emb=at_similarity(3, 22, 0.6))]
    assert pl.name_visits([], two, PEOPLE, 0.42, 0.33) == []                  # fewer than VISIT_MIN_FACES
    weak = [seen(60 + k, k * 2, emb=at_similarity(3, 30 + k, 0.12)) for k in range(5)]
    assert pl.name_visits([], weak, PEOPLE, 0.42, 0.33) == []                 # average below match level


def test_a_stay_whose_faces_also_look_like_someone_else_is_not_named():
    both = pl.normalise([a + b for a, b in zip(vec(3), vec(7))])               # half Haris, half Bilal
    gl = [seen(70 + k, k * 2, emb=both) for k in range(4)]
    assert pl.name_visits([], gl, PEOPLE, 0.42, 0.33) == []
