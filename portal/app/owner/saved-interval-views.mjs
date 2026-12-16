const integer=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function validIntervalViews(d,site,date){
 if(!d||d.schema!=="saved-interval-views-v1"||d.site_id!==site||d.date!==date||!Array.isArray(d.views))return false;
 if(d.status!=="available")return ["calendar_unconfirmed","governed_source_required"].includes(d.status)&&d.views.length===0;
 if(!integer(d.expected_intervals,0,104)||!integer(d.saved_intervals,0,d.expected_intervals)||!integer(d.complete_intervals,0,d.saved_intervals))return false;
 const ids=new Set();
 for(const v of d.views){
  if(!v||!uuid(v.camera_id)||ids.has(v.camera_id)||typeof v.label!=="string"||!v.label.trim()||!integer(v.peak,0,500)||typeof v.sample_average!=="number"||!Number.isFinite(v.sample_average)||v.sample_average<0||v.sample_average>v.peak||!integer(v.represented_intervals,1,d.saved_intervals)||!integer(v.sample_count,v.represented_intervals,64*v.represented_intervals))return false;
  ids.add(v.camera_id);
 }
 return true;
}
