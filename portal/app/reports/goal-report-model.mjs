const names={register_closed_days:"Register closure target",register_reviewed_days:"Reviewed register target"};
const count=n=>Number.isSafeInteger(n)&&n>=0;
export function goalReportLines(snapshot,site){
 const p=snapshot?.payload;
 if(!p||!Object.hasOwn(p,"management_goals"))return [];
 const b=p.management_goals,unknown=["Management goal results are not confirmed for this saved report."];
 if(!b||b.schema!=="management-goal-report-v1"||b.site_id!==site||b.date!==snapshot.report_date||b.date!==p.meta?.date||(snapshot.site_id!=null&&snapshot.site_id!==site)||(p.meta?.site_id!=null&&p.meta.site_id!==site)||b.status!=="saved"||!Array.isArray(b.goals)||b.goals.length>2)return unknown;
 const seen=new Set(),lines=[];
 for(const g of b.goals){
  if(!g||!Object.hasOwn(names,g.metric)||seen.has(g.metric)||![1,7,30].includes(g.period_days)||!count(g.revision)||g.revision===0||!count(g.target)||g.target<1||g.target>g.period_days||!count(g.observed_days)||g.observed_days>g.period_days)return unknown;
  seen.add(g.metric);
  if(g.status==="collecting"&&g.actual===null){lines.push(names[g.metric]+": Collecting ("+g.observed_days+" of "+g.period_days+" scheduled days)");continue;}
  if(!count(g.actual)||g.actual>g.period_days||g.observed_days!==g.period_days||g.period_end!==b.date||g.status!==(g.actual>=g.target?"met":"below_target"))return unknown;
  lines.push(names[g.metric]+": "+g.actual+" of "+g.target+" target days ("+g.period_days+" scheduled days) - "+(g.status==="met"?"Met":"Below target"));
 }
 return lines.length?[...lines,"Targets describe recorded register closeouts, not attendance or staff productivity."]:["No approved active management goals for this saved date."];
}
