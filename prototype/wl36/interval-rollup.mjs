// WL-36 isolated candidate reducer. Input receipts must be validated by the server; this is not a production writer.
export function aggregateHour({tenantId,siteId,hourStart,configVersion,category,metricSpecs,intervals}){
 const fail=m=>{throw new Error(m)};
 const parse=v=>{const t=Date.parse(v);if(!Number.isFinite(t))fail("invalid timestamp");return t};
 const nonempty=v=>typeof v==="string"&&v.length>0;
 const unique=a=>Array.isArray(a)&&new Set(a).size===a.length;
 const h=parse(hourStart);
 if(h%3600000!==0||![tenantId,siteId,category,configVersion].every(nonempty))fail("invalid hour scope");
 if(!Array.isArray(intervals)||!Array.isArray(metricSpecs)||!unique(metricSpecs.map(x=>x.key)))fail("invalid inputs");
 const specs=new Map(metricSpecs.map(s=>[s.key,s]));
 for(const s of metricSpecs)if(!nonempty(s.key)||!nonempty(s.unit)||!["peak","sample_mean","distinct_events"].includes(s.aggregation))fail("unsupported metric specification");
 const slots=new Map();
 const allEvidence=new Set();
 const incidentMap=new Map();
 for(const r of intervals){
  const t=parse(r.intervalStart);
  if(t<h||t>=h+3600000||(t-h)%900000!==0||slots.has(t))fail("duplicate or foreign interval");
  if(r.tenantId!==tenantId||r.siteId!==siteId||r.category!==category||r.configVersion!==configVersion)fail("interval scope/version mismatch");
  if(!nonempty(r.receiptId)||!["complete","partial","unavailable"].includes(r.status))fail("invalid interval receipt");
  const {expected,reviewed,unavailable}=r.evidence||{};
  if(![expected,reviewed,unavailable].every(a=>unique(a)&&a.every(nonempty)))fail("invalid evidence manifest");
  const e=new Set(expected), seen=new Set(reviewed), lost=new Set(unavailable);
  if([...seen,...lost].some(id=>!e.has(id))||reviewed.some(id=>lost.has(id)))fail("evidence outside manifest");
  if(r.status==="complete"&&(!expected.length||reviewed.length!==expected.length))fail("incomplete evidence");
  if(r.status==="unavailable"&&reviewed.length)fail("invalid unavailable interval");
  for(const id of reviewed){if(allEvidence.has(id))fail("evidence repeated across intervals");allEvidence.add(id)}
  if(!Array.isArray(r.metrics)||!unique(r.metrics.map(m=>m.key)))fail("duplicate metric");
  for(const m of r.metrics){
   const s=specs.get(m.key);
   if(!s||m.unit!==s.unit||!["qualified","unknown"].includes(m.status))fail("invalid metric scope");
   if(!unique(m.evidenceIds)||m.evidenceIds.some(id=>!seen.has(id)))fail("metric lacks authorized evidence");
   if(m.status==="unknown"){if(m.value!==null)fail("unknown must be null");continue}
   if(!m.evidenceIds.length)fail("qualified metric needs evidence");
   if(s.aggregation==="distinct_events"){
    if(!unique(m.eventKeys)||!m.eventKeys.every(nonempty)||m.value!==m.eventKeys.length)fail("invalid event count");
   }else if(!Number.isFinite(m.value)||m.value<0)fail("invalid numerical value");
   if(s.aggregation==="sample_mean"&&(!Number.isInteger(m.sampleCount)||m.sampleCount<=0||m.sampleCount>m.evidenceIds.length))fail("invalid sample denominator");
  }
  for(const incident of r.incidents||[]){
   if(!nonempty(incident.id)||!["low","medium","high"].includes(incident.severity)||!Array.isArray(incident.evidenceIds)||!incident.evidenceIds.length||incident.evidenceIds.some(id=>!seen.has(id)))fail("invalid incident");
   const prior=incidentMap.get(incident.id);
   const rank={low:1,medium:2,high:3};
   incidentMap.set(incident.id,{id:incident.id,severity:prior&&rank[prior.severity]>rank[incident.severity]?prior.severity:incident.severity,evidenceIds:[...new Set([...(prior?.evidenceIds||[]),...incident.evidenceIds])]});
  }
  slots.set(t,r);
 }
 const quarters=Array.from({length:4},(_,i)=>{const t=h+i*900000;const r=slots.get(t);return {intervalStart:new Date(t).toISOString(),status:r?.status||"missing",receiptId:r?.receiptId||null}});
 const complete=quarters.every(q=>q.status==="complete");
 const metrics=metricSpecs.map(s=>{
  const entries=[...slots.values()].map(r=>r.metrics.find(m=>m.key===s.key)).filter(m=>m?.status==="qualified");
  let observed=null,sampleCount=null,eventKeys=null;
  if(entries.length){
   if(s.aggregation==="peak")observed=Math.max(...entries.map(m=>m.value));
   if(s.aggregation==="sample_mean"){sampleCount=entries.reduce((n,m)=>n+m.sampleCount,0);observed=entries.reduce((n,m)=>n+m.value*m.sampleCount,0)/sampleCount;}
   if(s.aggregation==="distinct_events"){eventKeys=[...new Set(entries.flatMap(m=>m.eventKeys))].sort();observed=eventKeys.length;}
  }
  const qualified=complete&&entries.length===4;
  return {key:s.key,unit:s.unit,value:qualified?observed:null,observedPartial:qualified?null:observed,status:qualified?"qualified":"unknown",qualifiedIntervals:entries.length,sampleCount,eventKeys,aggregation:s.aggregation};
 });
 return {tenantId,siteId,category,configVersion,hourStart:new Date(h).toISOString(),status:complete&&metrics.every(m=>m.status==="qualified")?"complete":"provisional",quarters,metrics,incidents:[...incidentMap.values()],evidenceIds:[...allEvidence]};
}
