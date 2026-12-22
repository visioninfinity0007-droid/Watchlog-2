import {scopedReport,savedDayStatus} from "../reports/report-readiness.mjs";
import {frozenBusinessMeasurements} from "../reports/frozen-business-measurements.mjs";

export function dayEvidence(snapshot,site,date){
 if(snapshot===null)return {state:"missing"};
 if(!scopedReport(snapshot,site,date)||snapshot.site_id!==site)return {state:"error"};
 const p=snapshot.payload,r=p.review_completeness;
 const state=savedDayStatus(snapshot,site,date);
 const measurements=frozenBusinessMeasurements(snapshot,site);
 if(!measurements||measurements.rows.length!==p.business_measurements.measurements.length)return {state:"unknown"};
 const calendar=p.business_measurements.window?.source==="unconfigured";
 if(state==="ineligible"||state==="unknown")return {state,calendar};
 const {expected_hours:h,saved_hours:s,qualified_hours:q,expected_quarter_hours:t,complete_quarter_hours:c}=r;
 if(r.source_basis==="saved_interval_hours"&&
   (r.saved_quarter_hours!==4*s||c>4*s||s>0&&r.source_available!==true))return {state:"unknown",calendar};
 if(!s&&!c&&(measurements.rows.length||r.saved_quarter_hours>0||q>0))return {state:"unknown",calendar};
 if((calendar||!q||!c)&&state==="reviewed")return {state:"unknown",calendar};
 return {state,calendar,hours:[q,h],quarters:[c,t]};
}
