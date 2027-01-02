import test from "node:test";
import assert from "node:assert/strict";
import {inventory,filterList} from "../app/control-room/inventory.mjs";
const recorders=Array.from({length:5},(_,i)=>({id:"r"+i,name:"Recorder "+(i+1)}));
const cameras=recorders.flatMap((r,i)=>Array.from({length:16},(_,j)=>({id:r.id+"-"+j,channel:j+1,name:"View "+(j+1),recorder_id:r.id,monitor:i===0,signal_status:j===1?"disconnected":"working"})));
const ctx={site:{id:"test"},cameras,connectivity:{agent_online:true}};
test("all mapped channels, overlapping numbers, no activation",()=>{
 const a=inventory(ctx,"test",recorders);
 assert.equal(a.list.length,80);
 assert.deepEqual(a.devices.map(r=>r.count),[16,16,16,16,16]);
 assert.equal(filterList(a.list,"r3","Not monitored","View 13").length,1);
 assert.equal(filterList(a.list,"","Online","").length,15);
 assert.equal(filterList(a.list,"","Needs attention","").length,1);
 assert.equal(filterList(a.list,"","Not monitored","").length,64);
 assert.equal(filterList(inventory({...ctx,connectivity:{}}, "test",recorders).list,"","Online","").length,0);
});
test("reject mixed sites, duplicates and unknown recorders",()=>{
 assert.equal(inventory(ctx,"other",recorders),null);
 for(const extra of [{id:"new",site_id:"other"},{id:"new",recorder_id:"unknown"},{id:"new",channel:"01"},{}])
  assert.equal(inventory({...ctx,cameras:[...cameras,{...cameras[0],...extra}]},"test",recorders),null);
});
import {validPlan,quote} from "../app/factory/modules.mjs";
test("area choices are distinct and scoped",()=>{
 const d={module:"vehicles",site:"test",revision:1,state:"coming",choices:[{camera:"v",area:"entry"}]};
 const rows=[{id:"v"}];
 assert.ok(validPlan(d,"test","vehicles",rows));
 for(const change of [{module:"warehouse"},{site:"other"},{choices:d.choices.concat(d.choices)},{choices:[{camera:"v",area:"unloading"}]}])
 assert.equal(validPlan({...d,...change},"test","vehicles",rows),false);
 assert.equal(validPlan(d,"test","vehicles",[{id:"v",restricted:true}]),false);
});
test("unapproved pricing stays unavailable; test quotes use selected quantity",()=>{
 assert.equal(quote({},2),null);
 const d={base:20,rate:2.55,currency:"PKR"};
 assert.equal(quote(d,2).total,25.1);
 assert.equal(quote(d,10).total,45.5);
});
import {periods} from "../app/factory/modules.mjs";
test("report rejects foreign, repeated and out-of-date activity",()=>{
 const hour="2027-01-01T10:00:00Z";
 const p={camera_id:"v",area:"entry",hour,first_seen:hour,last_seen:hour,incident:"1&site=bad"};
 const d={module:"vehicles",site:"test",date:"2027-01-01",timezone:"UTC",configured:true,periods:[p]};
 const check=x=>periods({...d,...x},"test","vehicles",d.date,"UTC",[{id:"v"}]);
 assert.equal(check({})[0].incident,null);
 for(const x of [{site:"other"},{periods:[p,p]},{periods:[{...p,camera_id:"wrong"}]},{configured:false},{date:"2026-12-31"}])assert.equal(check(x),null);
});
