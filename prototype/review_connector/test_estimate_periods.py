import unittest
from datetime import datetime,timezone,timedelta
from unittest.mock import patch
import estimate_periods as e


class EstimateTests(unittest.TestCase):
    def test_window(self):
        now=datetime(2026,1,1,10,20,tzinfo=timezone.utc)
        self.assertEqual(e.periods(now-timedelta(minutes=1)),[])
        self.assertEqual([(d.hour,d.minute) for d in e.periods(now)],[(9,0),(9,15),(9,30),(9,45)])

    def test_ambiguous_evidence(self):
        self.assertEqual(e.decision([],[]),("no_evidence",0,None))
        self.assertEqual(e.decision([{"cam":"a"}]*2,[1,None]),("uncertain",0,None))
        self.assertEqual(e.decision([{"cam":"a"},{"cam":"b"}],[2,2]),("uncertain",0,None))
        for bad in [True,0,-1,501]:
            with self.assertRaises(ValueError):
                e.decision([{"cam":"a"}],[bad])
        with self.assertRaises(ValueError):
            e.decision([{"cam":"a"}],[])

    def test_no_summing_across_views(self):
        self.assertEqual(e.decision([{"cam":"a"}]*2+[{"cam":"b"}]*2,[2,4,1,3]),("estimated",2,4))

    def test_claimed_or_outside_scope(self):
        with patch.object(e,"scope",return_value=[]),patch.object(e,"periods",return_value=[datetime.now(timezone.utc)]),patch.object(e,"collect",return_value={"eligible":False}),patch.object(e,"detect") as detector,patch.object(e,"query") as query:
            e.cycle("00000000-0000-0000-0000-000000000001")
            detector.assert_not_called()
            query.assert_not_called()

    def test_scope_changed(self):
        with patch.object(e,"scope",side_effect=[["a"],["b"]]),patch.object(e,"periods",return_value=[datetime.now(timezone.utc)]),patch.object(e,"collect",return_value={"eligible":True,"frames":[]}),patch.object(e,"query") as query:
            with self.assertRaises(ValueError):
                e.cycle("00000000-0000-0000-0000-000000000001")
            query.assert_not_called()
