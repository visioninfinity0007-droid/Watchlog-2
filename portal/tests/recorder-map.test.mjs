import test from "node:test";
import assert from "node:assert/strict";
import {buildPlan,recorderMap} from "../app/analytics/cameras/plan.mjs";
const now="2026-12-20T12:00:00Z";
const camera=(id,physical,name,extra={})=>({id,physical,name,excluded:false,monitored:true,capture:now,...extra});
const board={as_of:now,sites:[{tenant_id:"t",site_id:"s",unassigned:0,recorders:[
 {id:"a",connected:true,sync:now,checked:now,cameras:[
  camera("1","11","FG Store"),camera("2","2","FG Loading"),camera("3","3","Att. Machine"),
  camera("4","4","Private",{excluded:true})]},
 {id:"b",connected:false,sync:null,checked:now,cameras:[
  camera("5","2","Packing",{capture:null,monitored:false}),camera("6","3","FINISH GOODS WH",{capture:"2026-12-18T10:00:00Z"}),
  camera("7","4","Main gate",{capture:"2026-12-20T13:00:00Z"})]},
 {id:"c",cameras:[]}
]}]};
const plan=buildPlan(board,null,"s"),groups=recorderMap(plan);
test("recorder channels keep their identity, order and selection during outages",()=>{
 assert.deepEqual(groups[0].channels.map(c=>c.channel),["2","3","4","11"]);
 assert.equal(groups[1].channels[0].id,"5");
 assert.equal(groups[1].selected,2);
 assert.equal(groups[1].connection,false);
 assert.equal(groups[1].stale,true);
 assert.equal(groups[2].connection,null);
 assert.deepEqual(groups[1].channels.map(c=>c.imageState),["unknown","older","unknown"]);
 assert.equal(plan.rows[0].channel,"11");
});
test("warehouse, clock-in and dispatch stay separate, restrictions hide names",()=>{
 assert.deepEqual(plan.rows.map(c=>c.labels),[["stock"],["loading"],["attendance"],["excluded"],["stock"],["stock"],["flow","vehicles"]]);
 assert.equal(groups[0].eligible,3);
 assert.equal(groups[0].recent,3);
 assert.equal(JSON.stringify(groups).includes("Private"),false);
 assert.equal(groups[0].channels[2].imageState,"restricted");
});
test("rejected site, tenant, recorder and channel aliases",()=>{
 assert.throws(()=>buildPlan(board,null,"outside"));
 for(const patch of [{tenant_id:"foreign"},{recorder_id:"b"},{physical:"02"}]){
   const bad=structuredClone(board);
   Object.assign(bad.sites[0].recorders[0].cameras[0],patch);
   assert.throws(()=>buildPlan(bad,null,"s"));
 }
});
