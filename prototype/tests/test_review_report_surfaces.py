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
