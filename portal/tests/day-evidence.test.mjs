import test from "node:test";
import assert from "node:assert/strict";
import {dayEvidence} from "../app/people/day-evidence.mjs";
const site="factory",date="2026-12-20";
const base={schema:"review-completeness-v1",status:"provisional",expected_hours:2,qualified_hours:0,saved_hours:0,expected_quarter_hours:8,complete_quarter_hours:0,saved_quarter_hours:0,source_basis:"saved_interval_hours",source_available:false};
const snap=(r={},m={})=>({site_id:site,report_date:date,payload:{meta:{site_id:site,date},review_completeness:{...base,...r},business_measurements:{schema:"business-measurements-v1",site_id:site,date,measurements:[],...m}}});
const read=x=>dayEvidence(x,site,date);
test("missing, foreign, malformed and unconfigured reports never show coverage totals",()=>{
 assert.equal(read(null).state,"missing");
 for(const bad of [{...snap(),site_id:"elsewhere"},snap({business_date:"2026-12-19"}),snap({site_id:"other"}),snap({},{date:"2026-12-19"}),undefined])assert.equal(read(bad).state,"error");
 assert.deepEqual(read(snap({status:"not_eligible"},{window:{source:"unconfigured"}})),{state:"ineligible",calendar:true});
 assert.equal(read(snap({saved_hours:3})).state,"unknown");
 assert.equal(read(snap({saved_quarter_hours:4})).state,"unknown");
});
test("partial results, missing observations and measured zero stay distinct",()=>{
 const m={measurements:[{label:"Visits",unit:"visits",denominator_unit:"hours",denominator:2,value:0}]};
 assert.equal(read(snap()).state,"empty");
 const partial=read(snap({source_available:true,qualified_hours:1,saved_hours:1,complete_quarter_hours:4,saved_quarter_hours:4}));
 assert.equal(partial.state,"partial");
 assert.deepEqual(partial.quarters,[4,8]);
 const full={status:"reviewed",source_available:true,qualified_hours:2,saved_hours:2,complete_quarter_hours:8,saved_quarter_hours:8};
 assert.equal(read(snap(full,m)).state,"reviewed");
 assert.equal(read(snap(full,{measurements:[{...m.measurements[0],site_id:"other"}]})).state,"unknown");
 assert.equal(read(snap(full,{...m,window:{source:"unconfigured"}})).state,"unknown");
});
