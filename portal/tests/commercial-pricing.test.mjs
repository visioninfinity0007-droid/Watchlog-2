import test from "node:test";
import assert from "node:assert/strict";
import {minor,rateCards,estimateQuote} from "../app/owner/commercial-pricing.mjs";
const card={id:"77777777-7777-4777-8777-777777777777",revision:1,name:"Fixture rates",active:true,currency:"PKR",base_rate_minor:123000,feature_rates:{visitor_flow:25000,vehicle_flow:0}};
const line={camera_id:"a",feature_key:"visitor_flow",rate:"99999"};
test("PKR minor units use decimal parsing and explicit zero",()=>{
 assert.equal(minor("0"),0);assert.equal(minor("0.29"),29);assert.equal(minor("1000000.00"),100000000);
 for(const v of ["","-1","1.234","1e2","1000000.01",null])assert.equal(minor(v),null);
});
test("rate cards require complete valid data and unique ids",()=>{
 assert.deepEqual(rateCards({cards:[card]}),[card]);assert.deepEqual(rateCards({cards:[]}),[]);
 for(const c of [{...card,revision:0},{...card,currency:"USD"},{...card,feature_rates:{unknown:5}},{...card,feature_rates:{visitor_flow:null}},{...card,base_rate_minor:"123"}])assert.equal(rateCards({cards:[c]}),null);
 assert.equal(rateCards({cards:[card,card]}),null);assert.equal(rateCards({}),null);
});
test("approved rate card overrides editable price fields and preserves zero",()=>{
 const q=estimateQuote({card,cameras:["a","b"],base:"9999",lines:[line,{camera_id:"b",feature_key:"vehicle_flow",rate:"900"}]});
 assert.equal(q.total,271000);assert.equal(q.baseMinor,123000);assert.equal(q.features[0].rate_minor,25000);assert.equal(q.features[1].rate_minor,0);
});
test("quote validates selected feature and camera, duplicates and retired cards",()=>{
 for(const input of [{lines:[{...line,feature_key:"occupancy"}]},{lines:[{...line,camera_id:"foreign"}]},{lines:[line,line]},{cameras:["a","a"]},{card:{...card,active:false}},{cameras:[]}])assert.equal(estimateQuote({card,cameras:["a"],lines:[line],...input}),null);
});
test("negotiated rates remain explicit and no implicit free service",()=>{
 assert.equal(estimateQuote({cameras:["a"],base:"",lines:[]}),null);
 assert.equal(estimateQuote({cameras:["a"],base:"1230.15",lines:[{...line,rate:"250.25"}]}).total,148040);
});


test("expired renewal candidates match exact camera and feature scope, never active, cancelled or used",async()=>{
 const {renewalCandidates}=await import("../app/owner/commercial-pricing.mjs");
 const q={id:"new",site_id:"site",state:"accepted",camera_ids:["a","b"],features:[{camera_id:"a",feature_key:"visitor_flow"},{camera_id:"b",feature_key:"occupancy"}]};
 const old={...q,id:"old",camera_ids:["b","a"],features:[...q.features].reverse(),fulfillment:{quote_id:"old",site_id:"site",state:"expired"}};
 assert.deepEqual(renewalCandidates(q,[q,old]),[old]);
 const active={...old,fulfillment:{...old.fulfillment,state:"authorized"}};
 assert.deepEqual(renewalCandidates(q,[q,active],"advance"),[active]);
 assert.deepEqual(renewalCandidates(q,[q,old],"advance"),[]);
 assert.deepEqual(renewalCandidates(q,[active,{...q,id:"successor",fulfillment:{renewal_of:"old"}}],"advance"),[]);

 for(const change of [{site_id:"elsewhere"},{features:q.features.slice(0,1)},{fulfillment:{...old.fulfillment,state:"authorized"}},{fulfillment:{...old.fulfillment,state:"cancelled"}}])assert.deepEqual(renewalCandidates(q,[{...old,...change}]),[]);
 assert.deepEqual(renewalCandidates(q,[old,{...q,id:"successor",fulfillment:{renewal_of:"old"}}]),[]);
});


test("changed scope is separate, expired direct predecessor only",async()=>{
 const {renewalCandidates}=await import("../app/owner/commercial-pricing.mjs");
 const q={id:"new",site_id:"site",state:"accepted",camera_ids:["a"],features:[{camera_id:"a",feature_key:"occupancy"}]};
 const old={...q,id:"old",features:[{camera_id:"a",feature_key:"visitor_flow"}],fulfillment:{quote_id:"old",site_id:"site",state:"expired",separate_period:false}};
 assert.deepEqual(renewalCandidates(q,[old],"changed"),[old]);
 assert.deepEqual(renewalCandidates(q,[old]),[]);
 for(const x of [{...old,features:q.features},{...old,fulfillment:{...old.fulfillment,separate_period:true}},{...old,fulfillment:{...old.fulfillment,state:"authorized"}},{...old,site_id:"foreign"}])assert.deepEqual(renewalCandidates(q,[x],"changed"),[]);
});
