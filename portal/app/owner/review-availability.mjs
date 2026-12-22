const count=v=>Number.isSafeInteger(v)&&v>=0;
export function savedReviewExplanation(payload){
 const r=payload?.review_completeness,b=payload?.business_measurements;
 if(r?.schema!=="review-completeness-v1"||r.status!=="provisional")return null;
 const validHours=count(r.expected_hours)&&count(r.saved_hours)&&count(r.qualified_hours)&&r.saved_hours<=r.expected_hours&&r.qualified_hours<=r.saved_hours;
 const validQuarters=count(r.expected_quarter_hours)&&count(r.complete_quarter_hours)&&r.complete_quarter_hours<=r.expected_quarter_hours;
 const empty=Array.isArray(b?.measurements)&&b.measurements.length===0;
 const lines=[];
 if(validHours&&r.expected_hours>0)lines.push(r.saved_hours+" of "+r.expected_hours+" operating hours have observations. "+r.qualified_hours+" hours support business measurements.");
 if(validQuarters&&r.expected_quarter_hours>0)lines.push(r.complete_quarter_hours+" of "+r.expected_quarter_hours+" 15-minute periods have complete reviews.");
 if(empty&&validHours&&r.expected_hours>0&&r.saved_hours===0&&validQuarters&&r.complete_quarter_hours===0)lines.push("No business results could be confirmed for this period.");
 else if(empty)lines.push("No confirmed business results for this period.");
 if(r.source_basis==="saved_interval_hours"){
  lines.push("Results reflect the report date. Later changes are excluded.");
  if(r.source_available===false)lines.push("This information is no longer available for new reports.");
  if(validHours&&validQuarters&&count(r.saved_quarter_hours)&&r.saved_quarter_hours===4*r.saved_hours&&r.saved_quarter_hours<=r.expected_quarter_hours&&r.complete_quarter_hours<=r.saved_quarter_hours)
   lines.push(r.saved_quarter_hours+" of "+r.expected_quarter_hours+" 15-minute periods are covered by this report.");
  if(validHours&&count(r.other_saved_hours_excluded)&&r.other_saved_hours_excluded<=r.expected_hours-r.saved_hours&&r.other_saved_hours_excluded>0)
   lines.push("Hours excluded ("+r.other_saved_hours_excluded+") to keep comparisons consistent.");
  const labels=Array.isArray(r.configured_metrics)?r.configured_metrics.filter(m=>m?.status==="not_confirmed"&&typeof m.label==="string"&&m.label.trim()&&m.label.length<=200).slice(0,20).map(m=>m.label.trim()):[];
  if(labels.length)lines.push("Still unconfirmed · "+labels.join("; ")+".");
 }
 lines.push("Monitoring can be available even when business results are unknown.");
 return lines;
}
export function roomReviewExplanation(data){
 const a=data?.availability;
 if(a?.schema!=="room-review-availability-v1"||!["expected_hours","saved_hours","qualified_room_hours","eligible_cameras","generic_role_cameras"].every(k=>count(a[k]))||a.saved_hours>a.expected_hours||a.qualified_room_hours>a.saved_hours||a.generic_role_cameras>a.eligible_cameras)return null;
 if(data?.window?.state==="unknown")return "Operating hours are not confirmed. Configure the business calendar before interpreting daily measurements.";
 if(a.expected_hours===0)return "No full operating hour has ended in this window yet.";
 if(a.eligible_cameras===0)return "No configured camera views are available for review.";
 if(a.saved_hours===0)return "No confirmed activity for the "+a.expected_hours+" completed operating hours in this window.";
 if(a.qualified_room_hours===0)return "Activity was reviewed for "+a.saved_hours+" of "+a.expected_hours+" completed hours, but none contain a confirmed room count.";
 return a.qualified_room_hours+" of "+a.expected_hours+" completed operating hours contain confirmed room counts. Unobserved periods remain unknown.";
}
export function configuredMetricStatus(data){
 const a=data?.availability;
 if(a?.schema!=="room-review-availability-v1"||!Array.isArray(a.configured_metrics))return [];
 return a.configured_metrics.filter(m=>m&&typeof m.key==="string"&&typeof m.label==="string"&&m.label.trim()).map(m=>{
  const current=(Array.isArray(data.metrics)?data.metrics:[]).find(x=>x?.key===m.key);
  const has=!!current&&Object.values(current.hours||{}).some(v=>typeof v==="number"&&Number.isFinite(v));
  return {key:m.key,label:m.label,confirmed:has};
 });
}
