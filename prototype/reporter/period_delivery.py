"""Explicitly gated scheduled delivery of frozen, completed calendar periods.
No default sender, no automatic retry after an uncertain provider outcome.
The caller supplies configured transports and a DB connection with service authority.
"""
from datetime import date,timedelta
from html import escape
from decimal import Decimal
from math import isfinite

STATUSES={"missing":"No saved report","provisional":"Provisional","unqualified":"No qualified measurements","reviewed":"Reviewed observations"}

def _integer(v, lo=0, hi=9007199254740991):
    return type(v) is int and lo<=v<=hi

def period_document(payload,site,cadence):
    p=payload
    if not isinstance(p,dict) or p.get("schema")!="saved-report-period-v1" or p.get("site_id")!=str(site) or cadence not in ("weekly","monthly"):
        raise ValueError("Invalid report scope")
    end=date.fromisoformat(p["end_date"])
    n=p["days_requested"]
    if not _integer(n,7,31) or (cadence=="weekly" and (n!=7 or end.weekday()!=6)) or (cadence=="monthly" and ((end+timedelta(days=1)).day!=1 or n!=end.day)):
        raise ValueError("Invalid completed period")
    days=p["days"]
    if not isinstance(days,list) or len(days)!=n:
        raise ValueError("Invalid dates")
    saved=qualified=0
    sections=[]
    for i,d in enumerate(days):
        if d["date"]!=(end-timedelta(days=i)).isoformat() or d["status"] not in STATUSES or not isinstance(d["measurements"],list):
            raise ValueError("Invalid daily row")
        if d["status"]=="missing":
            if d["report_id"] is not None or d["revision"] is not None or d["measurements"]:
                raise ValueError("Invalid missing day")
        else:
            if not d["report_id"] or not _integer(d["revision"],1):
                raise ValueError("Invalid saved revision")
            saved+=1
        if d["measurements"]:
            qualified+=1
            if d["status"] not in ("reviewed","provisional"):
                raise ValueError("Invalid measurement status")
        rows=[]
        for m in d["measurements"]:
            value=m["value"]
            if type(value) not in (int,float,Decimal) or not isfinite(value) or not 0<=value<=9007199254740991 or not _integer(m["denominator"],1):
                raise ValueError("Invalid measurement")
            if not all(isinstance(m.get(k),str) and m[k].strip() for k in ("label","unit","denominator_unit")):
                raise ValueError("Invalid measurement labels")
            rows.append("<tr><td>"+escape(m["label"])+"</td><td>"+escape(str(value)+" "+m["unit"])+"</td><td>"+escape(str(m["denominator"])+" "+m["denominator_unit"])+"</td></tr>")
        schedule={"scheduled":"Scheduled operating date","closed":"Scheduled closed"}.get(d.get("calendar_state"),"Operating schedule not confirmed")
        sections.append("<h2>"+d["date"]+" - "+STATUSES[d["status"]]+"</h2><p>"+schedule+(" - Saved revision "+str(d["revision"]) if d["report_id"] else "")+"</p>"+("<table><tr><th>Measurement</th><th>Value</th><th>Basis</th></tr>"+"".join(rows)+"</table>" if rows else "<p>No qualified measurements for this date.</p>"))
    if p["saved_days"]!=saved or p["qualified_days"]!=qualified or not _integer(p["completed_scheduled_days"],0,n):
        raise ValueError("Invalid period counts")
    title="WatchLog "+cadence+" saved-report comparison"
    dates=(end-timedelta(days=n-1)).isoformat()+" to "+end.isoformat()
    summary=f"{saved} of {n} dates have saved reports. {qualified} dates contain qualified measurements. {p['completed_scheduled_days']} completed scheduled dates."
    caution="Report counts are not monitoring coverage. Missing observations remain unknown. Peaks and averages are not summed. Not unique people or staff attendance."
    text=f"{title}\n{dates}\n{summary}\n{caution}\nOpen the selected site's saved daily reports in WatchLog for details."
    html="<!doctype html><html lang='en'><head><meta charset='utf-8'><style>body{font:12px Arial,sans-serif;color:#172033}h2{font-size:14px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #ddd;padding:5px;text-align:left}@page{size:A4;margin:16mm}</style></head><body><h1>"+title+"</h1><p>"+dates+"</p><p>"+summary+"</p><p>"+caution+"</p>"+"".join(sections)+"</body></html>"
    return text,html

def run_site(conn,site,transports,*,send=False):
    """No mutations in preview mode. Explicit send requires both configured transports.
    Commit claims before sending; recheck authorization immediately before transport.
    Never log destinations, payloads or provider errors.
    """
    if not send:
        return {"mode":"disabled","enqueued":0,"accepted":0,"unconfirmed":0}
    if any(not getattr(transports.get(c),"configured",False) for c in ("email","whatsapp")):
        return {"mode":"transport_unavailable","enqueued":0,"accepted":0,"unconfirmed":0}
    out={"mode":"send","enqueued":0,"accepted":0,"unconfirmed":0}
    with conn.cursor() as cur:
        for cadence in ("weekly","monthly"):
            r=cur.execute("select wl_stage_period_delivery(%s,%s)",(site,cadence)).fetchone()[0]
            out["enqueued"]+=r["enqueued"]
            conn.commit()
        rows=cur.execute("select wl_period_delivery_claim(%s,10)",(site,)).fetchone()[0]
        conn.commit()
        for row in rows:
            provider=None
            try:
                text,html=period_document(row["payload"],site,row["cadence"])
                if cur.execute("select wl_period_delivery_check(%s,%s)",(row["id"],row["claim_token"])).fetchone()[0]:
                    conn.commit()
                    args={"html":html} if row["channel"]=="email" else {}
                    ok,pid,_=transports[row["channel"]].send(row["destination"],text,row["id"],**args)
                    if ok and isinstance(pid,str) and 0<len(pid.strip())<=200:
                        provider=pid.strip()
                else:
                    conn.commit()
            except Exception:
                conn.rollback()
            marked=cur.execute("select wl_period_delivery_mark(%s,%s,%s)",(row["id"],row["claim_token"],provider)).fetchone()[0]
            conn.commit()
            out["accepted" if marked and provider else "unconfirmed"]+=1
    return out

def main():
    import argparse,os,json
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site",required=True)
    parser.add_argument("--send",action="store_true")
    args=parser.parse_args()
    if not args.send or os.environ.get("REPORT_PERIOD_SEND")!="true":
        print(json.dumps({"mode":"disabled","enqueued":0,"accepted":0,"unconfirmed":0}))
        return 0
    from daily_report import connect,_EmailTransport,_EvolutionTransport
    with connect() as conn:
        result=run_site(conn,args.site,{"email":_EmailTransport(),"whatsapp":_EvolutionTransport()},send=True)
    print(json.dumps(result))
    return int(result["mode"]!="send" or result["unconfirmed"]>0)

if __name__=="__main__":
    raise SystemExit(main())
