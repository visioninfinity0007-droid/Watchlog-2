// A confirmed source contact is not evidence of complete business records.
export function warehouseProfile(profile){return profile==="warehouse"||profile==="dark_store";}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const states={not_run:["Awaiting first source contact","unknown"],ok:["Source contact recorded","neutral"],retry:["Source contact needs retry","warn"],blocked:["Source connection requires attention","warn"],invalid_contract:["Source records require validation","warn"]};
export function warehouseHealth(data){
 if(!Array.isArray(data))return null;
 const seen=new Set(),rows=[];
 for(const row of data){
  if(!row||typeof row.id!=="string"||!uuid.test(row.id)||seen.has(row.id)||typeof row.enabled!=="boolean"||!Object.hasOwn(states,row.state)||row.source_window_completeness!=="unknown")return null;
  seen.add(row.id);
  const stamp=typeof row.last_success==="string"&&/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(row.last_success)?Date.parse(row.last_success):NaN;
  const lastSuccess=Number.isFinite(stamp)?new Date(stamp).toISOString():null;
  const status=!row.enabled?["Not enabled","unknown"]:row.state==="ok"&&!lastSuccess?["Source contact not confirmed","unknown"]:states[row.state];
  rows.push({id:row.id,label:status[0],tone:status[1],lastSuccess});
 }
 return rows;
}
export function sourceContactLabel(value,timezone){
 if(!value)return "Last confirmed source contact: not available";
 try{return "Last confirmed source contact: "+new Intl.DateTimeFormat("en-GB",{timeZone:timezone||"UTC",dateStyle:"medium",timeStyle:"short"}).format(new Date(value))+(timezone?" (site time)":" (UTC)");}
 catch{return "Last confirmed source contact: "+value+" (UTC)";}
}
