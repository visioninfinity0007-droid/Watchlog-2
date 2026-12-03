const countKeys=["frames_available","frames_unavailable","eligible_detections","claimed_detections","deferred_detections","exhausted_detections","interval_complete","interval_partial","interval_unavailable","interval_pending","hourly_saved","daily_compiled"];
const timeKeys=["last_agent_seen","last_frame_at","oldest_eligible_detection","latest_hour"];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function countValue(v){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;}
function instant(v){return typeof v==="string"&&Number.isFinite(Date.parse(v))?v:null;}
function day(v){return typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&instant(v+"T00:00:00Z")&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v?v:null;}
export function reviewHealth(raw){
 if(!raw||raw.schema!=="review-operations-v1"||!instant(raw.as_of)||!Array.isArray(raw.sites)||![raw.frame_scope,raw.hour_scope,raw.interval_scope].every(x=>typeof x==="string"&&x.trim()))return null;
 const seen=new Set(),sites=[];
 for(const s of raw.sites){if(!s||typeof s.site_id!=="string"||!uuid.test(s.site_id)||seen.has(s.site_id)||typeof s.tenant!=="string"||!s.tenant.trim()||typeof s.site!=="string"||!s.site.trim())return null;seen.add(s.site_id);const row={site_id:s.site_id,tenant:s.tenant,site:s.site};for(const k of countKeys)row[k]=countValue(s[k]);for(const k of timeKeys)row[k]=instant(s[k]);row.latest_report=day(s.latest_report);sites.push(row);}
 return {as_of:raw.as_of,frame_scope:raw.frame_scope,hour_scope:raw.hour_scope,interval_scope:raw.interval_scope,sites};
}
function sum(values){let n=0;for(const v of values){n+=v;if(!Number.isSafeInteger(n))return null;}return n;}
export function knownTotal(sites,key){const known=sites.map(s=>countValue(s[key])).filter(v=>v!==null);return {value:known.length?sum(known):null,known:known.length,total:sites.length};}
export function evidenceRate(sites){
 const paired=sites.filter(s=>countValue(s.frames_available)!==null&&countValue(s.frames_unavailable)!==null);
 const available=sum(paired.map(s=>s.frames_available)),unavailable=sum(paired.map(s=>s.frames_unavailable));
 const denominator=available===null||unavailable===null?null:sum([available,unavailable]);
 return {value:denominator>0?Math.round(available/denominator*1000)/10:null,known:paired.length,total:sites.length,attempts:denominator};
}
export function coverageLabel(result){return `${result.known}/${result.total} authorized sites report this measure`;}
