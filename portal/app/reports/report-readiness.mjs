import {frozenBusinessMeasurements,savedConcernStatus,requiresFrozenReport} from "./frozen-business-measurements.mjs";

export function scopedReport(snapshot,site,date){
  const p=snapshot?.payload;
  if(!site||!p||typeof p!=="object"||Array.isArray(p)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||snapshot.report_date!==date)return false;
  if(!Number.isFinite(serviceDay(date)))return false;
  const ids=[snapshot.site_id,p.meta?.site_id,p.business_measurements?.site_id,p.site_id,p.review_completeness?.site_id];
  const dates=[p.report_date,p.meta?.date,p.business_measurements?.date,p.review_completeness?.date,p.review_completeness?.business_date];
  return ids.every(id=>id==null||id===site)&&dates.every(d=>d==null||d===date);
}

// A frozen measurement can be valid for its own denominator without qualifying the day.
export function savedDayStatus(snapshot,site,date){
  if(!scopedReport(snapshot,site,date))return "unknown";
  const p=snapshot.payload,r=p.review_completeness,m=frozenBusinessMeasurements(snapshot,site);
  if(!m||r?.schema!=="review-completeness-v1")return "unknown";
  if(r.status==="not_eligible")return "ineligible";
  if(!["reviewed","provisional"].includes(r.status))return "unknown";
  const {expected_hours:h,saved_hours:s,qualified_hours:q,expected_quarter_hours:t,complete_quarter_hours:c}=r;
  if(![h,s,q,t,c].every(n=>Number.isSafeInteger(n)&&n>=0)||q>s||s>h||c>t||
     r.saved_quarter_hours!=null&&(!Number.isSafeInteger(r.saved_quarter_hours)||r.saved_quarter_hours<c||r.saved_quarter_hours>t))return "unknown";
  if(!h||!t)return "unknown";
  if(!s&&!c&&!r.saved_quarter_hours&&!m.rows.length&&!p.site_insights?.length)return "empty";
  if(r.status!=="reviewed"||p.meta?.partial_day===true||q!==h||c!==t||r.source_available===false||
    r.source_basis==="saved_interval_hours"&&(r.saved_quarter_hours!==4*s||r.source_available!==true))return "partial";
  return m.rows.length?"reviewed":"unknown";
}

export function reportReadiness(snapshot,site,date){
  if(!scopedReport(snapshot,site,date))return null;
  const p=snapshot.payload,r=p.review_completeness,m=frozenBusinessMeasurements(snapshot,site);
  const label=new Date(date+"T12:00:00Z").toLocaleDateString("en-US",{timeZone:"UTC",month:"short",day:"numeric"});
  const security=savedConcernStatus(p).rows.length>0;
  const state=savedDayStatus(snapshot,site,date);
  const measured=!!m?.rows.length;
  if(measured&&state!=="reviewed")return {state,measured:false,label,security,ineligible:state==="ineligible",
    title:"Limited business results for "+label,
    body:"Some measurements were saved. They describe only the observations shown below. Activity for the full day is unknown.",
    availability:security?"Security events are available separately.":"Check the saved observations before comparing dates."};
  const none=state==="empty"&&m&&!measured&&r?.schema==="review-completeness-v1"&&r.status==="provisional"&&
    Number.isSafeInteger(r.expected_hours)&&r.expected_hours>0&&r.saved_hours===0&&r.qualified_hours===0&&
    Number.isSafeInteger(r.expected_quarter_hours)&&r.expected_quarter_hours>0&&r.complete_quarter_hours===0&&
    !(r.saved_quarter_hours>0)&&!p.site_insights?.length;
  const title=measured?"Business measurements available for "+label:
    m?"Business results unavailable for "+label+".":requiresFrozenReport(snapshot)?"Business results could not be verified for "+label:"Saved report for "+label;
  const body=measured?"Only the recorded measurements below are supported.":
    none?"No operating observations were saved. Activity is unknown.":
    m?"No business measurements could be confirmed. Missing results do not mean there was no activity.":
    "Review the saved evidence before drawing conclusions.";
  return {state,title,body,security,measured,label,ineligible:r?.status==="not_eligible",
    availability:security?"Security events are available separately.":"Security events are a separate measure."};
}

export function setupNeeded(site,report){
  return !!site&&!report?.measured&&!report?.security&&(!report||report.ineligible)&&
    (site.setup_state==="awaiting_agent"||site.agents===0);
}

function serviceDay(value){
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
  const ms=Date.parse(value+"T00:00:00Z");
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value?ms/86400000:NaN;
}

// Compare service-day labels, independent of local clock changes. Missing days are allowed.
export function scopedWindow(w,site,days,requestedEnd){
  if(!site||w?.site_id!==site||![7,30].includes(days)||w.days!==days)return false;
  const p=w.period,end=serviceDay(p?.end_service_date),start=end-days+1;
  if(!Number.isFinite(end)||serviceDay(p.start_service_date)!==start||(requestedEnd&&requestedEnd!==p.end_service_date))return false;
  const inside=(rows,first,last)=>Array.isArray(rows)&&rows.every(r=>{
    const day=serviceDay(r?.service_date);
    return day>=first&&day<=last&&(r.site_id==null||r.site_id===site);
  });
  if(!inside(w.saved_reports,start,end))return false;
  if(w.previous_saved_reports!=null&&(!inside(w.previous_saved_reports,start-days,start-1)||
    serviceDay(p.previous_start_service_date)!==start-days||serviceDay(p.previous_end_service_date)!==start-1))return false;
  if(new Set(w.saved_reports.map(r=>r.service_date)).size!==w.saved_reports.length)return false;
  const metrics=w.structured_restaurant_metrics;
  if(metrics?.period&&(
    metrics.period.start_service_date!==p.start_service_date||metrics.period.end_service_date!==p.end_service_date))return false;
  if(metrics?.daily!=null&&(!inside(metrics.daily,start,end)||new Set(metrics.daily.map(r=>r.service_date)).size!==metrics.daily.length))return false;
  return (metrics?.days==null||metrics.days===days)&&(metrics?.site_id==null||metrics.site_id===site);
}
