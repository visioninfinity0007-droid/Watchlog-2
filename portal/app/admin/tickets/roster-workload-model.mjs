// Planned staffing only: clip requirement and gap durations to the requested interval.
const finiteDate=x=>typeof x==="string"?Date.parse(x):NaN;
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const fail=()=>{throw Error("Workload response incomplete or inconsistent.");};
export function workloadSite(site,range,response){
 const from=finiteDate(range.from),to=finiteDate(range.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>168*3600000||response?.site_id!==site.site_id||response?.role!==site.role||!["platform","supervisor"].includes(site.role)||!Array.isArray(response.shifts)||response.shifts.length>100||!integer(response.open_tickets)||!integer(response.ack_overdue)||response.ack_overdue>response.open_tickets)fail();
 let requiredMs=0,gapMs=0,requirements=0;const ids=new Set();
 for(const s of response.shifts){
  if(!s||s.site_id!==site.site_id||!((typeof s.id==="string"&&/^[1-9]\d{0,18}$/.test(s.id))||(Number.isSafeInteger(s.id)&&s.id>0))||ids.has(String(s.id)))fail();ids.add(String(s.id));
  const a=finiteDate(s.starts_at),b=finiteDate(s.ends_at);
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a||a>=to||b<=from||!integer(s.required_operators)||s.required_operators<1||!Array.isArray(s.coverage_gaps))fail();
  if(s.cancelled_at!=null){if(!Number.isFinite(finiteDate(s.cancelled_at))||s.coverage_gaps.length)fail();continue;}
  requirements++;requiredMs+=(Math.min(b,to)-Math.max(a,from))*s.required_operators;
  let previous=a;
  for(const g of s.coverage_gaps){const x=finiteDate(g?.from),y=finiteDate(g?.to);if(!Number.isFinite(x)||!Number.isFinite(y)||x<previous||y<=x||y>b||!integer(g.planned)||g.required!==s.required_operators||g.planned>=g.required)fail();previous=y;gapMs+=Math.max(0,Math.min(y,to)-Math.max(x,from))*(g.required-g.planned);}
 }
 if(!Number.isSafeInteger(requiredMs)||!Number.isSafeInteger(gapMs)||gapMs>requiredMs)fail();
 return {site_id:site.site_id,requirements,requiredMs:requirements?requiredMs:null,gapMs:requirements?gapMs:null,open:response.open_tickets,overdue:response.ack_overdue};
}
