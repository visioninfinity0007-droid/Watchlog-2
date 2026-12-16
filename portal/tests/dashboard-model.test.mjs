import test from "node:test";import assert from "node:assert/strict";import {activitySeries,statusMix,availableMoney,providerTrend,accountTrend,managementPriorities} from "../app/owner/dashboard-model.mjs";
test("hourly activity takes peak, not sum; preserves zero and gaps",()=>assert.deepEqual(activitySeries([{hours:{a:{max:4},b:{max:0}}},{hours:{a:{max:7},b:{max:null},c:{max:"3"}}}],[{key:"a"},{key:"b"},{key:"c"}]).map(x=>[x.value,x.observed]),[[7,2],[0,1],[null,0]]));
test("site health preserves unknown evidence and connection",()=>assert.deepEqual(statusMix([{connected:true,evidence_1h:2},{connected:true,evidence_1h:0},{connected:false},{connected:true,evidence_1h:null},{}]),{receiving:1,quiet:1,offline:1,unknown:2}));
test("money is not invented from absent data",()=>{assert.equal(availableMoney(null),null);assert.equal(availableMoney(0),0);assert.equal(availableMoney("100"),null)});

const asOf="2026-12-04T09:00:00Z";
test("provider monthly history uses Karachi month, not mock, wrong currency or failed rows",()=>{const row={provider:"test-provider",currency:"PKR",status:"succeeded",amount_minor:123,created_at:"2026-10-31T20:00:00Z"};const rows=[row,{...row,provider:"mock"},{...row,currency:"USD"},{...row,status:"failed"},{...row,created_at:"2026-12-01T00:00:00Z",amount_minor:50}];assert.deepEqual(providerTrend({transactions:rows},asOf).map(p=>[p.key,p.value]),[["2026-10",0],["2026-11",123],["2026-12",50]]);assert.equal(providerTrend({transactions:[{...row,amount_minor:null}]},asOf),null);});
test("customer registration trend requires a complete directory and excludes labelled tests",()=>{const row={id:"a",name:"Customer A",created_at:"2026-11-10T00:00:00Z"};const rows=[row,{...row,id:"b",name:"Fixture (sample data)"},{...row,id:"c",created_at:"2026-12-01T00:00:00Z"}];assert.deepEqual(accountTrend({items:rows,total:3},asOf).map(p=>p.value),[0,1,1]);assert.equal(accountTrend({items:rows,total:4},asOf),null);assert.equal(accountTrend({items:[row,row],total:2},asOf),null);});

test("month outside rolling provider history is unknown, not partial revenue",()=>{const r={provider:"fixture",status:"succeeded",currency:"PKR",created_at:"2026-10-20T12:00:00Z",amount_minor:100};const points=providerTrend({transactions:[r]},"2026-12-31T12:00:00Z");assert.deepEqual(points.map(p=>p.value),[null,0,0]);assert.match(points[0].note,/outside/);});

const confirmedContext={site:{id:"a"},business_context:{site_id:"a",business_discovery:{source:"customer_confirmed",approved_at:asOf,answers:{priorities:"  Check service  demand  ",success:"Useful reports"}}}};
test("management priorities use only a confirmed current site profile",()=>{
  assert.deepEqual(managementPriorities(confirmedContext,"a"),{state:"confirmed",priorities:"Check service demand",success:"Useful reports"});
  assert.deepEqual(managementPriorities(confirmedContext,"b"),{state:"unknown"});
  assert.deepEqual(managementPriorities({...confirmedContext,business_context:{...confirmedContext.business_context,site_id:"b"}},"a"),{state:"unknown"});
  assert.deepEqual(managementPriorities(null,"a"),{state:"unknown"});
});
test("management priorities distinguish unconfirmed and invalid profiles",()=>{
  const ctx=profile=>({...confirmedContext,business_context:{site_id:"a",business_discovery:profile}});
  assert.deepEqual(managementPriorities(ctx({}),"a"),{state:"unconfirmed"});
  const approved=confirmedContext.business_context.business_discovery;
  for(const profile of [null,[],false,"",{...approved,source:"draft"},{...approved,approved_at:"invalid"},{...approved,answers:{priorities:"  "}},{...approved,answers:{priorities:42}},{...approved,answers:{priorities:"x".repeat(1801)}}]) assert.deepEqual(managementPriorities(ctx(profile),"a"),{state:"unknown"});
});
