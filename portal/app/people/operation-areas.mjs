const definitions=[
 ["floor","Production","Shift log"],
 ["stock","Warehouse & packing","Stock register"],
 ["loading","Loading & dispatch","Dispatch slips"],
 ["vehicles","Vehicles & parking","Vehicle log"],
 ["flow","Gate traffic","Gate register"]
];

export function operationAreas(board){
 if(!board||!Array.isArray(board.rows))return null;
 return definitions.map(([key,label,source])=>{
   const candidates=board.rows.filter(c=>!c.restricted&&c.labels.includes(key));
   const selected=candidates.filter(c=>c.monitored);
   const recent=selected.filter(c=>c.imageState==="recent").length;
   const old=selected.filter(c=>c.imageState==="older").length;
   const unknown=selected.length-recent-old;
   const offline=selected.some(c=>c.connected===false);
   const verify=selected.some(c=>c.connected==null||c.staleSync);
   const status=!candidates.length?"Location needed":!selected.length?"No views selected":
     offline?"Check connection":verify?"Check recorder":unknown?"Coverage unknown":old?"Coverage out of date":"Recent coverage";
   return {views:selected.map(c=>({id:c.id,name:c.name,device:c.device,channel:c.channel,imageState:c.imageState,connected:c.connected,stale:c.staleSync})),rules:selected.length&&selected.every(c=>Array.isArray(c.rules))?selected.filter(c=>c.rules.some(rule=>rule.enabled)).length:null,key,label,source,status,selected:selected.length,total:candidates.length,recent,old,unknown,offline,verify};
 });
}
