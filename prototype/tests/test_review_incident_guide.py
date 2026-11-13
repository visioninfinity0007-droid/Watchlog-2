#!/usr/bin/env python3
"""The review looks for serious incidents at every site (general incident set, 5 Nov 2026).

WatchLog's own systems only remove noise and choose which camera views are reviewed; the review
(ChatGPT through the WatchLog Review connector) makes the final call. Proves:
- the governed incident set names the serious incidents and their attention level;
- it is compiled into the connector's rules and served by get_rules with every site's rules;
- the event and hourly review tools point the reviewer at it;
- a site's security profile reaches its brief (Al-Khalid: armed guards on duty are normal work);
- Al-Khalid's brief no longer tells the reviewer its camera names are unconfirmed (fixed in October).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
GUIDE = yaml.safe_load((ROOT / "ai-harness/core/review-incidents.yaml").read_text(encoding="utf-8"))
RULES = json.loads((ROOT / "prototype/review_connector/harness_rules.generated.json").read_text(encoding="utf-8"))
SERVER = (ROOT / "prototype/review_connector/server.py").read_text(encoding="utf-8")
HIGH = {"weapon_threat", "fight", "break_in", "fire_smoke", "person_down", "restricted_after_hours"}
MEDIUM = {"after_hours_presence", "restricted_area_entry", "goods_carried_out", "crowd_or_confrontation",
          "door_left_open", "camera_covered_or_moved"}


def ids(level):
    return {i["id"] for i in GUIDE["levels"][level]["incidents"]}


def test_serious_incidents_are_high_and_the_rest_medium():
    assert HIGH <= ids("high"), ids("high")
    assert MEDIUM <= ids("medium"), ids("medium")
    assert not (ids("high") & ids("medium"))
    text = json.dumps(GUIDE).lower()
    assert "never call it theft" in text and "appeared to" in text and "never name anyone from how they look" in text and "30 minutes after closing" in text


def test_the_connector_serves_the_guide_with_every_sites_rules():
    guide = RULES.get("incident_guide") or ""
    for phrase in ("HIGH - Check now", "MEDIUM - Check today", "weapon threat: a gun or knife pointed at someone",
                   "fight:", "break in:", "fire smoke:", "person down:", "restricted after hours:"):
        assert phrase in guide, phrase
    assert '"incident_guide": RULES.get("incident_guide")' in SERVER, "get_rules must return the incident guide"
    check = subprocess.run([sys.executable, str(ROOT / "prototype/scripts/compile_harness_brief.py"), "--check"],
                           capture_output=True, text=True)
    assert check.returncode == 0, check.stdout + check.stderr


def test_the_review_tools_point_at_the_guide():
    for tool in ("async def get_pending_events", "async def save_event_review", "async def save_hour_review"):
        body = SERVER[SERVER.index(tool):]
        doc = body[:body.index('"""', body.index('"""') + 3)]
        assert "incident guide" in doc, tool
    assert "a gun or knife pointed at someone" in SERVER and "armed guards carrying guns are not an incident" in SERVER


def test_owner_text_example_uses_recorder_terms():
    banned = re.compile(r"\b(pictures?|images?|photos?|photographs?|stills|snapshots?|screenshots?|chatgpt|openai|gpt|model)\b", re.I)
    for rule in GUIDE["rules"]:
        if "Title format" in rule:
            assert not banned.search(rule), rule


def test_al_khalid_brief_has_its_security_profile_and_no_stale_camera_caveat():
    brief = next(b["brief"] for b in RULES["tenant_briefs"] if b["tenantName"] == "Al-Khalid Security Services")
    assert "Security profile: armed guards on duty" in brief
    assert "Armory Room (ch6)" in brief and "is normal work, not an incident" in brief
    assert "Anyone in the Armory Room outside working hours is high." in brief
    assert "ch6 Armory Room (the armory)" in brief
    for stale in ("not yet confirmed", "recorder label", "provisional", "Camera evidence caveat",
                  "needs physical view reconfirmation", "report opening and after-hours activity as unknown"):
        assert stale not in brief, stale


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
        print(f"  PASS  {fn.__name__}")
    print(f"\n{len(fns)}/{len(fns)} passed")
