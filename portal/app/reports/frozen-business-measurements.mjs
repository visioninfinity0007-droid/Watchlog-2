export function frozenBusinessMeasurements(snapshot,siteId){
 const p=snapshot?.payload||{},b=p.business_measurements;
 if((snapshot?.site_id!=null&&snapshot.site_id!==siteId)||(p.meta?.site_id!=null&&p.meta.site_id!==siteId)||!b||b.schema!=="business-measurements-v1"||b.site_id!==siteId||b.date!==snapshot.report_date||b.date!==p.meta?.date||!Array.isArray(b.measurements))return null;
 return {date:b.date,rows:b.measurements.filter(r=>r&&(r.site_id==null||r.site_id===siteId)&&(r.date==null||r.date===b.date)&&typeof r.label==="string"&&r.label&&typeof r.unit==="string"&&r.unit&&typeof r.denominator_unit==="string"&&r.denominator_unit&&typeof r.value==="number"&&Number.isFinite(r.value)&&r.value>=0&&Number.isSafeInteger(r.denominator)&&r.denominator>0),coverage:b.coverage?.known===true&&["wall_time","camera_time"].includes(b.coverage.coverage_basis)&&typeof b.coverage.coverage_ratio==="number"&&Number.isFinite(b.coverage.coverage_ratio)&&b.coverage.coverage_ratio>=0&&b.coverage.coverage_ratio<=1?b.coverage:null};
}

export function savedConcernStatus(payload){
 const rows=Array.isArray(payload?.incidents)?payload.incidents.filter(r=>r&&typeof r==="object"&&!Array.isArray(r)):[];
 const n=payload?.attention?.incidents_total;
 const total=typeof n==="number"&&Number.isSafeInteger(n)&&n>=0?n:null;
 const message=total===null?"Incident total not verified. Recorded concerns are listed separately; unobserved time remains unknown.":total===0&&rows.length?"Incident total and recorded concerns differ. Unobserved time remains unknown.":total===0?"No concern recorded in the available report. Unobserved time remains unknown.":null;
 return {rows,total,message};
}
export function requiresFrozenReport(snapshot){
 const p=snapshot?.payload;
 return !!p&&(Object.hasOwn(p,"business_measurements")||Object.hasOwn(p,"wl36_source"));
}
