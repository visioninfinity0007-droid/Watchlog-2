"""Shared TEST only. Run from a protected host timer. No image files or external calls."""
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from uuid import UUID


def run(argv, data="", timeout=45):
    return subprocess.run(argv, input=data, capture_output=True, text=True,
                          timeout=timeout, check=True).stdout.strip()


def query(statement):
    return run(["docker","exec","-i","watchlog-local-db","psql","-XAtq",
                "-v","ON_ERROR_STOP=1","-U","supabase_admin","-d","postgres"],
               "set statement_timeout='25s';\n"+statement+"\n")


def scope(site):
    output = run(["docker","exec","watchlog-review-connector","python","-B","-c",
        "import os,json,sys;print(json.dumps(json.loads(os.environ['WL_REVIEW_CAMERA_SCOPE'])[sys.argv[1]]))",site])
    ids = [str(UUID(v)) for v in json.loads(output)]
    if len(ids)!=9 or len(set(ids))!=9:
        raise ValueError("invalid selection")
    return sorted(ids)


def periods(now):
    end=now.replace(minute=0,second=0,microsecond=0)
    if now.minute < 20:
        return []
    return [end-timedelta(minutes=m) for m in (60,45,30,15)]


def decision(frames,counts):
    if not frames:
        return "no_evidence",0,None
    if len(frames)!=len(counts):
        raise ValueError("incomplete detector response")
    values={}
    for frame,count in zip(frames,counts):
        if count is not None and (type(count) is not int or not 1<=count<=500):
            raise ValueError("invalid count")
        values.setdefault(frame["cam"],[]).append(count)
    # Two independent, clear samples required for each represented view.
    peaks=[max(v) for v in values.values() if len(v)==2 and all(v)]
    return ("estimated",len(peaks),max(peaks)) if peaks else ("uncertain",0,None)


DETECTOR="""
from people_worker import Persons
import base64,cv2,numpy as np,sys,json
cv2.setNumThreads(1)
model=Persons()
for line in sys.stdin:
    raw=base64.b64decode(line.strip(),validate=True).rstrip(bytes([0]))
    if not raw.startswith(bytes([255,216])) or not raw.endswith(bytes([255,217])):
        print("null");continue
    img=cv2.imdecode(np.frombuffer(raw,np.uint8),cv2.IMREAD_COLOR)
    if img is None or min(img.shape[:2])<150 or img.std()<12:
        print("null");continue
    boxes=model.detect(img,conf=0.45)
    print(json.dumps(len(boxes) if boxes and all(float(b[-1])>=0.65 for b in boxes) else None))
"""


def detect(frames):
    if not frames:
        return []
    data="".join(f["jpeg"]+"\n" for f in frames)
    output=run(["docker","exec","-i","watchlog-people-worker","nice","-n","15",
                "python","-B","-c",DETECTOR],data,85)
    return [json.loads(v) for v in output.splitlines()]


def conditions(site,ids,start):
    # The caller has parsed all identifiers with UUID. Use server time again at commit.
    return f"""
    with params as (
      select s.id site,s.tenant_id tenant,'{start.isoformat()}'::timestamptz q,
             '{{{",".join(ids)}}}'::uuid[] cams
      from sites s where s.id='{site}' and s.site_type='manufacturing'
        and s.timezone='Asia/Karachi'
    ), allowed as (
      select p.*,(p.q at time zone 'Asia/Karachi')::date as local_day
      from params p
      where extract(minute from now())>=20
        and wl_calendar_day_checked(p.tenant,p.site,(p.q at time zone 'Asia/Karachi')::date)->>'state'='scheduled'
        and p.q>=now()-interval '48 hours'
        and p.q>=date_trunc('hour',now())-interval '1 hour'
        and p.q<date_trunc('hour',now()) and p.q+interval '15 min'<=now()-interval '5 min'
        and (select count(*) from cameras c where c.id=any(p.cams) and c.site_id=p.site
             and c.tenant_id=p.tenant and c.is_configured and c.image_review_excluded is not true)=9
        and not exists(select from review_intervals r where r.site_id=p.site and r.interval_start=p.q)
        and not exists(select from factory_estimate_periods e where e.site_id=p.site and e.period_start=p.q)
        and exists(select from jsonb_array_elements(
          wl_calendar_day_checked(p.tenant,p.site,(p.q at time zone 'Asia/Karachi')::date)->'windows') w
          where p.q>=(w->>'from')::timestamptz and p.q+interval '15 min'<=(w->>'to')::timestamptz)
    )"""

def collect(prefix):
    raw=query(prefix+"""
    , candidates as (
      select n.id,n.site_id,n.tenant_id,n.camera_id cam,n.captured_at at_time,
        row_number() over(partition by n.camera_id order by n.captured_at,n.id) first_row,
        row_number() over(partition by n.camera_id order by n.captured_at desc,n.id desc) last_row
      from allowed p join snapshots n on n.site_id=p.site and n.tenant_id=p.tenant
        and n.camera_id=any(p.cams) and n.captured_at>=p.q and n.captured_at<p.q+interval '15 minutes'
      join events e on e.id=n.event_id and e.site_id=p.site and e.tenant_id=p.tenant and e.camera_id=n.camera_id
      where e.received_at>=p.q and e.received_at<p.q+interval '15 minutes'
        and octet_length(n.image) between 256 and 4194304
    ), chosen as (
      select cam,min(at_time) lo,max(at_time) hi from candidates group by cam
      having max(at_time)-min(at_time)>=interval '1 minute'
    )
    select jsonb_build_object('eligible',exists(select from allowed),'frames',coalesce((
      select jsonb_agg(jsonb_build_object('cam',c.cam,'jpeg',replace(encode(n.image,'base64'),chr(10),'')))
      from candidates c join chosen ch using(cam) join snapshots n on n.id=c.id and n.site_id=c.site_id and n.tenant_id=c.tenant_id and n.camera_id=c.cam and n.captured_at=c.at_time
      where c.first_row=1 or c.last_row=1),'[]'::jsonb));""")
    result=json.loads(raw)
    if len(result["frames"])>18:
        raise ValueError("scope exceeded")
    return result


def cycle(site):
    site=str(UUID(site))
    ids=scope(site)
    for start in periods(datetime.now(timezone.utc)):
        prefix=conditions(site,ids,start)
        result=collect(prefix)
        if not result["eligible"]:
            continue
        frames=result["frames"]
        reason,views,peak=decision(frames,detect(frames))
        if scope(site)!=ids:
            raise ValueError("selection changed")
        if not frames and datetime.now(timezone.utc).minute<50:
            print(start.isoformat(),"awaiting evidence",flush=True)
            continue
        saved=query(prefix+f"""
          insert into factory_estimate_periods(tenant_id,site_id,period_start,business_date,
              estimate_peak,views,reason)
          select tenant,site,q,local_day,{peak if peak else "null"},{views},'{reason}' from allowed
          on conflict do nothing returning reason;""")
        print(start.isoformat(),saved or "skipped",flush=True)


if __name__=="__main__":
    try:
        cycle(sys.argv[1])
        print("estimate cycle complete",flush=True)
    except Exception as exc:
        print("estimate cycle stopped",type(exc).__name__,file=sys.stderr)
        sys.exit(1)
