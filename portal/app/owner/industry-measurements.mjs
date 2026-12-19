// Only verified non-negative, integral simultaneous view counts qualify.
const groups={
 dark_store:[["Packing area peak", ["packing"]], ["Dispatch area peak", ["dispatch"]], ["Order handover peak", ["order_handover"]]],
 security_company:[["Guard post peak", ["guard_post"]], ["Security gate peak", ["security_gate"]], ["Equipment area peak", ["equipment_area"]]],
 site_association:[["Common area peak", ["common_area"]], ["Waste collection area peak", ["waste_collection"]], ["Access road peak", ["access_road"]]],
 office:[["Reception peak",["reception"]],["Workspace peak",["workspace","office_floor"]],["Meeting room peak",["meeting_area"]]],
 school:[["Gate-area peak",["school_gate","main_gate","entrance"]],["Classroom peak",["classroom"]],["Common-area peak",["common_area","cafeteria","library","sports_area"]]],
 restaurant:[["Dining-view peak",["dining","dining_floor","outdoor_seating"]],["Kitchen-view peak",["kitchen"]],["Service-area peak",["service_area","cashier"]]],
 retail:[["Sales-floor peak",["sales_floor"]],["Product-area peak",["product_zone","promotional_zone"]],["Checkout-area peak",["checkout","checkout_till","queue_area","queue"]]],
 factory:[["Production-area peak",["production_zone","assembly"]],["Packing-area peak",["packing"]],["Dispatch-area peak",["dispatch","finished_goods"]]],
 warehouse:[["Receiving-area peak",["receiving"]],["Loading-dock peak",["loading_dock","loading"]],["Dispatch-area peak",["dispatch"]]],
 general:[["Entrance-area peak",["entrance"]],["Reception-area peak",["reception"]],["Common-area peak",["general","common_area"]]]
};
export function industryMetrics(profile,data){
 const slots=new Set((data?.hour_slots||[]).map(s=>s.key));
 const rooms=Array.isArray(data?.rooms)?data.rooms:[];
 return (groups[profile]||groups.general).map(([label,purposes])=>{
  let best=null;
  for(const room of rooms){
   if(!purposes.includes(room.purpose))continue;
   for(const [key,v] of Object.entries(room.hours||{})){
    if(!slots.has(key)||!Number.isInteger(v?.max)||v.max<0)continue;
    if(!best||v.max>best.value)best={value:v.max,room:room.room};
   }
  }
  return {label,value:best?best.value:null,note:best?"People seen at once in "+best.room+" (one view)":rooms.some(r=>purposes.includes(r.purpose))?"Area mapped; no verified count for this period":"No matching measured camera role returned"};
 });
}

export function dateKey(value){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const time=Date.parse(value+"T00:00:00Z");
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
export function safeRows(data,siteId,days,end){
 if(!dateKey(end)||![7,30].includes(days)||data?.schema!=="room-occupancy-period-v2"||data.site_id!==siteId||
   typeof data.schedule_configured!=="boolean"||!Array.isArray(data.days)||data.days.length>days)return false;
 const scoped=r=>r&&typeof r==="object"&&!Array.isArray(r)&&(!("site_id" in r)||r.site_id===siteId);
 return (!data.end_date||data.end_date===data.days.at(-1)?.date)&&data.days.every((row,i)=>
   scoped(row)&&dateKey(row.date)&&row.date<=end&&(!i||row.date>data.days[i-1].date)&&Array.isArray(row.views)&&
   row.views.every(v=>scoped(v)&&(v.peak===null||Number.isSafeInteger(v.peak)&&v.peak>=0)&&
    (v.confirmed_hours===undefined||Number.isSafeInteger(v.confirmed_hours)&&v.confirmed_hours>=0&&
      (v.confirmed_hours>0)===(v.peak!==null)))&&
   new Set(row.views.map(v=>v.camera_id).filter(Boolean)).size===row.views.filter(v=>v.camera_id).length);
}

export function periodRows(rows,days,end,calendar){
 const start=calendar?new Date(Date.parse(end+"T00:00:00Z")-(days-1)*86400000).toISOString().slice(0,10):"";
 return {start,rows:rows.filter(row=>row.date<=end&&(!calendar||row.date>=start))};
}
