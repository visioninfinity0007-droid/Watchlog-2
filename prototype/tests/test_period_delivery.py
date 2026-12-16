"""Period report renderer and isolated transport orchestration tests."""
import sys
from pathlib import Path
from datetime import date,timedelta
import pytest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"reporter"))
from period_delivery import period_document,run_site

SITE="22222222-2222-4222-8222-222222222222"
def fixture(n=7,end=date(2026,12,6)):
    days=[{"date":(end-timedelta(days=i)).isoformat(),"status":"missing","calendar_state":"unknown","report_id":None,"revision":None,"measurements":[]} for i in range(n)]
    days[0].update(status="provisional",report_id="saved",revision=2,measurements=[{"label":"<Peak>","unit":"people in one view","value":0,"denominator":2,"denominator_unit":"observations"}])
    return {"schema":"saved-report-period-v1","site_id":SITE,"end_date":end.isoformat(),"days_requested":n,"saved_days":1,"qualified_days":1,"completed_scheduled_days":0,"days":days}

def test_frozen_week_and_calendar_month():
    text,html=period_document(fixture(),SITE,"weekly")
    assert "1 of 7" in text and "not monitoring coverage" in text
    assert "&lt;Peak&gt;" in html and "<Peak>" not in html
    assert "0 people in one view" in html and "2 observations" in html
    assert html.count("No qualified measurements for this date.")==6
    text,html=period_document(fixture(29,date(2024,2,29)),SITE,"monthly")
    assert "2024-02-01 to 2024-02-29" in text and html.count("No qualified measurements for this date.")==28

@pytest.mark.parametrize("mutate",[
 lambda p:p.update(site_id="foreign"),
 lambda p:p.update(saved_days=0),
 lambda p:p["days"][0]["measurements"][0].update(denominator=0),
 lambda p:p["days"][1].update(date="2026-12-06"),
 lambda p:p["days"][1].update(report_id="unexpected"),
])
def test_reject_invalid_payload(mutate):
    p=fixture();mutate(p)
    with pytest.raises(ValueError):period_document(p,SITE,"weekly")

class Connection:
    def __init__(self,rows=(),authorized=True,mark=True):
        self.rows=list(rows);self.authorized=authorized;self.mark=mark;self.calls=[];self.commits=0
    def cursor(self):return self
    def __enter__(self):return self
    def __exit__(self,*args):pass
    def execute(self,sql,args):
        self.calls.append((sql,args))
        if "stage_" in sql:self.answer={"enqueued":1}
        elif "claim(" in sql:self.answer=self.rows
        elif "check(" in sql:self.answer=self.authorized
        elif "mark(" in sql:self.answer=self.mark
        else:raise AssertionError(sql)
        return self
    def fetchone(self):return (self.answer,)
    def commit(self):self.commits+=1
    def rollback(self):self.calls.append(("rollback",()))

class Transport:
    configured=True
    def __init__(self,conn,result=(True,"provider-receipt",None),crash=False):
        self.conn=conn;self.result=result;self.crash=crash;self.sent=[]
    def send(self,destination,text,key,**kw):
        assert self.conn.commits>=4 # claims committed, authorization rechecked before transport
        self.sent.append((destination,text,key,kw))
        if self.crash:raise RuntimeError("uncertain")
        return self.result

def row(channel="email"):
    return {"id":"outbox","claim_token":"token","site_id":SITE,"channel":channel,"destination":"fixture@example.invalid","payload":fixture(),"cadence":"weekly"}

def test_disabled_no_db_or_transport_effect():
    c=Connection();t=Transport(c)
    assert run_site(c,SITE,{"email":t,"whatsapp":t})["mode"]=="disabled" and not c.calls
    assert run_site(c,SITE,{"email":t},send=True)["mode"]=="transport_unavailable" and not c.calls

def test_send_uses_frozen_payload_and_commits_before_transport():
    c=Connection([row()]);t=Transport(c)
    result=run_site(c,SITE,{"email":t,"whatsapp":t},send=True)
    assert result["accepted"]==1 and result["enqueued"]==2 and len(t.sent)==1
    assert "2 observations" in t.sent[0][3]["html"]
    assert c.calls[-1][1]==("outbox","token","provider-receipt")

@pytest.mark.parametrize("authorized,crash,result",[(False,False,(True,"provider",None)),(True,True,(True,"provider",None)),(True,False,(True,None,None)),(True,False,(False,None,"failed"))])
def test_revoked_or_ambiguous_never_claimed_as_accepted(authorized,crash,result):
    c=Connection([row("whatsapp")],authorized=authorized);t=Transport(c,result,crash)
    assert run_site(c,SITE,{"email":t,"whatsapp":t},send=True)["unconfirmed"]==1
    assert c.calls[-1][1]==("outbox","token",None)
    assert len(t.sent)==int(authorized)
