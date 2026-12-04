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
