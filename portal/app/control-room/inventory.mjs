// The monitoring subset drives previews and refresh requests. Inventory is read only.
export function inventory(ctx,site,recorders){
 const rows=ctx?.cameras;
 if(!site||ctx?.site?.id!==site||!Array.isArray(rows)||!Array.isArray(recorders))return null;
 const map=new Map(),ids=new Set(),channels=new Set();
 for(const r of recorders){
  if(!r?.id||map.has(r.id)||(r.site_id&&r.site_id!==site))return null;
  map.set(r.id,{id:r.id,name:r.name||"Recorder "+(map.size+1),count:0});
 }
 const list=[];
 for(const c of rows){
  if(!c?.id||ids.has(c.id)||(c.site_id&&c.site_id!==site)||typeof c.monitor!=="boolean")return null;
  const group=map.get(c.recorder_id);
  if(c.recorder_id&&!group)return null;
  const channel=String(c.channel??"").trim();
  const identity=JSON.stringify([c.recorder_id,/^\d+$/.test(channel)?String(Number(channel)):channel]);
  if(!channel||channels.has(identity))return null;
  channels.add(identity);ids.add(c.id);
  if(group)group.count++;
  const signal=!c.monitor?"Not monitored":ctx.connectivity?.agent_online!==true||c.stale===true?"Unconfirmed":
   ({working:"Online",disconnected:"Offline",no_camera:"No signal"})[c.signal_status]||"Unconfirmed";
  list.push({id:c.id,name:c.name||"Camera "+channel,channel,recorder:group?.id||"",device:group?.name||"Check assignment",signal});
 }
 const order=new Intl.Collator("en",{numeric:true});
 list.sort((a,b)=>order.compare(a.device,b.device)||order.compare(a.channel,b.channel));
 return {list,devices:[...map.values()].sort((a,b)=>order.compare(a.name,b.name))};
}
export function filterList(list,device,status,query){
 const q=query.trim().toLowerCase();
 return list.filter(c=>(!device||device===c.recorder)&&(!status||status===c.signal||status==="Needs attention"&&["Offline","No signal","Unconfirmed"].includes(c.signal))&&
  [c.name,c.device,"Channel "+c.channel].join(" ").toLowerCase().includes(q));
}
