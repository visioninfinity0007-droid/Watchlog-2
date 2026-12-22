"""Mixed evidence batches must retain usable authorized frames."""
import ast
import asyncio
import base64
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "review_connector" / "server.py").read_text(encoding="utf-8")

def load(name, call, **context):
    node = next(n for n in ast.parse(SRC).body if isinstance(n, ast.AsyncFunctionDef) and n.name == name)
    node.decorator_list = []
    ns = {"_call": call, "base64": base64, "Image": lambda **kw: kw}
    from types import SimpleNamespace
    ns["os"] = SimpleNamespace(getenv=lambda key: None)
    ns.update(context)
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

def test_hikvision_nul_padding_after_end_marker_is_usable():
    # Live HASCO (Hikvision DS-7608NI-Q1) views end with FFD9 followed by 1-4 NUL bytes (28 Nov 2026);
    # the strict check marked all six offered views unavailable.
    padded = base64.b64encode(bytes.fromhex("ffd8ffd9000000")).decode()
    async def call(sql, eid):
        if eid == 9:
            return {"event_id": 9, "image_b64": base64.b64encode(bytes.fromhex("ffd8ff00")).decode()}
        return {"event_id": eid, "camera": "Reception", "channel": "2",
                "captured_at": "2026-11-28T09:32:32Z", "image_b64": padded}
    results = asyncio.run(load("get_stills", call)([8, 9]))
    assert "event_id 8 | status: available" in results[0]
    assert results[1]["data"] == bytes.fromhex("ffd8ffd9")
    assert results[2] == "event_id 9 | status: unavailable"   # truncated JPEG still refused


def test_daily_read_does_not_fetch_named_staff():
    calls = []
    async def call(sql, *args):
        calls.append(sql)
        return {"staff_recognised": [{"name": "Test"}]} if "wl_review_day_v2(" in sql else {}
    result = asyncio.run(load("get_day", call)("test-site", "2026-11-27"))
    assert "staff_recognised" not in result
    assert not any("wl_review_day_staff" in q for q in calls)


def test_daily_projection_excludes_legacy_narratives_and_demographics():
    async def call(sql, *args):
        if "wl_review_day_v2(" not in sql:
            return {}
        return {"hourly_reviews": [
            {"hour_start": "legacy", "summary": "Synthetic Identity", "review": {"occupancy": [{"men": 4, "name": "Synthetic Identity"}]}},
            {"hour_start": "governed", "summary": "Four people visible.", "review": {"review_status": "partial", "occupancy": [{"camera_id": "a", "people_max": 4, "people_avg": 3, "sample_count": 2, "men": 3, "name": "Synthetic Identity"}]}}
        ]}
    result = asyncio.run(load("get_day", call)("site", "2026-11-27"))
    legacy, governed = result["hourly_reviews"]
    assert legacy["review"] is None and legacy["summary"] is None
    assert governed["review"]["occupancy"] == [{"camera_id": "a", "people_max": 4, "people_avg": 3, "sample_count": 2}]
    assert "Synthetic Identity" not in str(result)


def test_hour_sampling_separates_same_channel_and_name_on_two_recorders():
    from collections import defaultdict
    class Budget:
        SITE_HOUR_VIEWS = 48
        @staticmethod
        def hour_quota(counts, n):
            return [n] * len(counts)
    async def call(sql, *args):
        if "wl_review_hour(" in sql:
            return {"hour_start":args[1], "hour_end":"2026-11-28T07:00:00Z", "stills": [{"event_id": 1, "camera_id": "a", "camera": "Camera 01", "channel": "1", "captured_at": "2026-11-28T06:00:00Z", "capture_source": "periodic"}, {"event_id": 2, "camera_id": "b", "camera": "Camera 01", "channel": "1", "captured_at": "2026-11-28T06:01:00Z", "capture_source": "periodic"}]}
        if "wl_review_event_context(" in sql:
            return {"recent_moments": [], "notes": []}
        return []
    node = next(n for n in ast.parse(SRC).body if isinstance(n, ast.AsyncFunctionDef) and n.name == "get_hour")
    node.decorator_list = []
    async def intervals(site, start, end):
        assert (site, start, end) == ("site", "2026-11-28T06:00:00Z", "2026-11-28T07:00:00Z")
        return []
    ns = {"_call": call, "defaultdict": defaultdict, "review_budget": Budget,
          "_review_views": lambda site: None, "get_intervals": intervals}
    exec(compile(ast.Module(body=[node], type_ignores=[]), "hour_test", "exec"), ns)
    result = asyncio.run(ns["get_hour"]("site", "2026-11-28T06:00:00Z", 1))
    assert {c["camera_id"] for c in result["cameras"]} == {"a", "b"}
    assert result["total_stills"] == 2


def test_reviewer_brief_excludes_named_seating_history():
    node = next(n for n in ast.parse(SRC).body if isinstance(n, ast.FunctionDef) and n.name == "_brief")
    ns = {"RULES": {"tenant_briefs": [{"tenantName": "Tenant", "siteName": "Site", "brief": "Camera mapping: entry\nWho sits where (historical):\n- Synthetic Identity sits here\nSecurity profile: normal operations\n- Security rule: no inference"}]}}
    exec(compile(ast.Module(body=[node], type_ignores=[]), "brief_test", "exec"), ns)
    brief = ns["_brief"]("Tenant", "Site")
    assert "Synthetic Identity" not in brief
    assert "Security profile: normal operations" in brief and "Security rule: no inference" in brief

def test_queue_responses_distinguish_empty_success_and_invalid_data():
    import pytest
    for name, key, args in (("list_request_queue", "sites", ()), ("list_requests", "requests", ("site",)), ("list_event_queue", "sites", ())):
        tree = ast.parse(SRC)
        helper = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_queue_result")
        node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == name)
        node.decorator_list = []
        for payload in ([], [{"id": "one"}], None, {}, ["malformed"]):
            async def call(sql, *params):
                return payload
            ns = {"_call": call}
            exec(compile(ast.Module(body=[helper, node], type_ignores=[]), "queue_test", "exec"), ns)
            if isinstance(payload, list) and all(isinstance(row, dict) for row in payload):
                assert asyncio.run(ns[name](*args)) == {"ok": True, key: payload, "count": len(payload)}
            else:
                with pytest.raises(ValueError, match="queue status unknown"):
                    asyncio.run(ns[name](*args))


def test_pending_events_rejects_unknown_queue_and_malformed_moments():
    import pytest
    class Budget:
        @staticmethod
        def site_moments(*args):
            return 1

        @staticmethod
        def pick_moments(offered, limit):
            return offered[:limit]

    tree = ast.parse(SRC)
    helper = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_queue_result")
    node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "get_pending_events")
    node.decorator_list = []
    for waiting, pending in ((None, {}), ({}, {}), (["bad"], {}), ([], None),
                             ([], {}), ([], {"moments": None}), ([], {"moments": ["bad"]})):
        async def call(sql, *args):
            return waiting if "event_sites" in sql else pending
        ns = {"_call": call, "review_budget": Budget}
        exec(compile(ast.Module(body=[helper, node], type_ignores=[]), "queue_test", "exec"), ns)
        with pytest.raises(ValueError, match="queue status unknown"):
            asyncio.run(ns["get_pending_events"]("site"))

    async def empty_call(sql, *args):
        if "event_sites" in sql:
            return []
        if "pending_events" in sql:
            return {"moments": [], "pending_moments": 0}
        return {}
    ns = {"_call": empty_call, "review_budget": Budget}
    exec(compile(ast.Module(body=[helper, node], type_ignores=[]), "queue_test", "exec"), ns)
    result = asyncio.run(ns["get_pending_events"]("site"))
    assert result["moments"] == [] and result["left_for_later"] == 0


def test_strict_daily_compile_does_not_attach_current_hour_or_closing_context():
    for basis in ("frozen_business_measurements_only", "unqualified_frozen_report"):
        calls = []
        async def call(sql, *args):
            calls.append(sql)
            assert "wl_review_day_v2(" in sql
            return {"status": "partial", "hours_reviewed": 1, "qualified_hours": 0,
                    "hourly_reviews_basis": basis,
                    "hourly_reviews": [{"summary": "Independent legacy review"}],
                    "closing_check": {"note": "Unfrozen context"},
                    "report": {"business_measurements": {"measurements": []}}}
        result = asyncio.run(load("get_day", call)("site", "2026-12-07"))
        assert result["hourly_reviews"] == []
        assert result["closing_check"] is None
        assert result["status"] == "partial" and result["qualified_hours"] == 0
        assert len(calls) == 1
        assert result["report"]["business_measurements"]["measurements"] == []


def test_legacy_closing_context_is_explicitly_not_frozen():
    async def call(sql, *args):
        if "wl_review_day_v2(" in sql:
            return {"hourly_reviews_basis": "current_saved_hours_not_frozen", "hourly_reviews": []}
        return {"note": "Saved observation"}
    result = asyncio.run(load("get_day", call)("site", "2026-12-07"))
    assert result["closing_check_basis"] == "current_saved_observations_not_frozen"
    assert result["closing_check"] == {"note": "Saved observation"}


def test_pipeline_diagnostic_calls_only_read_only_scoped_rpc():
    calls=[]
    async def call(sql,*args):
        calls.append((sql,args))
        return {"status":"available","saved_report":{"status":"missing"}}
    result=asyncio.run(load("get_pipeline_diagnostic",call)("site","2026-12-07"))
    assert calls==[("select public.wl_review_pipeline_diagnostic(%s::uuid,%s::date)",("site","2026-12-07"))]
    assert result["saved_report"]["status"]=="missing"


def test_selected_stills_reject_unlisted_expired_and_future_views():
    from datetime import datetime, timezone, timedelta
    from types import SimpleNamespace
    now = datetime.now(timezone.utc)
    async def call(sql, *args):
        if "wl_review_hour(" in sql:
            return {"site_id":"factory","stills":[{"event_id":i,"camera_id":"other" if i==2 else "selected"} for i in range(1,5)]}
        eid = args[0]
        at = now - timedelta(hours={1:1,2:1,3:49,4:-1}[eid])
        return {"site_id":"factory","event_id":eid,"captured_at":at.isoformat(),"image_b64":"/9j/2Q=="}
    get = load("get_stills", call, os=SimpleNamespace(getenv=lambda key:"configured"),
               _review_views=lambda site: {"selected"} if site=="factory" else set())
    results = asyncio.run(get([1,2,3,4]))
    assert len(results)==5 and "status: available" in results[0]
    assert results[2:] == [f"event_id {i} | status: unavailable" for i in (2,3,4)]
