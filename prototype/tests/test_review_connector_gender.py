#!/usr/bin/env python3
"""Hourly review room counts carry men/women estimates safely (10 Nov 2026). Pure Python: the helpers are
loaded from the connector source without importing its server dependencies."""
from __future__ import annotations

import ast
import sys
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "review_connector" / "server.py").read_text(encoding="utf-8")


def _load():
    tree = ast.parse(SRC)
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ("_count", "_room")]
    ns: dict = {}
    exec(compile(ast.Module(body=keep, type_ignores=[]), "server_helpers", "exec"), ns)
    return ns["_room"]


def test_men_and_women_are_kept_and_capped():
    room = _load()
    assert room({"camera": "Reception (ch 1)", "people_max": 8, "people_avg": 5, "men": 6, "women": 2}) == \
        {"camera": "Reception (ch 1)", "people_max": 8, "people_avg": 5, "men": 6, "women": 2}
    assert room({"camera": "A", "people_max": 3, "people_avg": 2, "men": 5, "women": 4})["men"] == 3, "never more than counted"
    assert room({"camera": "A", "people_max": 3, "people_avg": 2, "men": 2, "women": 4})["women"] == 1
    assert "men" not in room({"camera": "A", "people_max": 3, "people_avg": 2}), "unknown stays out"
    assert "men" not in room({"camera": "A", "people_max": 3, "people_avg": 2, "men": True, "women": "x"})
    assert room({"camera": "A", "people_max": 2, "people_avg": 1, "men": -1, "women": 1}) == \
        {"camera": "A", "people_max": 2, "people_avg": 1, "men": 0, "women": 1}


def test_the_review_tool_asks_for_counts_only():
    assert "men and women: of the people_max people in that busiest still" in SRC
    assert "never describe or name a person by gender" in SRC


if __name__ == "__main__":
    test_men_and_women_are_kept_and_capped()
    test_the_review_tool_asks_for_counts_only()
    print("review connector gender tests: PASS")
    sys.exit(0)
