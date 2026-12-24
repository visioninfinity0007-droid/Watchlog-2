import {frozenBusinessMeasurements} from "../reports/frozen-business-measurements.mjs";
import {validSavedPeriod} from "../reports/saved-period-model.mjs";
import {savedReviewExplanation} from "../owner/review-availability.mjs";

export function savedHomeBrief(snapshot,site,date,period){
 const unavailable={date:null,rows:[],pairs:[],previousDate:null,explanation:["No verified saved business measurements are available."]};
 if(!snapshot||snapshot.site_id!==site||snapshot.report_date!==date)return unavailable;
 const m=frozenBusinessMeasurements(snapshot,site);
 if(!m)return {...unavailable,date};
 const rows=m.rows.slice(0,3);
 const explanation=savedReviewExplanation(snapshot.payload)||(!rows.length?["No qualified business measurements were saved for this period."]:[]);
 const review=snapshot.payload?.review_completeness;
 const limited=review?.schema==="review-completeness-v1"&&review.status!=="reviewed";
 const out={date,rows,pairs:[],previousDate:null,explanation,limited};
 if(limited)return out;
 if(!validSavedPeriod(period,site,7)||period.end_date!==date)return out;
 const current=period.days[0],previous=period.days.slice(1).find(d=>d.calendar_state!=="closed");
 if(current.report_id!==snapshot.report_id||current.revision!==snapshot.revision||current.status!=="reviewed"||current.calendar_state!=="scheduled"||previous?.status!=="reviewed"||previous.calendar_state!=="scheduled")return out;
 const same=(a,b)=>a.label===b.label&&a.unit===b.unit&&a.denominator===b.denominator&&a.denominator_unit===b.denominator_unit;
 for(const r of rows){
  if(typeof r.key!=="string"||!r.key)continue;
  const c=current.measurements.filter(x=>x.key===r.key),p=previous.measurements.filter(x=>x.key===r.key);
  if(c.length!==1||p.length!==1||!same(r,c[0])||r.value!==c[0].value||!same(r,p[0]))continue;
  out.pairs.push({...r,current:r.value,previous:p[0].value});out.previousDate=previous.date;
 }
 return out;
}
