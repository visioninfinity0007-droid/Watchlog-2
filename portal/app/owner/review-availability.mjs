const count=v=>Number.isSafeInteger(v)&&v>=0;
export function savedReviewExplanation(payload){
 const r=payload?.review_completeness,b=payload?.business_measurements;
 if(r?.schema!=="review-completeness-v1"||r.status!=="provisional")return null;
 const validHours=count(r.expected_hours)&&count(r.saved_hours)&&count(r.qualified_hours)&&r.saved_hours<=r.expected_hours&&r.qualified_hours<=r.saved_hours;
 const validQuarters=count(r.expected_quarter_hours)&&count(r.complete_quarter_hours)&&r.complete_quarter_hours<=r.expected_quarter_hours;
 const empty=Array.isArray(b?.measurements)&&b.measurements.length===0;
 const lines=[];
 if(validHours&&r.expected_hours>0)lines.push(r.saved_hours+" of "+r.expected_hours+" operating hours have saved observations; "+r.qualified_hours+" fully qualify.");
 if(validQuarters&&r.expected_quarter_hours>0)lines.push(r.complete_quarter_hours+" of "+r.expected_quarter_hours+" operating quarter-hours have complete saved observations.");
 if(empty&&validHours&&r.expected_hours>0&&r.saved_hours===0&&validQuarters&&r.complete_quarter_hours===0)lines.push("No saved hourly observations or completed quarter-hour observations were available. Business measurements could not be confirmed.");
 else if(empty)lines.push("No qualified business measurements were saved for this period.");
 lines.push("Monitoring coverage measures time covered, not whether business observations were completed. Missing observations remain unknown.");
 return lines;
}
export function roomReviewExplanation(data){
 const a=data?.availability;
 if(a?.schema!=="room-review-availability-v1"||!["expected_hours","saved_hours","qualified_room_hours","eligible_cameras","generic_role_cameras"].every(k=>count(a[k]))||a.saved_hours>a.expected_hours||a.qualified_room_hours>a.saved_hours||a.generic_role_cameras>a.eligible_cameras)return null;
 if(data?.window?.state==="unknown")return "Operating hours are not confirmed. Configure the business calendar before interpreting daily measurements.";
 if(a.expected_hours===0)return "No full operating hour has ended in this window yet.";
 if(a.eligible_cameras===0)return "No configured camera views are available for review.";
 if(a.saved_hours===0)return "No saved hourly observations are available for the "+a.expected_hours+" completed operating hours in this window.";
 if(a.qualified_room_hours===0)return "Saved observations exist for "+a.saved_hours+" of "+a.expected_hours+" completed hours, but none contain a confirmed room count.";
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
