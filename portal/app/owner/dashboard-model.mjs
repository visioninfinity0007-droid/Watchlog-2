export const knownCount=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;
export function activitySeries(rooms,slots){return slots.map(s=>{const values=rooms.map(r=>knownCount(r.hours?.[s.key]?.max)).filter(v=>v!==null);return {key:s.key,label:s.label||s.key,value:values.length?Math.max(...values):null,observed:values.length,expected:rooms.length};});}
export function statusMix(sites){const result={receiving:0,quiet:0,offline:0,unknown:0};for(const s of sites){const n=knownCount(s.evidence_1h);if(s.connected===false)result.offline++;else if(s.connected!==true||n===null)result.unknown++;else if(n>0)result.receiving++;else result.quiet++;}return result;}
export function availableMoney(v){return knownCount(v);}
export function compareObserved(a,b){if(knownCount(a)===null||knownCount(b)===null)return null;return a-b;}

// Karachi civil month buckets: the provider endpoint returns 90 days, so use only
// the previous two calendar months and the explicitly labelled current month.
// Buckets outside the guaranteed window are unknown, not partial sums.
function civilMonth(value){try{const d=new Date(value);if(!Number.isFinite(d.getTime()))return null;return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Karachi",year:"numeric",month:"2-digit"}).formatToParts(d).filter(p=>p.type==="year"||p.type==="month").map(p=>p.value).join("-");}catch{return null;}}
export function monthBuckets(asOf){const m=typeof asOf==="string"?civilMonth(asOf):null;if(!m)return [];const [y,mo]=m.split("-").map(Number);return [-2,-1,0].map(i=>{const d=new Date(Date.UTC(y,mo-1+i,1));return {key:d.toISOString().slice(0,7),label:new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",month:"short",year:"2-digit"}).format(d)+(i===0?" MTD":""),value:0};});}
export function providerTrend(data,asOf){const points=monthBuckets(asOf);if(!points.length||!Array.isArray(data?.transactions))return null;const cutoff=Date.parse(asOf)-89*86400000;for(const p of points){if(Date.parse(p.key+"-01T00:00:00+05:00")<cutoff){p.value=null;p.note="Month starts outside the guaranteed provider history window";}}for(const row of data.transactions){if(row?.status!=="succeeded"||row?.currency!=="PKR"||String(row?.provider).toLowerCase()==="mock")continue;if(typeof row.provider!=="string"||!row.provider||typeof row.created_at!=="string"||knownCount(row.amount_minor)===null||!civilMonth(row.created_at))return null;const p=points.find(p=>p.key===civilMonth(row.created_at));if(p&&p.value!==null&&new Date(row.created_at)<=new Date(asOf)){p.value+=row.amount_minor;if(!Number.isSafeInteger(p.value))return null;}}return points;}
export function accountTrend(data,asOf){const points=monthBuckets(asOf);const rows=data?.items;if(!points.length||!Array.isArray(rows)||knownCount(data.total)===null||data.total!==rows.length||rows.length>250||new Set(rows.map(r=>r?.id)).size!==rows.length)return null;for(const r of rows){if(typeof r?.id!=="string"||!r.id||typeof r.name!=="string"||typeof r.created_at!=="string"||!civilMonth(r.created_at))return null;if(/\(prototype\)|\(sample data\)/i.test(r.name))continue;const p=points.find(p=>p.key===civilMonth(r.created_at));if(p&&new Date(r.created_at)<=new Date(asOf))p.value++;}return points;}

// Display only the current site's customer-confirmed profile, not draft answers
// or measured results. A mismatched or missing response must not become a setup prompt.
export function managementPriorities(context, siteId) {
  if (typeof siteId !== "string" || !siteId || context?.site?.id !== siteId ||
      context?.business_context?.site_id !== siteId) return {state:"unknown"};
  const profile=context.business_context.business_discovery;
  if (!profile || typeof profile!=="object" || Array.isArray(profile)) return {state:"unknown"};
  if (!Object.keys(profile).length) return {state:"unconfirmed"};
  if (profile.source!=="customer_confirmed" || typeof profile.approved_at!=="string" ||
      !Number.isFinite(Date.parse(profile.approved_at))) return {state:"unknown"};
  const text=value=>typeof value==="string" && value.trim() && value.length<=1800
    ? value.trim().replace(/\s+/g," ") : null;
  const priorities=text(profile.answers?.priorities);
  if (!priorities) return {state:"unknown"};
  return {state:"confirmed", priorities, success:text(profile.answers?.success)};
}
