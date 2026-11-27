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

// Calendar-v2: current read paths must validate exact scope and separate metric denominators.
/** @param {any} data @param {string|null} expectedSite @param {string|null} expectedDate */
export function restaurantCalendarDayFigures(data, expectedSite=null, expectedDate=null){
 const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v);
 const n=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
 const count=v=>Number.isSafeInteger(v)&&v>0?v:null;
 if(data?.schema!=="restaurant-business-day-v2"||data.calendar_contract!=="business-day-v2"||data.enabled!==true||data.reconciliation?.ready!==true||!data.site_id||!date(data.service_date)||(expectedSite&&data.site_id!==expectedSite)||(expectedDate&&data.service_date!==expectedDate))return null;
 const m=data.metrics||{},sessions=count(m.estimated_table_sessions),sessionSamples=count(m.session_sample_size);
 if(!sessions||sessions!==sessionSamples)return null;
 const sample=k=>{const v=count(m[k]);return v!==null&&v<=sessionSamples?v:null;};
 const pick=(k,s)=>sample(s)!==null?n(m[k]):null;
 const coverSamples=sample("cover_sample_sessions"),covers=count(m.estimated_covers);
 return {date:data.service_date,scope:"represented_period",covers:coverSamples!==null&&covers!==null&&covers>=coverSamples?covers:null,coverSamples,
  sessions,sessionSamples,averageParty:pick("average_party_size","party_size_sample_sessions"),partySamples:sample("party_size_sample_sessions"),
  firstService:pick("median_time_to_first_service_minutes","first_service_sample_sessions"),firstSamples:sample("first_service_sample_sessions"),
  food:pick("median_time_to_first_served_items_minutes","served_items_time_sample_sessions"),foodSamples:sample("served_items_time_sample_sessions"),
  dwell:pick("median_minimum_observed_dwell_minutes","dwell_sample_sessions"),dwellSamples:sample("dwell_sample_sessions")};
}
/** @param {any} data @param {string|null} expectedSite @param {number|null} expectedDays */
export function restaurantCalendarPeriodFigures(data,expectedSite=null,expectedDays=null){
 const n=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
 const count=v=>Number.isSafeInteger(v)&&v>0?v:null;
 const validDate=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v);
 if(data?.schema!=="restaurant-business-period-v2"||data.calendar_contract!=="business-dates-v2"||data.enabled!==true||!data.site_id||(expectedSite&&data.site_id!==expectedSite)||![7,30].includes(data.days)||(expectedDays&&data.days!==expectedDays))return null;
 const rows=Array.isArray(data.daily)?data.daily:null,s=data.summary||{},selected=count(data.selected_service_days);
 if(!rows||selected===null||selected!==rows.length||selected>data.days||rows.some(r=>!validDate(r?.service_date))||new Set(rows.map(r=>r.service_date)).size!==rows.length)return null;
 if(rows.some((r,i)=>i>0&&r.service_date<=rows[i-1].service_date)||data.period?.start_service_date!==rows[0].service_date||data.period?.end_service_date!==rows[rows.length-1].service_date)return null;
 const eligible=rows.filter(r=>r.reconciliation_ready===true&&r.calendar_complete===true&&count(r.table_sessions)!==null&&r.table_sessions===r.session_sample_size);
 const covers=eligible.filter(r=>count(r.cover_sample_sessions)!==null&&r.cover_sample_sessions<=r.session_sample_size&&count(r.estimated_covers)!==null&&r.estimated_covers>=r.cover_sample_sessions);
 const threshold=data.days===7?4:10;
 if(eligible.length!==s.reconciled_service_days||covers.length!==s.cover_service_days||eligible.length<threshold)return null;
 const sessionSamples=eligible.reduce((a,r)=>a+r.session_sample_size,0);
 const partySamples=covers.reduce((a,r)=>a+r.cover_sample_sessions,0);
 const expectedCovers=covers.reduce((a,r)=>a+r.estimated_covers,0);
 const expectedSessions=eligible.reduce((a,r)=>a+r.table_sessions,0);
 if(s.total_table_sessions!==expectedSessions||(covers.length?s.total_estimated_covers!==expectedCovers:s.total_estimated_covers!==null)||s.party_size_sample_sessions!==partySamples)return null;
 const sample=k=>{const v=count(s[k]);return v!==null&&v<=sessionSamples?v:null;};
 const pick=(k,sampleKey)=>sample(sampleKey)!==null?n(s[k]):null;
 const rounded=v=>Math.round((v+Number.EPSILON)*10)/10;
 const checkMean=(actual,expected)=>typeof actual==="number"&&Math.abs(actual-rounded(expected))<1e-8?actual:null;
 return {days:data.days,selected,represented:eligible.length,coverDays:covers.length,period:data.period,
  averageCovers:covers.length>=threshold?checkMean(s.avg_estimated_covers_per_qualified_day,expectedCovers/covers.length):null,
  averageSessions:checkMean(s.avg_table_sessions_per_reconciled_day,expectedSessions/eligible.length),
  averageParty:partySamples?checkMean(s.average_party_size,expectedCovers/partySamples):null,partySamples,
  firstService:pick("median_time_to_first_service_minutes","first_service_sample_sessions"),firstSamples:sample("first_service_sample_sessions"),
  food:pick("median_time_to_first_served_items_minutes","served_items_time_sample_sessions"),foodSamples:sample("served_items_time_sample_sessions")};
}
