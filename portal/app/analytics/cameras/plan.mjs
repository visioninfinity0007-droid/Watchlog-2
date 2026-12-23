// Camera labels are hints only. A saved rule and an approved attendance source
// have independent lifecycles. Never write a setting from a suggested use.
export const uses={
 attendance:["Attendance review","Compare the clock-in point with the approved register. A camera cannot certify attendance or hours worked."],
 flow:["Entry and exit","Confirm which direction leads inside. Compare a counted crossing in each direction with the gate log."],
 visitors:["Visitor desk","Use the register for arrivals and departures. Compare waiting activity separately."],
 vehicles:["Vehicles","Confirm the gate or parking boundary. Compare arrivals and departures with the vehicle log."],
 loading:["Loading & dispatch","Check movement against dispatch slips."],
 stock:["Warehouse & packing","Compare stock movements with the warehouse log."],
 floor:["Work areas","Check area activity against the shift plan. A sighting does not establish individual productivity."],
 review:["Needs a location","Confirm the physical input and give it a unique area name before selecting a measurement."],
 excluded:["Excluded","This area is private."]
};
const rules={
 line_crossing:"Crossings",visitor_flow:"People flow",vehicle_flow:"Vehicle flow",vehicle_activity:"Vehicle activity",
 occupancy:"Occupancy",queue_wait:"Waiting",zone_entry:"Area entry",zone_exit:"Area exit",zone_dwell:"Time in area",
 zone_presence:"Presence",zone_absence:"Absence",schedule_activity:"Scheduled activity",zone_activity:"Area activity",
 after_hours:"After hours",boundary_monitoring:"Boundary",dwell:"Time in area"
};
export function ruleName(rule){return Object.hasOwn(rules,rule.analytic_key)?rules[rule.analytic_key]:Object.hasOwn(rules,rule.rule_type)?rules[rule.rule_type]:"Other rule"}
function suggest(name,purpose){
 const text=String(name||"").toLowerCase().replace(/[_./-]+/g," ");
 if(/\b(wash\s*room|toilet|restroom|locker room|changing room)\b/.test(text))return ["excluded"];
 const labels=[];
 if(/\b(att|attendance|biometric|time)\s*(machine|office|terminal|clock|desk)\b|\bclock\s*in\b/.test(text))labels.push("attendance");
 if(/\b(gate|entrance|entry|exit|turnstile)\b/.test(text))labels.push("flow");
 if(/\b(reception|visitor|front desk)\b/.test(text))labels.push("visitors");
 if(/\b(parking|gate|vehicle|driveway|car park)\b/.test(text))labels.push("vehicles");
 if(/\b(loading|dispatch|receiving|dock)\b/.test(text))labels.push("loading");
 if(/\b(warehouse|wh|store|stock|finish(?:ed)? goods|packing)\b/.test(text))labels.push("stock");
 if(/\b(assembly|assy|moulding|molding|finishing|mixing|printing|production|deptt|department|work\s*shop|machine|extruder|dipping|coating|autoclave|cnc|crusher)\b/.test(text)&&!labels.includes("attendance"))labels.push("floor");
 if(!labels.length){
   const areas={entrance:["flow"],exit:["flow"],gate:["flow","vehicles"],reception:["visitors"],parking:["vehicles"],loading_dock:["loading"],dispatch:["loading"],storage:["stock"],production_zone:["floor"],assembly:["floor"]};
   if(Object.hasOwn(areas,purpose))return areas[purpose];
 }
 return labels.length?labels:["review"];
}
const tagged=(x,site,tenant)=>x&&(!Object.hasOwn(x,"site_id")||x.site_id===site)&&(!x.site?.id||x.site.id===site)&&(!Object.hasOwn(x,"tenant_id")||x.tenant_id===tenant);
const unique=xs=>Array.isArray(xs)&&xs.every(x=>typeof x?.id==="string"&&x.id.trim())&&new Set(xs.map(x=>x.id)).size===xs.length;
export function buildPlan(board,studio,id){
 const site=board?.sites?.[0],asOf=Date.parse(board?.as_of);
 if(!id||!Number.isFinite(asOf)||!Array.isArray(board.sites)||board.sites.length!==1||site?.site_id!==id||!site.tenant_id||!unique(site.recorders)||
    !Number.isSafeInteger(site.unassigned)||site.unassigned<0)throw Error();
 const matches=Array.isArray(studio?.sites)?studio.sites.filter(s=>s?.id===id):[];
 const config=matches.length===1&&tagged(matches[0],id,site.tenant_id)&&unique(matches[0].cameras)?matches[0]:null;
 const settings=new Map((config?.cameras||[]).map(c=>[c.id,c]));
 const rows=[],seen=new Set();
 for(const [index,r] of site.recorders.entries()){
   if(!tagged(r,id,site.tenant_id)||!unique(r.cameras))throw Error();
   const channels=new Set(),age=asOf-Date.parse(r.checked);
   const connected=age>=0&&age<=900000&&typeof r.connected==="boolean"?r.connected:null;
   for(const c of r.cameras){
     const channel=String(c.physical||c.channel||"").trim();
     const key=/^\d+$/.test(channel)?String(Number(channel)):channel.toLowerCase();
     if(!channel||!tagged(c,id,site.tenant_id)||(c.recorder_id!=null&&c.recorder_id!==r.id)||seen.has(c.id)||channels.has(key)||typeof c.monitored!=="boolean")throw Error();
     seen.add(c.id);channels.add(key);
     const meta=settings.get(c.id);
     const known=!!(tagged(meta,id,site.tenant_id)&&(meta.recorder_id==null||meta.recorder_id===r.id)&&Array.isArray(meta.rules)&&
       meta.rules.every(x=>tagged(x,id,site.tenant_id)&&(x.camera_id==null||x.camera_id===c.id)&&typeof x.enabled==="boolean"));
     const purpose=known?meta.purpose:null;
     const labels=c.excluded!==false?["excluded"]:suggest(c.name,purpose);
     const restricted=labels.includes("excluded"),ageImage=asOf-Date.parse(c.capture);
     const imageState=restricted?"restricted":!(ageImage>=0)?"unknown":ageImage<=86400000?"recent":"older";
     const rules=known&&!restricted?meta.rules:null;
     rows.push({id:c.id,open:c.open,recorder:r.id,number:index+1,channel,name:restricted?"Restricted channel":c.name||"Unnamed camera",labels,restricted,connected,
       clock:labels.includes("attendance")&&/machine|terminal|clock/i.test(c.name),monitored:c.monitored,primary:r.primary===true,device:r.name||"Recorder "+(index+1),
       imageState,recent:imageState==="recent",staleSync:!(asOf>=Date.parse(r.sync)&&asOf-Date.parse(r.sync)<=86400000),
       purpose:restricted?null:purpose,rules,canEdit:!!rules&&studio?.can_manage===true&&c.monitored,
       activity:!!rules?.some(r=>r.enabled)&&meta.analytics_enabled===true&&config.operations_runtime_enabled===true&&c.monitored,
       mismatch:labels.includes("attendance")&&purpose==="reception"});
   }
 }
 return {rows,site,asOf,runtime:typeof config?.operations_runtime_enabled==="boolean"?config.operations_runtime_enabled:null,hasSettings:!!config,unassigned:site.unassigned};
}

export function recorderMap(plan){
 const groups=new Map(plan.site.recorders.map((r,i)=>[r.id,{id:r.id,number:i+1,name:r.name,channels:[]}]));
 for(const c of plan.rows)groups.get(c.recorder).channels.push(c);
 return Array.from(groups.values(),g=>{
   const channels=g.channels.sort((a,b)=>a.channel.localeCompare(b.channel,"en",{numeric:true}));
   const first=channels[0],usable=channels.filter(c=>!c.restricted);
   return {...g,connection:first?.connected??null,stale:first?.staleSync??true,
     selected:channels.filter(c=>c.monitored).length,eligible:usable.length,
     recent:usable.filter(c=>c.recent).length};
 });
}

export const statuses={all:"Any status",on:"Selected",off:"Not selected",recent:"Recent view",rule:"Enabled rule",check:"Needs checks"};
export function planFilters(q,recorders,rows=[]){
 const one=(key,fallback)=>q.has(key)?q.getAll(key).length===1?q.get(key):null:fallback;
 const task=one("use","all"),device=one("recorder",""),filter=one("cameraStatus","all");
 if((task!=="all"&&!Object.hasOwn(uses,task))||!Object.hasOwn(statuses,filter)||
    (device!==""&&!recorders.some(r=>r.id===device)))return null;
 if(q.has("viewCamera")){
  const focus=rows.find(c=>c.id===one("viewCamera",null)&&!c.restricted&&c.labels.includes(task));
  if(!focus||device||filter!=="all")return null;
  return {task,device,filter,focus};
 }
 return {task,device,filter};
}
export function planUrl(href,site,task,device,filter,clear=false){
 const url=new URL(href);
 if(clear)url.searchParams.delete("viewCamera");
 url.searchParams.set("site",site);
 for(const [key,value,empty] of [["use",task,"all"],["recorder",device,""],["cameraStatus",filter,"all"]]){
   if(value===empty)url.searchParams.delete(key);
   else url.searchParams.set(key,value);
 }
 return url.href;
}
