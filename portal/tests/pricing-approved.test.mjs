import test from "node:test";
import assert from "node:assert/strict";
import approved from "../../deploy/wordpress/themes/watchlog/pricing-approved.js";
const rates={available:true,currency:"PKR",label:"Approved fixture",revision:2,base_rate_minor:123000,feature_rates:{visitor_flow:25000,vehicle_flow:0}};
test("only a complete approved public projection is accepted",()=>{
 assert.equal(approved.validate(rates),true);
 for(const x of [{available:false},{...rates,currency:"USD"},{...rates,revision:0},{...rates,feature_rates:{invalid:100}},{...rates,base_rate_minor:-1},{...rates,feature_rates:{visitor_flow:"25000"}}])assert.ok(!approved.validate(x));
});
test("per-camera feature quantities across multiple sites use exact approved rates",()=>{
 assert.deepEqual(approved.calculate(rates,"2","8",{visitor_flow:"6",vehicle_flow:"4"}),{sites:2,cameras:16,baseMinor:1968000,featureMinor:150000,totalMinor:2118000,lines:[{key:"visitor_flow",cameras:6,amountMinor:150000},{key:"vehicle_flow",cameras:4,amountMinor:0}]});
});
test("missing, invalid, over-capacity and unpriced quantities cannot produce an estimate",()=>{
 for(const [s,c,f] of [["0","8",{}],["1","301",{}],["1","8",{visitor_flow:"9"}],["1","8",{visitor_flow:"1.5"}],["1","8",{occupancy:"1"}],["1","8",{visitor_flow:""}],["1","8",{visitor_flow:"-1"}]])assert.equal(approved.calculate(rates,s,c,f),null);
 assert.equal(approved.calculate({available:false},"1","8",{}),null);
});
test("explicit zero base and included feature are distinct from unavailable rates",()=>{
 assert.equal(approved.calculate({...rates,base_rate_minor:0},"1","8",{vehicle_flow:"8"}).totalMinor,0);
 assert.equal(approved.calculate({...rates,feature_rates:{}},"1","8",{vehicle_flow:"8"}),null);
});
