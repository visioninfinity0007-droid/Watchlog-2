import test from "node:test";
import assert from "node:assert/strict";
import {checks,validPilot,validMapping,validChecks} from "../app/settings/association-pilot-model.mjs";
const site="site",inventory=Array.from({length:8},(_,i)=>({id:"77777777-7777-4777-8777-77777777777"+i,purpose:"common_area",configured:true}));
const mapping=Object.fromEntries(inventory.map(c=>[c.id,c.purpose])),attested=Object.fromEntries(Object.keys(checks).map(k=>[k,true]));
const d={schema:"association-pilot-v1",site_id:site,applicable:true,can_edit:true,inventory,mapping,checks:attested,evidence_ref:inventory[0].id,revision:1,status:"attested_ready",activation:"not_performed"};
test("exact eight camera mapping and explicit readiness checks",()=>{
 assert.ok(validMapping(mapping,inventory));assert.ok(validChecks(attested));assert.ok(validPilot(d,site));
 assert.equal(validMapping(Object.fromEntries(Object.entries(mapping).slice(1)),inventory),false);
 assert.equal(validMapping({...mapping,[inventory[0].id]:"access_road"},inventory),false);
 assert.equal(validChecks({...attested,network:"true"}),false);
});
test("foreign, drift and actual activation claims rejected",()=>{
 assert.equal(validPilot(d,"foreign"),false);
 assert.equal(validPilot({...d,activation:"active"},site),false);
 const drift={...d,inventory:inventory.slice(1)};
 assert.equal(validPilot(drift,site),false);
 assert.ok(validPilot({...drift,status:"mapping_changed"},site));
 assert.ok(validPilot({...d,checks:{...attested,field_acceptance:false},status:"preparation_incomplete"},site));
});
