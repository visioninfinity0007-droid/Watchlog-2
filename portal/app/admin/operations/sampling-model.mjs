// Only display the known numeric measurement contract, never arbitrary agent strings.
const fields = ["capture_attempt","capture_bytes","capture_ms_total","capture_ms_max",
  "spooled","returned_to_collector","unavailable","recorder_unavailable","spool_paused",
  "delegated_to_server","optional_identical_omitted","optional_capture_budget_deferred"];
const integer = x => Number.isSafeInteger(x) && x>=0 ? x : null;
export function samplingView(row,serverTime) {
  if(row?.state==="stale") return {state:"stale"};
  const s=row?.sampling;
  if(row?.state!=="local_only" || s?.schema!=="sampling_window_v1" || s.state!=="local_only")
    return {state:"unavailable"};
  const reported=Date.parse(row.reported_at), now=Date.parse(serverTime);
  const age=integer(s.age_s), duration=integer(s.duration_s);
  if(!Number.isFinite(reported)||!Number.isFinite(now)||now<reported||age===null||duration===null)
    return {state:"unavailable"};
  if(now-reported>180000 || age+(now-reported)/1000>600) return {state:"stale"};
  if(!Array.isArray(s.camera_fields)||s.camera_fields.join("|")!==fields.join("|")||
      !Array.isArray(s.cameras)||s.cameras.length>6||!s.totals||typeof s.totals!=="object")
    return {state:"unavailable"};
  const buckets=integer(s.camera_count), omitted=integer(s.omitted_buckets);
  if(buckets===null||omitted===null||buckets!==s.cameras.length+omitted) return {state:"unavailable"};
  const cameras=s.cameras.map((r,i)=>{
    if(!Array.isArray(r)||r.length!==fields.length+1) return null;
    const label=r[0]==="_other"?"Other channels":typeof r[0]==="string"&&/^\d{1,10}$/.test(r[0])?"Channel "+r[0]:"Camera bucket "+(i+1);
    const values=Object.fromEntries(fields.map((k,j)=>[k,integer(r[j+1])]));
    return Object.values(values).some(v=>v===null)?null:{label,...values};
  });
  if(cameras.some(r=>r===null)) return {state:"unavailable"};
  return {state:"local_only",duration,age:Math.floor(age+(now-reported)/1000),
    omitted,cameras,totals:Object.fromEntries(fields.map(k=>[k,integer(s.totals[k])]))};
}
