const categories={visitor:"Visitor",temporary_worker:"Temporary worker",contractor:"Contractor",recruitment:"Recruitment",other:"Other"};
const count=n=>Number.isSafeInteger(n)&&n>=0;
export function visitReportLines(snapshot,site){
 const p=snapshot?.payload;
 if(!p||!Object.hasOwn(p,"visit_register"))return [];
 const b=p.visit_register,unknown=["Register closure was not confirmed when this report was saved. Visit counts are unknown."];
 if(!b||b.schema!=="visit-register-report-v1"||b.site_id!==site||b.date!==snapshot.report_date||b.date!==p.meta?.date||(snapshot.site_id!=null&&snapshot.site_id!==site)||(p.meta?.site_id!=null&&p.meta.site_id!==site)||!["reviewed","incomplete"].includes(b.status))return unknown;
 const n=b.recorded_visits,o=b.open_visits,c=b.categories;
 if(!count(n)||!count(o)||o>n||!c||typeof c!=="object"||Array.isArray(c)||Object.keys(c).length!==Object.keys(categories).length||!Object.keys(categories).every(k=>Object.hasOwn(c,k)&&count(c[k]))||Object.values(c).reduce((a,v)=>a+v,0)!==n||(b.status==="reviewed"&&o!==0))return unknown;
 return [b.status==="reviewed"?"Reviewed register":"Incomplete register; recorded entries only",`Recorded visits: ${n}`,`Open visit records: ${o}`,...Object.entries(categories).map(([k,v])=>v+": "+c[k]),"Register entries are not unique people, staff attendance or camera measurements."];
}
