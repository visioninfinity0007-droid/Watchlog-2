// Missing measurements and unobserved periods must not become numeric zero.
export function observedCount(v){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;}
export function coverageRatio(v){return typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1?v:null;}
export function dayObservation(data,neutral){
 const office=data?.office||{};const coverage=coverageRatio(data?.coverage?.coverage_ratio??office.monitoring_coverage?.coverage_ratio);
 if(coverage===null||coverage===0)return {coverage,activity:null,afterHours:null};
 const activity=neutral? (Array.isArray(data.access_windows)?observedCount(neutral.activity):null):observedCount(office.coverage?.person_events);
 const afterHours=data.after_hours&&Object.hasOwn(data.after_hours,"count")?observedCount(data.after_hours.count):neutral?null:observedCount(office.after_hours_total);
 return {coverage,activity,afterHours};
}
export function observedPeriodSum(rows,key){
 if(!Array.isArray(rows)||!rows.length)return null;
 const values=rows.filter(r=>{const c=coverageRatio(r?.coverage_ratio);return c!==null&&c>0;}).map(r=>observedCount(r[key]));
 if(!values.length||values.some(v=>v===null))return null;
 const total=values.reduce((a,b)=>a+b,0);return observedCount(total);
}
