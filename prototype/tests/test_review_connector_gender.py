#!/usr/bin/env python3
"""Hourly review room counts exclude identities and demographic estimates. Pure Python: the helpers are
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


def test_demographic_fields_are_never_kept():
    room = _load()
    assert room({"camera": "Reception (ch 1)", "people_max": 8, "people_avg": 5, "men": 6, "women": 2, "name": "Synthetic Identity"}) == {"camera": "Reception (ch 1)", "people_max": 8, "people_avg": 5}
    assert room({"camera": "A", "people_max": 0, "people_avg": 0}) == {"camera": "A", "people_max": 0, "people_avg": 0}


def test_the_review_tool_asks_for_counts_only():
    assert "Never identify or name anyone or estimate demographics from appearance." in SRC
    assert "men and women: of the people_max" not in SRC


if __name__ == "__main__":
    test_demographic_fields_are_never_kept()
    test_the_review_tool_asks_for_counts_only()
    print("review connector gender tests: PASS")
    sys.exit(0)
