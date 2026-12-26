import {sameSite} from "../owner/site-response.mjs";
import {dateKey} from "../owner/industry-measurements.mjs";
import {validAttendanceDay} from "../reports/attendance-report-model.mjs";
import {confirmedRegister} from "../people/register-contract.mjs";
export const categories={
 "All areas":null,Production:["production_zone","assembly","packing"],Warehouse:["warehouse","finished_goods","receiving"],
 Logistics:["loading","loading_dock","dispatch","parking","vehicle_gate"],Security:["security_gate","guard_post","main_gate"],
 Workforce:["staff_area","attendance","time_office","staff_entrance"]
};
export function registers(a,v,id,date,tz){
 const staff=validAttendanceDay(a,id,date)?a:null;
 const present=staff?.attendance.status==="reconciled"&&staff.attendance.scheduled>0?staff.attendance.confirmed_present:null;
 const visits=confirmedRegister(v,id,date)&&v.timezone===tz?v:null;
 const visitors=visits?.records.filter(r=>r.category==="visitor");
 const arrivals=visitors?.length||(visits?.status==="closed"&&visits.completeness==="reviewed"?0:null);
 return {staff,present,arrivals,left:visitors?.filter(r=>r.departed_at).length,visits};
}
export function projection(x,id,date,tz){
 if(!dateKey(date)||!id||x?.schema!=="room-occupancy-v2"||x.site_id!==id||x.date!==date||x.timezone!==tz||
 !Array.isArray(x.rooms)||!Array.isArray(x.hour_slots)||x.hour_slots.length>26)return null;
 const slots=new Set(),cams=new Set();
 let prev=-Infinity;
 for(const s of x.hour_slots){
  const start=Date.parse(s?.key);
  if(!sameSite(s,id)||!(start>prev)||!s.label||typeof s.label!=="string"||s.shift!=null&&typeof s.shift!=="string")return null;
  slots.add(s.key);prev=start;
 }
 for(const r of x.rooms){
  if(!sameSite(r,id)||!r.camera_id||cams.has(r.camera_id)||typeof r.room!=="string"||!r.hours)return null;
  cams.add(r.camera_id);
  for(const [k,v] of Object.entries(r.hours)){
   if(!slots.has(k)||!sameSite(v,id)||v.max!=null&&(!Number.isSafeInteger(v.max)||v.max<0))return null;
  }
 }
 return x;
}
export function plot(x,category,shift,camera,now){
 const roles=categories[category];
 const rooms=(x?.rooms||[]).filter(r=>(!roles||roles.includes(r.purpose))&&(!camera||r.camera_id===camera));
 return (x?.hour_slots||[]).filter(h=>!shift||h.shift===shift).map(h=>{
  const t=Date.parse(h.key),phase=t>now?"Future":t+3600000>now?"Current":"Completed";
  const counts=rooms.map(r=>r.hours[h.key]?.max).filter(Number.isSafeInteger);
  const peak=counts.length?Math.max(...counts):null;
  return {...h,phase,peak:phase==="Future"||peak===0&&phase!=="Completed"?null:peak};
 });
}

import {validIntervalViews} from "../owner/saved-interval-views.mjs";
import {validSavedPeriod} from "../reports/saved-period-model.mjs";

export function completedWeekEnd(date,today){
 const day=Date.parse(date);
 if(!Number.isFinite(day)||!Number.isFinite(Date.parse(today))||date>today||new Date(day).toISOString().slice(0,10)!==date)return null;
 return date===today?new Date(day-86400000).toISOString().slice(0,10):date;
}
export function historySources(intervals,week,id,date,endDate=date){
 const period=validSavedPeriod(week,id,7)&&week.end_date===endDate?week:null;
 const valid=validIntervalViews(intervals,id,date)&&intervals.views.every(r=>sameSite(r,id)&&(!r.date||r.date===date));
 const history=valid?intervals:null;
 return {history,period,reviewed:period?.days.filter(d=>d.status==="reviewed").length,
  latest:period?.days.find(d=>d.status==="reviewed")?.date};
}

export function dailyTargets(staff,history,period,saved){
 const a=staff?.attendance;
 const targets=[
  ["Attendance",a?.status==="reconciled"&&a.scheduled>0?100*a.confirmed_present/a.scheduled:null,"%"],
  ["Activity coverage",history?.status==="available"&&history.expected_intervals>0?100*history.complete_intervals/history.expected_intervals:null,"%"],
  ["Reviewed days this week",period?.days.filter(d=>d.status==="reviewed").length??null,"days"]
 ];
 const day=period?.days[0];
 if(day?.status==="reviewed"&&saved?.date===day.date)
 for(const row of saved.rows){
  if(!row.key||!day.measurements.some(m=>["key","label","value","unit","denominator","denominator_unit"].every(k=>row[k]===m[k])))continue;
  targets.push([row.label,row.value,row.unit]);
 }
 return targets;
}

// Board generation time is not a recorder health check.
export function recorderCoverage(plan,now){
 const list=plan?.site?.recorders;
 if(!Array.isArray(list)||!list.length||!Number.isFinite(now)||!Number.isFinite(plan.asOf))return null;
 const checks=list.map(r=>Date.parse(r.checked));
 const verified=list.filter((r,i)=>Number.isFinite(checks[i])&&checks[i]<=plan.asOf&&checks[i]<=now+60000&&
   now-checks[i]<=900000&&plan.asOf-checks[i]<=900000&&typeof r.connected==="boolean");
 const latest=checks.filter(t=>Number.isFinite(t)&&t<=plan.asOf&&t<=now+60000);
 const unknown=list.length-verified.length;
 return {total:list.length,unknown,offline:unknown?null:verified.filter(r=>!r.connected).length,
   latest:latest.length?Math.max(...latest):null};
}
