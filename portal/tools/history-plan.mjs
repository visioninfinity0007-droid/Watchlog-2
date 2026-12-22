// Offline inventory only. A review receipt must come from the authorized service.
// Input: one scoped camera inventory and metadata records for at most one UTC day.
const slot=900000;
function check(ok,message){if(!ok)throw Error(message)}
const valid=x=>typeof x==="string"&&x.trim()===x&&x.length>0;
function instant(x){
 if(typeof x!=="string"||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(x))return NaN;
 const day=x.slice(0,10),start=Date.parse(day+"T00:00:00Z");
 return Number.isFinite(start)&&new Date(start).toISOString().startsWith(day)?Date.parse(x):NaN;
}
export function historyPlan({tenant,site,from,to,cameras,events,checkpoint=[]}){
 const start=instant(from),end=instant(to);
 check(valid(tenant)&&valid(site)&&start%slot===0&&end%slot===0&&end>start&&end-start<=96*slot,"invalid scope or interval");
 check(Array.isArray(cameras)&&cameras.length&&cameras.length<=128&&Array.isArray(events)&&events.length<=50000,"batch limit");
 const scope=r=>r.tenant===tenant&&r.site===site;
 const map=new Map(),physical=new Set(),seen=new Map(),intervals=new Map();
 for(const c of cameras){
   const pair=JSON.stringify([c.recorder,c.channel]);
   check(scope(c)&&valid(c.id)&&valid(c.recorder)&&Number.isSafeInteger(c.channel)&&c.channel>0&&!map.has(c.id)&&!physical.has(pair),"invalid camera scope");
   map.set(c.id,c);physical.add(pair);
 }
 let duplicates=0,held=0;
 for(const e of events){
   const c=map.get(e.camera),ms=instant(e.captured);
   check(scope(e)&&c&&e.recorder===c.recorder&&e.channel===c.channel&&valid(e.id)&&ms>=start&&ms<end,"invalid evidence scope");
   const fingerprint=JSON.stringify([c.id,e.captured,e.available]);
   if(seen.has(e.id)){check(seen.get(e.id)===fingerprint,"conflicting event");duplicates++;continue}
   seen.set(e.id,fingerprint);
   if(c.selected!==true||c.excluded!==false||e.available!==true){held++;continue}
   const t=Math.floor(ms/slot)*slot;
   if(!intervals.has(t))intervals.set(t,[]);
   intervals.get(t).push({camera:c.id,recorder:c.recorder,channel:c.channel,id:e.id,captured:e.captured});
 }
 const expected=cameras.filter(c=>c.selected===true&&c.excluded===false).map(c=>c.id).sort();
 check(Array.isArray(checkpoint)&&checkpoint.length<=(end-start)/slot,"invalid checkpoint size");
 const prior=new Map(),receipts=new Set();
 for(const row of checkpoint){
   check(scope(row)&&!prior.has(row.key)&&["pending","failed","reviewed","missing","changed"].includes(row.state),"invalid checkpoint");
   check(row.key===JSON.stringify([tenant,site,row.time]),"checkpoint time mismatch");
   if(row.state==="reviewed"){
     check(valid(row.receipt)&&!receipts.has(row.receipt),"invalid or reused receipt");
     receipts.add(row.receipt);
   }
   prior.set(row.key,row);
 }
 const rows=[];
 for(let t=start;t<end;t+=slot){
   const time=new Date(t).toISOString(),key=JSON.stringify([tenant,site,time]),old=prior.get(key);
   const refs=(intervals.get(t)||[]).sort((a,b)=>instant(a.captured)-instant(b.captured)||a.id.localeCompare(b.id));
   const present=new Set(refs.map(r=>r.camera));
   const missingCameras=expected.filter(id=>!present.has(id));
   const coverage=!expected.length?"unconfigured":!present.size?"missing":missingCameras.length?"partial":"complete";
   const same=old&&JSON.stringify(old.refs)===JSON.stringify(refs)&&JSON.stringify(old.expected)===JSON.stringify(expected);
   let state=!refs.length?"missing":!old?"pending":!same?"changed":old.state;
   if(state==="missing"&&refs.length)state="changed";
   rows.push({tenant,site,key,time,state,refs,expected:[...expected],missingCameras,coverage,...(state==="reviewed"?{receipt:old.receipt}:{})});
   prior.delete(key);
 }
 check(!prior.size,"checkpoint outside batch");
 return {rows,held,duplicates};
}

// Dry run only. A saved review is not an hourly business receipt.
// A purpose must have explicit scope, approval period and revision.
// An expired purpose never authorizes partial use of a quarter.
export function historicalCoverage(input,assignments=[]){
 const {rows}=historyPlan(input);
 const {tenant,site,cameras}=input;
 check(Array.isArray(assignments)&&assignments.length<=128,"assignment limit");
 const plans=new Map(),inventory=new Map(cameras.map(c=>[c.id,c]));
 for(const p of assignments){
   const c=inventory.get(p.camera);
   check(c&&c.selected===true&&c.excluded===false&&p.tenant===tenant&&p.site===site&&
     p.recorder===c.recorder&&p.channel===c.channel&&!plans.has(c.id)&&valid(p.objective)&&
     valid(p.revision)&&p.approved===true&&instant(p.from)<instant(p.to),"invalid camera assignment");
   plans.set(c.id,p);
 }
 const hours=[];
 for(let i=0;i<rows.length;i+=4){
   const part=rows.slice(i,i+4);
   const cameras=part[0].expected.map(camera=>{
     const p=plans.get(camera);
     const intervals=part.map(row=>{
       const at=instant(row.time);
       const captured=row.refs.filter(r=>r.camera===camera).length;
       const assigned=!!p&&instant(p.from)<=at&&instant(p.to)>=at+slot;
       return {time:row.time,captured,assigned,review:captured?row.state:"missing"};
     });
     return {camera,intervals,objective:p?.objective??null,revision:p?.revision??null,
       captured:intervals.filter(x=>x.captured>0).length,
       assigned:intervals.filter(x=>x.assigned).length};
   });
   const reasons=[];
   if(part.length!==4)reasons.push("partial_window");
   if(!cameras.length)reasons.push("no_selected_views");
   if(cameras.some(c=>c.captured<part.length))reasons.push("missing_images");
   if(cameras.some(c=>c.assigned<part.length))reasons.push("purpose_unconfirmed");
   if(part.some(x=>x.state==="changed"))reasons.push("changed_inputs");
   if(part.some(x=>x.state==="failed"))reasons.push("review_failed");
   if(part.some(x=>x.state!=="reviewed"))reasons.push("review_incomplete");
   hours.push({from:part[0].time,to:new Date(instant(part.at(-1).time)+slot).toISOString(),cameras,reasons});
 }
 return hours;
}

// Metadata-only handoff. Never calls a reviewer or creates a review receipt.
// UTC boundaries prevent four adjacent quarters across two hours being grouped.
export function planReviewDay(input,assignments,shortlist,asOf){
 const now=instant(asOf),start=instant(input.from),end=instant(input.to);
 check(Number.isFinite(now)&&start%(4*slot)===0&&end%(4*slot)===0&&end<=now,"completed UTC hours required");
 check(Array.isArray(shortlist)&&shortlist.length>0&&new Set(shortlist).size===shortlist.length&&
  shortlist.every(id=>input.cameras.some(c=>c.id===id)),"unknown or duplicate shortlist");
 const allowed=new Set(shortlist);
 const scoped={...input,cameras:input.cameras.map(c=>({...c,selected:c.selected===true&&allowed.has(c.id)}))};
 const hours=historicalCoverage(scoped,assignments),{rows}=historyPlan(scoped);
 const groups=hours.map((h,i)=>{
  const slots=rows.slice(i*4,i*4+4);
  const quarters=slots.map((row,j)=>{
   const blocked=instant(row.time)<now-48*4*slot?"historical_hold":
    row.state!=="pending"?row.state:h.cameras.some(c=>!c.intervals[j].assigned)?"purpose_unconfirmed":null;
   const refs=[];
   if(!blocked)for(const camera of row.expected){
    const views=row.refs.filter(x=>x.camera===camera);
    if(!views.length)continue;
    refs.push(views[0]);
    if(instant(views.at(-1).captured)-instant(views[0].captured)>=300000)refs.push(views.at(-1));
   }
   const batches=[];
   for(let k=0;k<refs.length;k+=6)batches.push(refs.slice(k,k+6));
   return {time:row.time,blocked,coverage:row.coverage,missing:row.missingCameras,batches};
  });
  return {from:h.from,quarters,reasons:h.reasons,requiresServerReceipt:true};
 });
 return {site:input.site,tenant:input.tenant,groups,expected:rows.length,reviewed:rows.filter(x=>x.state==="reviewed").length,
  missing:rows.filter(x=>x.state==="missing").length,publishable:false};
}
