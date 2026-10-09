/** WatchLog reporting facts — pure, source-aware, no data fetching.
 * This is a local contract proposal; migration to Home, Insights, Reports and WatchLog AI
 * requires a separately verified integration across the canonical main branch.
 */
const bool = value => value === true;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const make = (key,status,value,meta) => ({key,status,value,...meta});
export function restaurantDayFacts({report=null,structured=null,serviceDate=null}={}) {
  const source=report?.payload||report||{};
  const reportId=report?.id??report?.report_id??null;
  const revision=report?.revision??null;
  const day=serviceDate||report?.service_date||report?.report_date||null;
  const reconciliation=structured?.reconciliation?.ready===true;
  const byKey=Object.fromEntries((source?.metrics||[]).map(x=>[String(x?.label||'').toLowerCase(),x]));
  const quoted=(key,re,opts={})=>{
    const matched=Object.entries(byKey).find(([label])=>re.test(label))?.[1]||null;
    if(!matched||matched.value==null||String(matched.value).trim()==='')return make(key,'unavailable',null,{reason:'No qualifying measurement',service_date:day});
    return make(key,'saved_report_estimate',String(matched.value),{
      label:matched.label,explanation:matched.note||null,source_report_id:reportId,
      source_revision:revision,service_date:day,derived_at:null,
      is_comparable:false,can_aggregate:false,eligible_as_site_total:false,...opts});
  };
  const measured=(key,value,n,unit)=>{
    if(!reconciliation||!finite(value)||!finite(n)||n<4)return make(key,'unavailable',null,{
      sample_size:finite(n)?n:null,reason:!reconciliation?'Table sessions not reconciled':'Insufficient qualifying sessions',service_date:day});
    return make(key,'computed_eligible',value,{unit,sample_size:n,service_date:day,
      source_type:'structured_session_ledger',is_comparable:true,can_aggregate:true});
  };
  const sm=structured?.metrics||{};
  return {
    service_date:day,has_saved_report:!!report,source_revision:revision,
    facts:{
      peak_visible_diners_approx:quoted('peak_visible_diners_approx',/peak visible (diners|guests)/),
      busiest_reviewed_period:quoted('busiest_reviewed_period',/(main demand window|main visible dining peak|main represented dining peak)/),
      direct_reconstructed_covers:reconciliation&&finite(sm.estimated_covers)?make('direct_reconstructed_covers','computed_eligible',sm.estimated_covers,{service_date:day,source_type:'structured_session_ledger',unit:'estimated covers',is_comparable:true}):make('direct_reconstructed_covers','unavailable',null,{service_date:day,reason:'Physical-table sessions not reconciled'}),
      median_first_visible_service:measured('median_first_visible_service',sm.median_time_to_first_service_minutes,sm.first_service_sample_sessions,'minutes'),
      median_first_visible_food:measured('median_first_visible_food',sm.median_time_to_first_served_items_minutes,sm.served_items_time_sample_sessions,'minutes'),
    }
  };
}
export function periodFactEligible(facts, field) {
  const rows=(facts||[]).map(x=>x?.facts?.[field]).filter(Boolean);
  return rows.length>0&&rows.every(x=>x.status==='computed_eligible'&&x.can_aggregate!==false);
}