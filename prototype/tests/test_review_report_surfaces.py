"""Provisional reporting wording is shared by PDF and WhatsApp; legacy reports stay unchanged."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"reporter"))
from report_metrics import review_completeness_line, measurement_lines
from intelligence_pdf import render_html, render_pdf_html
from intelligence_whatsapp import render_whatsapp

def test_frozen_provisional_report_surfaces():
    p={"meta":{"site":"Demo","date":"2026-11-27"},"review_completeness":{"schema":"review-completeness-v1","status":"provisional"},"business_measurements":{"schema":"business-measurements-v1","date":"2026-11-27","measurements":[{"label":"Peak people","value":4,"unit":"people in one view","denominator":2,"denominator_unit":"confirmed hours"}]}}
    assert review_completeness_line(p).startswith("Provisional business intelligence")
    assert "Provisional business intelligence" in render_html(p)
    # The shipped PDF engine path (xhtml2pdf) renders render_pdf_html, not render_html.
    pdf = render_pdf_html(p)
    assert "Provisional business intelligence" in pdf
    assert "Peak people: 4 people in one view (2 confirmed hours)" in pdf
    assert "Provisional business intelligence" in render_whatsapp(p)
    assert "Peak people: 4 people in one view (2 confirmed hours)" in measurement_lines(p)
    assert review_completeness_line({"meta":{}}) is None


def test_wl36_qualitative_concerns_are_not_incident_counts():
    from report_metrics import headline_metrics
    from intelligence_pdf import render_pdf
    p={"schema":"daily_intelligence.v4","meta":{"site":"Fixture","site_id":"site-a","date":"2026-12-07"},
       "wl36_source":{"status":"provisional"},"review_completeness":{"schema":"review-completeness-v1","status":"provisional"},
       "coverage":{"known":False,"coverage_ratio":None},
       "incidents":[{"title":"Recorded concern","body":"Door obstruction observed <check>","severity":"warning"}],
       "site_insights":[{"title":"Camera observation","body":"Reception area active","severity":"info"}],
       "business_measurements":{"schema":"business-measurements-v1","site_id":"site-a","date":"2026-12-07","measurements":[{"label":"Peak people","value":0,"unit":"people in one view","denominator":2,"denominator_unit":"qualified observations"}]}}
    h=headline_metrics(p)
    assert h["incidents_total"] is None and h["critical"] is None and h["warning"] is None
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        out=renderer(p)
        assert "Door obstruction observed" in out
        assert "Reception area active" in out
        assert "No concern recorded" not in out
        assert "0 people in one view (2 qualified observations)" in out
        assert "Provisional business intelligence" in out
        assert "not verified" in out.lower()
    assert "&lt;check&gt;" in render_html(p)
    assert "&lt;check&gt;" in render_pdf_html(p)
    pdf=render_pdf(p)
    assert pdf and pdf.startswith(b"%PDF")
    p["attention"]={"incidents_total":0}
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        assert "No concern recorded" not in renderer(p)
    p["incidents"]=[]
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        assert "No concern recorded" in renderer(p)
    p["business_measurements"]["site_id"]="foreign"
    assert measurement_lines(p)==[]


def test_missing_and_malformed_counts_remain_unknown():
    from report_metrics import headline_metrics
    for bad in (None,True,False,-1,2.5,"0",float("nan"),float("inf")):
        assert headline_metrics({"attention":{"incidents_total":bad}})["incidents_total"] is None
    assert headline_metrics({"attention":{"incidents_total":0}})["incidents_total"]==0
    assert headline_metrics({"attention":{"incidents_total":2}})["incidents_total"]==2
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        assert "No concern recorded" not in renderer({})


def test_saved_visit_register_surface_parity():
    from report_metrics import visit_register_lines
    p={"meta":{"site_id":"site-a","date":"2026-12-07"},"visit_register":{"schema":"visit-register-report-v1","site_id":"site-a","date":"2026-12-07","status":"incomplete","recorded_visits":1,"open_visits":1,"categories":{"visitor":0,"temporary_worker":0,"contractor":1,"recruitment":0,"other":0}}}
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        out=renderer(p)
        assert "Recorded visits: 1" in out and "Contractor: 1" in out and "Incomplete register; recorded entries only" in out
        assert "not unique people, staff attendance or camera measurements" in out
    for change in ({"status":"not_confirmed"},{"site_id":"foreign"},{"recorded_visits":0},{"status":"reviewed"}):
        original=p["visit_register"];p["visit_register"]={**original,**change}
        assert visit_register_lines(p)==["Register closure was not confirmed when this report was saved. Visit counts are unknown."]
        p["visit_register"]=original


def test_saved_management_goal_surface_parity():
    from report_metrics import management_goal_lines
    p={"meta":{"site_id":"site-a","date":"2026-12-07"},"management_goals":{"schema":"management-goal-report-v1","site_id":"site-a","date":"2026-12-07","status":"saved","goals":[{"metric":"register_closed_days","revision":1,"target":7,"period_days":7,"actual":0,"observed_days":7,"period_end":"2026-12-07","status":"below_target"}]}}
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        out=renderer(p)
        assert "Register closure target: 0 of 7 target days (7 scheduled days) - Below target" in out
        assert "not attendance or staff productivity" in out
    p["management_goals"]["goals"][0].update(status="collecting",actual=None,observed_days=2)
    assert "Register closure target: Collecting (2 of 7 scheduled days)" in management_goal_lines(p)
    p["management_goals"]["site_id"]="foreign"
    assert management_goal_lines(p)==["Management goal results are not confirmed for this saved report."]


def test_source_attendance_report_surface_parity():
    from report_metrics import staff_attendance_lines
    p={"meta":{"site_id":"site-a","date":"2026-12-07"},"staff_attendance":{"schema":"staff-attendance-report-v1","site_id":"site-a","date":"2026-12-07","status":"incomplete","source_kind":"attendance_system","source_revision":1,"revision":2,"scheduled":10,"confirmed_present":6,"confirmed_absent":2,"unresolved":2}}
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        out=renderer(p)
        assert "Source-confirmed present: 6" in out and "Unresolved staff records: 2" in out
        assert "not camera observations" in out
    p["staff_attendance"]["confirmed_present"]=7
    assert staff_attendance_lines(p)==["Staff attendance records were not confirmed when this report was saved."]


def test_full_monitoring_no_interpretation_is_explicit_in_all_deliveries():
    p={"meta":{"site":"Fixture","date":"2026-12-07"},"business_measurements":{"schema":"business-measurements-v1","date":"2026-12-07","measurements":[],"coverage":{"known":True,"coverage_ratio":1}},"review_completeness":{"schema":"review-completeness-v1","status":"provisional","expected_hours":11,"saved_hours":0,"qualified_hours":0,"expected_quarter_hours":44,"complete_quarter_hours":0}}
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        out=renderer(p)
        assert "0 of 11 operating hours" in out and "0 of 44 operating quarter-hours" in out and "not whether business observations were completed" in out


def test_saved_hour_source_and_configured_metric_gap_are_visible_in_all_deliveries():
    p={"meta":{"site":"Fixture","date":"2026-12-07"},"business_measurements":{"schema":"business-measurements-v1","date":"2026-12-07","measurements":[],"coverage":{"known":True,"coverage_ratio":1}},"review_completeness":{"schema":"review-completeness-v1","status":"provisional","source_basis":"saved_interval_hours","source_available":True,"expected_hours":11,"saved_hours":1,"qualified_hours":0,"expected_quarter_hours":44,"complete_quarter_hours":0,"saved_quarter_hours":4,"other_saved_hours_excluded":1,"configured_metrics":[{"key":"people_entered","label":"Entry movements","status":"not_confirmed"}]}}
    for renderer in (render_html,render_pdf_html,render_whatsapp):
        out=renderer(p)
        assert "saved hourly results only" in out and "4 of 44 operating quarter-hours are represented" in out and "1 independently saved hours were excluded" in out and "Configured measures not confirmed: Entry movements" in out
