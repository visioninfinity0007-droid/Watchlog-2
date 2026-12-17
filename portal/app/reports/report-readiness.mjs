import {frozenBusinessMeasurements,savedConcernStatus,requiresFrozenReport} from "./frozen-business-measurements.mjs";

export function scopedReport(snapshot,site,date){
  const p=snapshot?.payload;
  if(!site||!p||typeof p!=="object"||Array.isArray(p)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||snapshot.report_date!==date)return false;
  const ids=[snapshot.site_id,p.meta?.site_id,p.business_measurements?.site_id,p.site_id];
  const dates=[p.report_date,p.meta?.date,p.business_measurements?.date];
  return ids.every(id=>id==null||id===site)&&dates.every(d=>d==null||d===date);
}

export function reportReadiness(snapshot,site,date){
  if(!scopedReport(snapshot,site,date))return null;
  const p=snapshot.payload,r=p.review_completeness,m=frozenBusinessMeasurements(snapshot,site);
  const label=new Date(date+"T12:00:00Z").toLocaleDateString("en-US",{timeZone:"UTC",month:"short",day:"numeric"});
  const security=savedConcernStatus(p).rows.length>0;
  const measured=!!m?.rows.length;
  const none=m&&!measured&&r?.schema==="review-completeness-v1"&&r.status==="provisional"&&
    Number.isSafeInteger(r.expected_hours)&&r.expected_hours>0&&r.saved_hours===0&&r.qualified_hours===0&&
    Number.isSafeInteger(r.expected_quarter_hours)&&r.expected_quarter_hours>0&&r.complete_quarter_hours===0&&
    !(r.saved_quarter_hours>0)&&!p.site_insights?.length;
  const title=measured?"Business measurements available for "+label:
    m?"Business results unavailable for "+label+".":requiresFrozenReport(snapshot)?"Business results could not be verified for "+label:"Saved report for "+label;
  const body=measured?"Only the recorded measurements below are supported.":
    none?"No operating observations were saved. Activity is unknown.":
    m?"No business measurements could be confirmed. Missing results do not mean there was no activity.":
    "Review the saved evidence before drawing conclusions.";
  return {title,body,security,measured,label,ineligible:r?.status==="not_eligible",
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
  const metrics=w.structured_restaurant_metrics;
  return (metrics?.days==null||metrics.days===days)&&(metrics?.site_id==null||metrics.site_id===site);
}
