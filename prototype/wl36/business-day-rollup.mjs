// WL-36 candidate. Only trusted, server-verified, exact business-day partitions are accepted.
export function aggregateDay({tenantId,siteId,category,configVersion,businessDate,windows,partitions,receipts,metricSpecs}){
 const fail=m=>{throw Error(m)},time=s=>{const x=Date.parse(s);if(!Number.isFinite(x))fail("invalid timestamp");return x},valid=s=>typeof s==="string"&&s.length>0;
 if(![tenantId,siteId,category,configVersion,businessDate].every(valid)||!/^\d{4}-\d{2}-\d{2}$/.test(businessDate))fail("invalid day scope");
 if(!Array.isArray(windows)||!windows.length||!Array.isArray(partitions)||!Array.isArray(receipts)||!Array.isArray(metricSpecs))fail("invalid inputs");
 const normalized=windows.map(w=>({start:time(w.startUtc),end:time(w.endUtc)})).sort((a,b)=>a.start-b.start);
 if(normalized.some((w,i)=>w.end<=w.start||(i>0&&normalized[i-1].end>w.start)))fail("invalid business windows");
 const plans=partitions.map(p=>({start:time(p.startUtc),end:time(p.endUtc)})).sort((a,b)=>a.start-b.start);
 let j=0;
 for(const w of normalized){
  let cursor=w.start;
  while(cursor<w.end){const p=plans[j++];if(!p||p.start!==cursor||p.end<=p.start||p.end>w.end||p.end-p.start>3600000||Math.floor(p.start/3600000)!==Math.floor((p.end-1)/3600000))fail("partitions do not exactly cover business windows");cursor=p.end}
 }
 if(j!==plans.length)fail("extra partitions");
 const key=(s,e)=>s+":"+e;
 const expected=new Set(plans.map(p=>key(p.start,p.end))),actual=new Map(),incidents=new Map(),specs=new Map(metricSpecs.map(m=>[m.key,m]));
 if(specs.size!==metricSpecs.length||metricSpecs.some(s=>!valid(s.key)||!valid(s.unit)||!["peak","sample_mean","distinct_events"].includes(s.aggregation)))fail("invalid metric specifications");
 for(const r of receipts){
  const k=key(time(r.startUtc),time(r.endUtc));
  if(!expected.has(k)||actual.has(k))fail("duplicate or foreign partition");
  if(r.tenantId!==tenantId||r.siteId!==siteId||r.category!==category||r.configVersion!==configVersion||r.businessDate!==businessDate||!valid(r.receiptId)||!valid(r.inputRevision)||!["complete","provisional","unavailable"].includes(r.status))fail("receipt scope mismatch");
  if(!Array.isArray(r.metrics)||new Set(r.metrics.map(m=>m.key)).size!==r.metrics.length)fail("duplicate metric");
  for(const m of r.metrics){
   const s=specs.get(m.key);
   if(!s||m.unit!==s.unit||m.aggregation!==s.aggregation||!["qualified","unknown"].includes(m.status))fail("metric contract mismatch");
   if(m.status==="unknown"){if(m.value!==null)fail("unknown nonnull");continue}
   if(!Number.isFinite(m.value)||m.value<0)fail("invalid metric value");
   if(s.aggregation==="sample_mean"&&(!Number.isInteger(m.sampleCount)||m.sampleCount<=0))fail("invalid weight");
   if(s.aggregation==="distinct_events"&&(!Array.isArray(m.eventKeys)||!m.eventKeys.every(valid)||new Set(m.eventKeys).size!==m.eventKeys.length||m.eventKeys.length!==m.value))fail("invalid event provenance");
  }
  for(const incident of r.incidents||[]){
   if(!valid(incident.id)||!["low","medium","high"].includes(incident.severity)||!Array.isArray(incident.evidenceIds)||!incident.evidenceIds.length||!incident.evidenceIds.every(valid))fail("invalid incident");
   const prior=incidents.get(incident.id),rank={low:1,medium:2,high:3};
   incidents.set(incident.id,{id:incident.id,severity:prior&&rank[prior.severity]>rank[incident.severity]?prior.severity:incident.severity,evidenceIds:[...new Set([...(prior?.evidenceIds||[]),...incident.evidenceIds])]});
  }
  actual.set(k,r);
 }
 const inputs=plans.map(p=>{const r=actual.get(key(p.start,p.end));return {startUtc:new Date(p.start).toISOString(),endUtc:new Date(p.end).toISOString(),status:r?.status||"missing",receiptId:r?.receiptId||null,inputRevision:r?.inputRevision||null}});
 const allComplete=inputs.every(p=>p.status==="complete");
 const metrics=metricSpecs.map(s=>{
  const rows=[...actual.values()].map(r=>r.metrics.find(m=>m.key===s.key)).filter(m=>m?.status==="qualified");
  let observed=null,denominator=null;
  if(rows.length){
   if(s.aggregation==="peak")observed=Math.max(...rows.map(m=>m.value));
   if(s.aggregation==="sample_mean"){denominator=rows.reduce((n,r)=>n+r.sampleCount,0);observed=rows.reduce((n,r)=>n+r.value*r.sampleCount,0)/denominator;}
   if(s.aggregation==="distinct_events")observed=new Set(rows.flatMap(r=>r.eventKeys)).size;
  }
  const qualified=allComplete&&rows.length===plans.length;
  return {key:s.key,unit:s.unit,aggregation:s.aggregation,status:qualified?"qualified":"unknown",value:qualified?observed:null,observedPartial:qualified?null:observed,sampleCount:denominator,qualifiedPartitions:rows.length};
 });
 return {tenantId,siteId,category,configVersion,businessDate,status:allComplete&&metrics.every(m=>m.status==="qualified")?"complete":"provisional",inputs,metrics,incidents:[...incidents.values()]};
}
