"""Mixed evidence batches must retain usable authorized frames."""
import ast
import asyncio
import base64
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "review_connector" / "server.py").read_text(encoding="utf-8")

def load(name, call):
    node = next(n for n in ast.parse(SRC).body if isinstance(n, ast.AsyncFunctionDef) and n.name == name)
    node.decorator_list = []
    ns = {"_call": call, "base64": base64, "Image": lambda **kw: kw}
    exec(compile(ast.Module(body=[node], type_ignores=[]), "review_test", "exec"), ns)
    return ns[name]

def test_mixed_batch_keeps_success_and_redacts_errors():
    async def call(sql, eid):
        if eid == 1:
            raise RuntimeError("private database details")
        if eid == 2:
            return {"event_id": 2, "image_b64": "invalid!"}
        return {"event_id": eid, "camera": "Reception", "channel": "1",
                "captured_at": "2026-11-28T04:00:00Z", "image_b64": "/9j/\n2Q=="}
    results = asyncio.run(load("get_stills", call)([1, 2, 3]))
    assert results[0] == "event_id 1 | status: unavailable"
    assert results[1] == "event_id 2 | status: unavailable"
    assert "event_id 3 | status: available" in results[2]
    assert results[3]["data"] == bytes.fromhex("ffd8ffd9")

def test_daily_read_does_not_fetch_named_staff():
    calls = []
    async def call(sql, *args):
        calls.append(sql)
        return {"staff_recognised": [{"name": "Test"}]} if "wl_review_day_v2(" in sql else {}
    result = asyncio.run(load("get_day", call)("test-site", "2026-11-27"))
    assert "staff_recognised" not in result
    assert not any("wl_review_day_staff" in q for q in calls)
