export function frozenBusinessMeasurements(snapshot,siteId){
 const p=snapshot?.payload||{},b=p.business_measurements;
 if(!b||b.schema!=="business-measurements-v1"||b.site_id!==siteId||b.date!==snapshot.report_date||b.date!==p.meta?.date||!Array.isArray(b.measurements))return null;
 return {date:b.date,rows:b.measurements.filter(r=>r&&typeof r.label==="string"&&r.label&&typeof r.unit==="string"&&r.unit&&typeof r.denominator_unit==="string"&&r.denominator_unit&&typeof r.value==="number"&&Number.isFinite(r.value)&&r.value>=0&&Number.isSafeInteger(r.denominator)&&r.denominator>0),coverage:b.coverage||null};
}
