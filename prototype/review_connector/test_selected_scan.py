import unittest
from datetime import timedelta
from selected_scan import instant, inventory
import asyncio
import hashlib


class Selection(unittest.TestCase):
    def setUp(self):
        self.t = instant("2026-01-01T03:00:00Z")
        self.now = self.t + timedelta(hours=2)
        self.f = dict(camera_id="a", event_id=12, captured_at=self.t.isoformat())
        self.h = dict(site_id="site", hour_start=self.t.isoformat(), stills=[self.f])
        self.q = [dict(interval_start=(self.t+timedelta(minutes=n)).isoformat(),
                       status="missing") for n in (0, 15, 30, 45)]
        self.obs = dict(camera_id="a", event_ids=[12], sample_count=1)
        self.q[0].update(status="partial", reviewed_at=self.now.isoformat(), observations=[self.obs])

    def run_scan(self, allowed=("a",)):
        return inventory("site", self.t, allowed, self.h, self.q, self.now)

    def test_selected_only(self):
        self.assertEqual(len(self.run_scan()), 1)
        self.assertFalse(self.run_scan(("other",)))
        with self.assertRaises(ValueError):
            self.run_scan(())

    def test_clock(self):
        for age in (64, 2881, -10):
            self.now = self.t + timedelta(minutes=age)
            with self.assertRaises(ValueError):
                self.run_scan()

    def test_scope(self):
        for attr, key, val in [(self.h,"site_id","foreign"),(self.f,"camera_id","b"),
                               (self.f,"captured_at",self.q[1]["interval_start"]),
                               (self.obs,"event_ids",[55]), (self.obs,"sample_count",2)]:
            original = attr[key]
            attr[key] = val
            with self.assertRaises(ValueError):
                self.run_scan()
            attr[key] = original

    def test_unknown_is_not_zero(self):
        self.q[0]["status"] = "unavailable"
        self.assertEqual(self.run_scan(), [])

    def test_duplicate(self):
        self.q.append(self.q[0])
        with self.assertRaises(ValueError):
            self.run_scan()


class ReviewScope(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Exercise the pure helpers without loading the authenticated MCP service.
        import ast
        from pathlib import Path
        module = ast.parse(Path(__file__).with_name("server.py").read_text())
        names = {"_review_recovery","_expired_quarters","_late_hours","_write_checked_hour","_confirmed_quarter", "_wl36_utc", "_trace_review", "_selection_counts", "_scoped_quarter", "_review_manifest_scope"}
        module.body = [n for n in module.body if isinstance(n, (ast.FunctionDef,ast.AsyncFunctionDef)) and n.name in names]
        cls.helpers = {"hashlib": hashlib}
        exec(compile(module, "server.py", "exec"), cls.helpers)

    def test_review_stage_privacy(self):
        async def save_interval(site_id, claim_token):
            if not claim_token:
                raise ValueError("private-failure")
            return {"ok": True, "claim_token": claim_token}
        save = self.helpers["_trace_review"](save_interval)
        with self.assertLogs("watchlog.review", level="INFO") as log:
            receipt = asyncio.run(save("private-site","private-token"))
            self.assertEqual(receipt["claim_token"],"private-token")
            with self.assertRaises(ValueError):
                asyncio.run(save(site_id="private-site",claim_token=None))
        output = str(log.output)
        self.assertNotIn("private-", output)
        self.assertIn("outcome=saved", output)
        self.assertIn("outcome=failed", output)

    def test_confirmed_quarter(self):
        confirm=self.helpers["_confirmed_quarter"]
        t="2026-01-01T03:00:00Z"
        receipt=dict(site_id="s",interval_start=t,status="partial")
        obs=[dict(camera_id="a",sample_count=1)]
        row=dict(interval_start="2026-01-01T03:00:00+00:00",reviewed_at=t,status="partial",observations=obs)
        self.assertTrue(confirm(receipt,"s",t,obs,[row]))
        for rows in ([],[row,row],[dict(row,status="pending")],[dict(row,observations=[])],
                     [dict(row,reviewed_at=None)],[dict(row,interval_start="2026-01-01T03:15:00Z")]):
            self.assertFalse(confirm(receipt,"s",t,obs,rows))
        self.assertFalse(confirm(receipt,"other",t,obs,[row]))
        self.assertTrue(confirm(dict(receipt,status="unavailable"),"s",t,[],
                                [dict(row,status="unavailable",observations=[])]))

    def test_recovery_hints(self):
        expired=self.helpers["_expired_quarters"]
        end=instant("2026-01-01T10:00:00Z")
        r=dict(interval_start="2026-01-01T05:15:00Z",status="pending",attempts=1,available_references=2,expired_selected=True)
        self.assertEqual(expired([r,r],end,end),["2026-01-01T05:15:00.000Z"])
        for edit in [dict(interval_start="2026-01-01T09:00:00Z"),dict(interval_start="2025-12-29T18:45:00Z"),dict(expired_selected=False),
                     dict(interval_start="2026-01-01T06:01:00Z"),dict(status="partial"),dict(status="complete"),
                     dict(status="missing"),dict(available_references=0),dict(attempts=3)]:
            self.assertFalse(expired([dict(r,**edit)],end,end))

    def test_previous_day_recovery(self):
        from unittest.mock import patch, AsyncMock
        end=instant("2026-01-01T10:00:00Z")
        row=dict(interval_start="2025-12-31T05:15:00Z",status="pending",attempts=2,available_references=1)
        self.assertFalse(self.helpers["_expired_quarters"]([row],end,end))
        lookup=AsyncMock(return_value=[dict(row,expired_selected=True)])
        with patch.dict(self.helpers,_clock_writer=lambda s:s=="a",_review_views=lambda s:["one"],get_recoverable_intervals=lookup):
            recover=self.helpers["_review_recovery"]
            self.assertEqual(asyncio.run(recover("other",end,end)),{})
            result=asyncio.run(recover("a",end,end))
            lookup.assert_awaited_once_with("a",2)
            self.assertEqual(result["expired_claims_utc"],["2025-12-31T05:15:00.000Z"])
            self.assertIn("claim_interval",result["recovery_guidance"])
            lookup.side_effect=RuntimeError()
            self.assertEqual(asyncio.run(recover("a",end,end)),{"recovery_status":"unavailable"})

    def test_late_recovery_window(self):
        late=self.helpers["_late_hours"]
        end=instant("2026-01-01T10:30:00Z")
        r=dict(interval_start="2026-01-01T05:30:00Z",reviewed_at="2026-01-01T10:22:00Z",status="partial",business_date="2026-01-01")
        self.assertEqual(late([r,r],end),["2026-01-01T05:00:00.000Z"])
        for change in [dict(status="pending"),dict(status="unavailable"),dict(reviewed_at=None),
                       dict(business_date="2025-12-31"),dict(interval_start="2026-01-01T09:00:00Z"),
                       dict(reviewed_at="2026-01-01T09:44:59Z")]:
            self.assertEqual(late([dict(r,**change)],end),[])
        rows=[dict(r,interval_start=f"2026-01-01T0{h}:00:00Z") for h in range(3,7)]
        self.assertEqual(len(late(rows,end)),2)

    def test_exact_late_hour(self):
        from unittest.mock import AsyncMock
        h="2026-01-01T05:00:00.000Z"
        data=dict(ok=True,tenant_id="t",site_id="s",hour_start=h,source_hash="a"*32,saved_intervals=4)
        save=AsyncMock(return_value=dict(data,id=5))
        read=AsyncMock(return_value=data)
        self.helpers.update(get_interval_hour_inputs=read,save_interval_hour=save)
        def check(write=True):
            return asyncio.run(self.helpers["_write_checked_hour"]("s","t",h,write))
        self.assertEqual(check(False),"ready")
        save.assert_not_called()
        for patch in [dict(site_id="other"),dict(tenant_id="other"),dict(saved_intervals=3),dict(source_hash="")]:
            read.return_value=dict(data,**patch)
            with self.assertRaises(ValueError):check()
        save.assert_not_called()
        read.return_value=data
        self.assertEqual(check(),"hours_saved")
        save.return_value=dict(data,id=5,already_saved=True)
        self.assertEqual(check(),"already_saved")
        save.return_value=dict(data,id=5,source_hash="b"*32)
        with self.assertRaises(ValueError):check()

    def test_manifest(self):
        scope = self.helpers["_review_manifest_scope"]
        manifest = {"site_id":"s", "cameras":[{"camera_id":"a"},{"camera_id":"b"}]}
        self.assertEqual(scope(manifest,"s",{"a"})["cameras"],[{"camera_id":"a"}])
        self.assertIs(scope(manifest,"s",None),manifest)
        with self.assertRaises(ValueError):
            scope(manifest,"other",{"a"})
        with self.assertRaises(ValueError):
            scope(dict(manifest,cameras=manifest["cameras"]*2),"s",{"a"})

    def test_site_partial_is_preserved(self):
        read = self.helpers["_scoped_quarter"]
        row = {"status":"partial","observations":[{"camera_id":str(i),"sample_count":2} for i in range(16)]}
        allowed = {str(i) for i in range(9)}
        result = read(row,allowed)
        self.assertEqual(result["status"],"partial")
        self.assertEqual(result["selected_cameras_without_observations"],0)
        self.assertEqual(result["selected_reviewed_samples"],18)
        self.assertEqual(len(result["observations"]),9)
        self.assertEqual(read({"status":"missing"},allowed)["selected_cameras_without_observations"],9)
        self.assertIs(read(row,None),row)


if __name__ == "__main__":
    unittest.main()
