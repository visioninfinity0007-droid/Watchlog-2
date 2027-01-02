export const offers={
 dispatch:{label:"Loading & dispatch",purpose:"Review vehicle activity at loading bays against signed dispatch slips.",areas:["loading","staging","unloading"],hint:"loading",check:"Check the bay and vehicle are visible together. A stopped vehicle does not confirm a shipment."},
 vehicles:{label:"Vehicles & parking",purpose:"Review vehicle activity at gates and parking areas.",areas:["entry","exit","parking"],hint:"vehicles",check:"Keep one view per crossing. Check direction and blind spots before using entry or exit counts."}
};
export const states={coming:"Coming soon",available:"Available for purchase",purchased:"Purchased · setup needed",configuring:"Configuration in progress",approved:"Approved · check service",unavailable:"Temporarily unavailable",active:"Active"};
export function validPlan(d,site,module,rows){
 if(!Object.hasOwn(offers,module)||!d||d.site!==site||d.module!==module||!Object.hasOwn(states,d.state)||!Number.isSafeInteger(d.revision)||d.revision<0||!Array.isArray(d.choices))return false;
 const seen=new Set();
 for(const x of d.choices){
  if(!x||seen.has(x.camera)||!offers[module].areas.includes(x.area)||!rows.some(c=>c.id===x.camera&&!c.restricted))return false;
  seen.add(x.camera);
 }
 return true;
}
export function quote(d,count){
 if(!Number.isInteger(count)||count<0||!d||![d.base,d.rate].every(v=>Number.isFinite(v)&&v>=0)||!/^[A-Z]{3}$/.test(d.currency))return null;
 const base=Math.round(d.base*100),rate=Math.round(d.rate*100);
 return {base:base/100,rate:rate/100,total:(base+rate*count)/100,currency:d.currency};
}
export function periods(d,site,module,date,tz,rows){
 if(!d||d.site!==site||d.module!==module||d.date!==date||d.timezone!==tz||typeof d.configured!=="boolean"||!Array.isArray(d.periods)||(!d.configured&&d.periods.length))return null;
 const local=new Intl.DateTimeFormat("sv-SE",{timeZone:tz});
 const seen=new Set(),result=[];
 for(const p of d.periods){
  const c=rows.find(c=>c.id===p?.camera_id&&!c.restricted);
  const a=Date.parse(p?.first_seen),b=Date.parse(p?.last_seen),h=Date.parse(p?.hour);
  if(!c||!offers[module].areas.includes(p.area)||!(h<=a&&a<=b&&b<h+3600000)||local.format(a)!==date||local.format(b)!==date||seen.has(c.id+"/"+h))return null;
  seen.add(c.id+"/"+h);
  result.push({id:c.id,name:c.name,device:c.device,area:p.area,h,a,b,incident:typeof p.incident==="string"&&/^[1-9]\d{0,18}$/.test(p.incident)?p.incident:null});
 }
 return result;
}
