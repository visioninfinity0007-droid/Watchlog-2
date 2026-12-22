import {visitKinds as CATEGORIES} from "./visit-groups.mjs";
const STATUS={provisional:"Provisional",awaiting_close:"Awaiting day close",not_closed:"Historical day · not closed",closed:"Closed register"};
const dateText=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||"")?d:null;
export function confirmedRegister(data,site,date){
  if(data?.site_id!==site||data.schema!=="visit-day-v1"||!dateText(data.date)||(date&&data.date!==date)||
    !Array.isArray(data.records)||!Object.hasOwn(STATUS,data.status)||typeof data.can_register!=="boolean"||typeof data.can_close!=="boolean"||
    (data.can_register&&data.active_date!==data.date)||(data.status==="closed"&&(data.can_register||data.can_close||!["reviewed","incomplete"].includes(data.completeness))))return false;
  const seen=new Set();
  for(const row of data.records){
    if(!row?.id||typeof row.id!=="string"||!row.id.trim()||typeof row.arrived_at!=="string"||("site_id" in row&&row.site_id!==site)||("date" in row&&row.date!==data.date)||seen.has(row.id)||!Object.hasOwn(CATEGORIES,row.category)||!Number.isFinite(Date.parse(row.arrived_at))||
       (row.departed_at!==null&&!(Date.parse(row.departed_at)>=Date.parse(row.arrived_at))))return false;
    seen.add(row.id);
  }
  return seen.size===data.recorded_visits&&data.open_visits===data.records.filter(r=>!r.departed_at).length&&
    !(data.status==="closed"&&data.completeness==="reviewed"&&data.open_visits);
}
