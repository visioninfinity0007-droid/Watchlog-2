import test from "node:test";
import assert from "node:assert/strict";
import {frozenBusinessMeasurements,savedConcernStatus,requiresFrozenReport} from "../app/reports/frozen-business-measurements.mjs";
const site="site-a",date="2026-12-07";
const snapshot={site_id:site,report_date:date,payload:{meta:{site_id:site,date},wl36_source:{status:"provisional"},business_measurements:{schema:"business-measurements-v1",site_id:site,date,measurements:[{key:"peak",label:"Peak people",value:0,unit:"people in one view",denominator:2,denominator_unit:"qualified observations"}],coverage:{known:false,coverage_ratio:null}}}};
test("frozen zero remains a qualified value, unknown coverage stays unknown",()=>{
 const m=frozenBusinessMeasurements(snapshot,site);assert.equal(m.rows[0].value,0);assert.equal(m.coverage,null);
});
test("scope and date conflicts cannot substitute live data",()=>{
 for(const s of [{...snapshot,site_id:"foreign"},{...snapshot,payload:{...snapshot.payload,meta:{site_id:"foreign",date}}},{...snapshot,report_date:"2026-12-06"},{...snapshot,payload:{wl36_source:{status:"provisional"}}}]){
  assert.equal(frozenBusinessMeasurements(s,site),null);assert.equal(requiresFrozenReport(s),true);
 }
 assert.equal(requiresFrozenReport({payload:{coverage:{}}}),false);
});
test("recorded concerns stay separate from confirmed counts",()=>{
 const rows=[{title:"Recorded concern",body:"Door obstruction",severity:"warning"}];
 for(const n of [undefined,null,true,"0",-1,2.5,NaN]){const r=savedConcernStatus({attention:{incidents_total:n},incidents:rows});assert.equal(r.total,null);assert.match(r.message,/not verified/);assert.deepEqual(r.rows,rows);}
 assert.match(savedConcernStatus({attention:{incidents_total:0},incidents:rows}).message,/differ/);
 assert.match(savedConcernStatus({attention:{incidents_total:0},incidents:[]}).message,/No concern recorded/);
 assert.equal(savedConcernStatus({attention:{incidents_total:2},incidents:rows}).message,null);
});
