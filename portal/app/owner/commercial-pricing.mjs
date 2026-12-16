// Integer PKR minor units; absent rates are not zero.
export const FEATURES=Object.freeze({visitor_flow:"Visitor flow",vehicle_flow:"Vehicle flow",boundary_monitoring:"Boundary monitoring",zone_activity:"Area activity",dwell:"Time in area",checkout_activity:"Checkout activity",after_hours:"After-hours activity",line_crossing:"Crossing a line",zone_entry:"Entering an area",zone_exit:"Leaving an area",zone_presence:"Expected activity",zone_absence:"No activity",zone_dwell:"Time spent in area",occupancy:"Occupancy",schedule_activity:"Scheduled activity",vehicle_activity:"Vehicle activity",queue_wait:"Queue / waiting"});
export const validMinor=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
export function minor(v){
 const s=String(v);
 if(!/^\d{1,7}(\.\d{1,2})?$/.test(s))return null;
 const [whole,decimal=""]=s.split(".");
 const amount=Number(whole)*100+Number(decimal.padEnd(2,"0"));
 return validMinor(amount)?amount:null;
}
export const money=n=>Number.isSafeInteger(n)&&n>=0?"PKR "+(n/100).toLocaleString("en-PK",{minimumFractionDigits:2,maximumFractionDigits:2}):"Unavailable";
export function validRateCard(c){
 return !!c&&typeof c.id==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.id)&&Number.isSafeInteger(c.revision)&&c.revision>0&&typeof c.name==="string"&&c.name.trim().length>=2&&typeof c.active==="boolean"&&c.currency==="PKR"&&validMinor(c.base_rate_minor)&&!!c.feature_rates&&typeof c.feature_rates==="object"&&!Array.isArray(c.feature_rates)&&Object.entries(c.feature_rates).every(([k,v])=>Object.hasOwn(FEATURES,k)&&validMinor(v));
}
export function rateCards(data){
 if(!Array.isArray(data?.cards)||!data.cards.every(validRateCard)||new Set(data.cards.map(c=>c.id)).size!==data.cards.length)return null;
 return data.cards;
}
export function estimateQuote({cameras,lines,base,card=null}){
 if(!Array.isArray(cameras)||!Array.isArray(lines)||cameras.length<1||cameras.length>300||new Set(cameras).size!==cameras.length||lines.length>1200)return null;
 if(card&&(!validRateCard(card)||!card.active))return null;
 const baseMinor=card?card.base_rate_minor:minor(base);
 if(baseMinor===null)return null;
 const keys=new Set(),features=[];
 let total=baseMinor*cameras.length;
 for(const line of lines){
  const {camera_id,feature_key}=line;
  const key=camera_id+":"+feature_key;
  if(!cameras.includes(camera_id)||!Object.hasOwn(FEATURES,feature_key)||keys.has(key))return null;
  const rate=card?(Object.hasOwn(card.feature_rates,feature_key)?card.feature_rates[feature_key]:null):minor(line.rate);
  if(rate===null)return null;
  keys.add(key);features.push({camera_id,feature_key,rate_minor:rate});total+=rate;
 }
 return total<=100000000000?{baseMinor,features,total}:null;
}


export function renewalCandidates(quote,quotes,mode="expired"){
 if(!quote||quote.state!=="accepted"||quote.fulfillment||!Array.isArray(quotes)||!quote.features?.length)return [];
 const scope=q=>{
  if(!Array.isArray(q.camera_ids)||!Array.isArray(q.features)||new Set(q.camera_ids).size!==q.camera_ids.length)return null;
  const keys=q.features.map(f=>f&&q.camera_ids.includes(f.camera_id)&&Object.hasOwn(FEATURES,f.feature_key)?f.camera_id+":"+f.feature_key:null);
  if(keys.includes(null)||new Set(keys).size!==keys.length)return null;
  return JSON.stringify([q.camera_ids.slice().sort(),keys.sort()]);
 };
 const wanted=scope(quote);
 return wanted===null?[]:quotes.filter(q=>q.id!==quote.id&&q.site_id===quote.site_id&&q.fulfillment?.quote_id===q.id&&q.fulfillment?.site_id===quote.site_id&&(mode==="advance"?["authorized","scheduled"].includes(q.fulfillment.state):q.fulfillment.state==="expired")&&scope(q)!==null&&(mode==="changed"?q.fulfillment.separate_period===false&&scope(q)!==wanted:scope(q)===wanted)&&!quotes.some(n=>n.fulfillment?.renewal_of===q.id));
}
