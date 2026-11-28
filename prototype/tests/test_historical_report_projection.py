import copy,sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'reporter'))
from report_metrics import customer_report_payload
from intelligence_pdf import render_html,render_pdf_html
from intelligence_whatsapp import render_whatsapp
class ReportProjectionTests(unittest.TestCase):
 def test_legacy_staff(self):
  raw={'meta':{'date':'2026-01-05'},'staff':{'present':2,'on_list':3,'visitors':0,'to_confirm':None,'stayed_late':[{'name':'PRIVATE_FIXTURE_STAFF','until':'18:00'}]}}
  original=copy.deepcopy(raw);safe=customer_report_payload(raw)
  self.assertEqual(raw,original);self.assertEqual(safe['staff'],{'present':2,'on_list':3,'visitors':0,'to_confirm':None,'stayed_late_count':1})
  for render in (render_html,render_pdf_html,render_whatsapp):self.assertNotIn('PRIVATE_FIXTURE_STAFF',render(safe))
 def test_malformed(self):
  self.assertEqual(customer_report_payload({'staff':{'present':'x','on_list':-1,'visitors':False,'to_confirm':1.5,'name':'x'}}),{'staff':{'present':None,'on_list':None,'visitors':None,'to_confirm':None}})
 def test_safe(self):
  raw={'staff':{'present':0,'on_list':2,'stayed_late_count':0,'to_confirm':None,'date':'2026-01-05','late':None}};self.assertEqual(customer_report_payload(raw),raw)
 def test_legacy_enqueue_preserves_pdf_reference(self):
  from unittest.mock import patch,Mock
  from intelligence_delivery import enqueue_site_day
  raw={'staff':{'present':1,'stayed_late':[{'name':'PRIVATE_FIXTURE_STAFF'}]}}
  cur=Mock();cur.execute.return_value.fetchone.side_effect=[({'report_id':'fixture','payload':raw},),(False,)]
  with patch('intelligence_delivery.ipdf.render_pdf') as pdf:
   result=enqueue_site_day(cur,'fixture','fixture','2026-01-05');pdf.assert_not_called()
  self.assertFalse(result['pdf_saved']);self.assertFalse(any('wl_set_report_pdf' in str(c) for c in cur.execute.call_args_list))
 def test_no_staff(self):
  self.assertEqual(customer_report_payload({'meta':{}}),{'meta':{}});self.assertEqual(customer_report_payload({'staff':['private']}),{})
if __name__=='__main__':unittest.main()
