const dayPattern=/^\d{4}-\d{2}-\d{2}$/;
const count=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const date=(s)=>typeof s==="string"&&dayPattern.test(s)&&Number.isFinite(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
export function validSavedPeriod(p,site,days){
 if(!p||p.schema!=="saved-report-period-v1"||p.site_id!==site||![7,30].includes(days)||p.days_requested!==days||!date(p.end_date)||!Array.isArray(p.days)||p.days.length!==days||!count(p.saved_days,days)||!count(p.qualified_days,p.saved_days)||!count(p.completed_scheduled_days,days))return false;
 const rows=p.days;
 return rows.every((d,i)=>d&&date(d.date)&&Date.parse(p.end_date)-Date.parse(d.date)===i*86400000&&["missing","provisional","unqualified","reviewed"].includes(d.status)&&Array.isArray(d.measurements)&&
  (d.status==="missing"?d.report_id===null&&d.measurements.length===0:typeof d.report_id==="string"&&d.report_id.length>0&&Number.isSafeInteger(d.revision)&&d.revision>0)&&
  d.measurements.every(r=>r&&["label","unit","denominator_unit"].every(k=>typeof r[k]==="string"&&r[k].trim())&&typeof r.value==="number"&&Number.isFinite(r.value)&&r.value>=0&&r.value<=Number.MAX_SAFE_INTEGER&&Number.isSafeInteger(r.denominator)&&r.denominator>0))&&
  rows.filter(d=>d.report_id!==null).length===p.saved_days&&rows.filter(d=>d.measurements.length>0).length===p.qualified_days;
}
