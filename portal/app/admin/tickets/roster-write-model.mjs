// Treat browser-local time as a civil time, not a silently normalized instant.
export function localMinute(value){
 const d=new Date(value);if(!Number.isFinite(d.getTime()))return "";
 return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
export function rosterInstant(value){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))throw Error("Enter a valid local date and time.");
 const d=new Date(value),ms=d.getTime();
 if(!Number.isFinite(ms)||localMinute(ms)!==value)throw Error("This local time does not exist. Choose another time.");
 for(const delta of [-86400000,86400000]){
  const offset=new Date(ms+delta).getTimezoneOffset()-d.getTimezoneOffset();
  if(offset&&localMinute(ms+offset*60000)===value)throw Error("This local time is ambiguous. Choose an unambiguous time.");
 }
 return d.toISOString();
}
export function rosterRange(start,end,maxHours){
 const from=rosterInstant(start),to=rosterInstant(end),duration=Date.parse(to)-Date.parse(from);
 if(duration<=0||duration>maxHours*3600000)throw Error("Choose an end after the start, within "+maxHours+" hours.");
 return {from,to};
}
function id(v){if(typeof v==="number")return Number.isSafeInteger(v)&&v>0?String(v):null;return typeof v==="string"&&/^[1-9]\d{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n?v:null;}
function sameId(a,b){return id(a)!==null&&id(a)===id(b);}
function instantEqual(a,b){return typeof a==="string"&&typeof b==="string"&&Number.isFinite(Date.parse(a))&&Date.parse(a)===Date.parse(b);}
export function confirmedRosterWrite(name,args,row,shiftId){
 if(name==="wl_monitoring_shift_cancel")return row===true;
 if(!row||typeof row!=="object"||!id(row.id))return false;
 if(name==="wl_monitoring_shift_create")return row.site_id===args.p_site&&row.label===args.p_label.trim()&&row.required_operators===args.p_required&&row.escalation_note===args.p_escalation.trim()&&instantEqual(row.starts_at,args.p_start)&&instantEqual(row.ends_at,args.p_end);
 if(name==="wl_monitoring_shift_assign")return sameId(row.shift_id,args.p_shift)&&row.operator_id===args.p_operator&&row.revision===1&&instantEqual(row.starts_at,args.p_start)&&instantEqual(row.ends_at,args.p_end);
 if(name!=="wl_monitoring_segment_action"||!sameId(row.id,args.p_segment)||!sameId(row.shift_id,shiftId)||row.revision!==args.p_revision+1)return false;
 const field={check_in:"checked_in_at",check_out:"checked_out_at",cancel:"cancelled_at",release_unclosed:"released_at",accept_handover:"accepted_at"}[args.p_action];
 return Boolean(field&&typeof row[field]==="string"&&Number.isFinite(Date.parse(row[field])));
}
