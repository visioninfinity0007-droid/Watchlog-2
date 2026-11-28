import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const root = new URL("../../",import.meta.url);
const read = p=>readFileSync(new URL(p,root),"utf8").replace(/\r\n/g,"\n");
const v1=JSON.parse(read("docs/production/CUSTOMER_METRIC_REGISTRY.v1.json"));
const v2=JSON.parse(read("docs/production/CUSTOMER_METRIC_REGISTRY.v2.json"));
const expected=new Map();
const totals={};
for(const industry of ["office","school","restaurant","retail","factory","warehouse"]){
 const block=read("ai-harness/site-types/"+industry+".yaml").split("\nmetric_status:\n")[1].split(/\n(?=[a-z_]+:)/)[0];
 for(const line of block.split("\n")){
  const match=line.match(/^  ([a-z0-9_]+): \{.*status: ([a-z_]+)\}/);
  if(match){const id=industry+"."+match[1];assert(!expected.has(id));expected.set(id,match[2]);totals[match[2]]=(totals[match[2]]||0)+1;}
 }
}
assert.equal(expected.size,124);assert.equal(v2.metrics.length,124);
assert.deepEqual(v2.policy_totals,totals);
assert.equal(new Set(v2.metrics.map(m=>m.id)).size,124);
const required=["definition","business_question","unit","source","source_status","methodology","aggregation","supported_time_ranges","camera_area_prerequisites","configuration_and_calibration","quality_requirement","denominator","site_readiness","permissions","frontend_placement","reporting_placement","ai_availability","limitations","validation_status","release_enabled"];
for(const m of v2.metrics){
 assert.equal(m.policy_status,expected.get(m.id),m.id);
 assert.equal(m.policy_status,v1.metrics.find(x=>x.id===m.id)?.policy_status,m.id);
 for(const key of required)assert(Object.hasOwn(m.measurement_contract,key)&&m.measurement_contract[key]!==null&&m.measurement_contract[key]!==undefined&&m.measurement_contract[key]!=="",m.id+" missing "+key);
 assert.equal(m.measurement_contract.release_enabled,false,m.id);
 if(m.policy_status==="external_data_required")assert.equal(m.measurement_contract.source_status,"external_integration_required",m.id);
 if(["activity_detections","person_activity","visual_gender_presentation_estimate"].includes(m.key))assert.equal(m.measurement_contract.source_status,"excluded",m.id);
}
const coverage=v2.metrics.filter(m=>m.key==="monitoring_coverage");
assert.equal(coverage.length,6);
for(const m of coverage){
 assert.equal(m.source_contract,"wl_my_business_day_monitoring_v2",m.id);
 assert.match(m.measurement_contract.source,/wl_my_business_day_monitoring_v2.*0250/);
 assert.match(m.measurement_contract.denominator,/verified day count/);
 assert.match(m.measurement_contract.limitations,/historical|historic/);
}
const frozenDining=new Set(["estimated_table_sessions","estimated_covers","average_party_size","observed_time_to_first_service_minutes","observed_time_to_food_minutes","minimum_observed_dwell_minutes"]);
const dining=v2.metrics.filter(m=>m.industry==="restaurant"&&m.source_contract?.startsWith("wl_restaurant_business_day_v2.metrics."));
assert.equal(dining.length,12);
for(const m of dining){
 assert.match(m.measurement_contract.source,/wl_restaurant_business_day_v2/);
 if(frozenDining.has(m.key))assert.match(m.measurement_contract.reporting_placement,/0250/);
 else {
  assert.match(m.measurement_contract.reporting_placement,/Not in the 0250/);
  assert.match(m.measurement_contract.ai_availability,/Withheld/);
 }
}
console.log("PASS all 124 policy identities/statuses, complete measurement-contract fields, external and excluded release gates, and versioned source/frozen-report parity metadata");
