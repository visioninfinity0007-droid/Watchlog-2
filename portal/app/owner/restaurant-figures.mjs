// Project only qualified restaurant session metrics. Never expose legacy camera totals.
const number=(v)=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
const positive=(v)=>Number.isInteger(v)&&v>0;
const pick=(source,key,sample)=>positive(source?.[sample])?number(source[key]):null;
export function restaurantDayFigures(data){
 if(data?.schema!=="restaurant-business-day-v1"||data.enabled!==true||data.reconciliation?.ready!==true)return null;
 const m=data.metrics||{};
 const n=positive(m.session_sample_size)?m.session_sample_size:null;
 return {date:data.service_date||null,scope:data.cover_scope==="full_service_day"?"full_service_day":"represented_period",
  covers:pick(m,"estimated_covers","cover_sample_sessions"),coverSamples:number(m.cover_sample_sessions),
  sessions:n===null?null:number(m.estimated_table_sessions),sessionSamples:n,
  averageParty:pick(m,"average_party_size","party_size_sample_sessions"),partySamples:number(m.party_size_sample_sessions),
  firstService:pick(m,"median_time_to_first_service_minutes","first_service_sample_sessions"),firstSamples:number(m.first_service_sample_sessions),
  food:pick(m,"median_time_to_first_served_items_minutes","served_items_time_sample_sessions"),foodSamples:number(m.served_items_time_sample_sessions),
  dwell:pick(m,"median_minimum_observed_dwell_minutes","dwell_sample_sessions"),dwellSamples:number(m.dwell_sample_sessions)};
}
export function restaurantPeriodFigures(data){
 if(data?.schema!=="restaurant-business-period-v1"||data.enabled!==true||![7,30].includes(data.days))return null;
 const m=data.summary||{},n=number(m.reconciled_service_days),minimum=data.days===7?4:10;
 if(n===null||n<minimum||n>data.days)return null;
 return {days:data.days,represented:n,period:data.period||null,
  averageCovers:pick(m,"avg_estimated_covers_per_reconciled_day","party_size_sample_sessions"),
  averageSessions:number(m.avg_table_sessions_per_reconciled_day),
  averageParty:pick(m,"average_party_size","party_size_sample_sessions"),partySamples:number(m.party_size_sample_sessions),
  firstService:pick(m,"median_time_to_first_service_minutes","first_service_sample_sessions"),firstSamples:number(m.first_service_sample_sessions),
  food:pick(m,"median_time_to_first_served_items_minutes","served_items_time_sample_sessions"),foodSamples:number(m.served_items_time_sample_sessions)};
}
