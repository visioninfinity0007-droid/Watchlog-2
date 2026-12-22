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
