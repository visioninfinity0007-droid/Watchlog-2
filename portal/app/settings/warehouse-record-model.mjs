export const kinds={stock_movement:"Stock movement records",goods_received:"Goods received records",dispatch:"Dispatch records",loading_schedule:"Loading schedule records",inventory_adjustment:"Inventory adjustment records",transaction:"Transaction records",order_status:"Order status records",exception:"Exception records"};
const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=10000;
const stamp=v=>typeof v==="string"&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v));
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function validWarehouseDay(d,site,date){
 if(!d||d.schema!=="warehouse-record-day-v1"||d.site_id!==site||d.date!==date||d.source_window_completeness!=="unknown"||!Array.isArray(d.sources)||d.sources.length>100)return false;
 if(d.status!=="stored_records_only")return ["not_applicable","calendar_unconfirmed","limit_exceeded"].includes(d.status)&&d.sources.length===0;
 if(!stamp(d.window_start)||!stamp(d.window_end)||Date.parse(d.window_start)>=Date.parse(d.window_end)||Date.parse(d.window_end)-Date.parse(d.window_start)>26*3600000)return false;
 const ids=new Set();let total=0;
 for(const r of d.sources){
  if(!r||!uuid(r.id)||ids.has(r.id)||typeof r.enabled!=="boolean")return false;
  ids.add(r.id);
  if(r.state==="no_records"){if(r.record_count!==null||r.kinds!==null)return false;continue;}
  if(r.state!=="recorded"||!count(r.record_count)||r.record_count===0||!r.kinds||Object.keys(r.kinds).length!==8||!Object.keys(kinds).every(k=>count(r.kinds[k]))||Object.values(r.kinds).reduce((a,b)=>a+b,0)!==r.record_count)return false;
  total+=r.record_count;
 }
 return total<=10000;
}
