import assert from "node:assert/strict";
import {historyPlan as plan} from "../tools/history-plan.mjs";
const scope={tenant:"alpha",site:"plant"},from="2026-01-01T00:00:00Z",to="2026-01-01T01:00:00Z";
const cameras=["r1","r2","r3","r4"].map((recorder,i)=>({...scope,id:"c"+i,channel:1,recorder,selected:i!==3,excluded:i===2}));
const events=cameras.map((c,i)=>({...scope,camera:c.id,id:"e"+i,channel:1,recorder:c.recorder,captured:from,available:true}));
const batch={...scope,from,to,cameras,events},a=plan(batch);
assert.equal(a.rows.length,4);assert.equal(a.held,2);assert.equal(a.rows[0].refs.length,2);
assert.equal(a.rows[1].state,"missing");
assert.deepEqual(plan({...batch,events:events.toReversed(),checkpoint:a.rows}),a);
assert.equal(plan({...batch,events:[...events,events[0]]}).duplicates,1);
for(const patch of [{tenant:"other"},{site:"other"},{captured:to},{captured:"2026-01-01"},{recorder:"r2"},{channel:2},{id:""}])
 assert.throws(()=>plan({...batch,events:[{...events[0],...patch}]}));
assert.throws(()=>plan({...batch,events:[...events,{...events[1],id:"e0"}]}));
const reviewed={...a.rows[0],state:"reviewed",receipt:"confirmed"};
assert.equal(plan({...batch,checkpoint:[reviewed]}).rows[0].state,"reviewed");
assert.equal(plan({...batch,checkpoint:[reviewed],events:events.slice(1)}).rows[0].state,"changed");
assert.throws(()=>plan({...batch,checkpoint:[{...reviewed,receipt:null}]}));
assert.throws(()=>plan({...batch,checkpoint:[{...reviewed,site:"other"}]}));
assert.throws(()=>plan({...batch,to:"2026-01-03T00:00:00Z"}));
assert.throws(()=>plan({...batch,cameras:[...cameras,{...cameras[0],id:"dup"}]}));
assert.equal(plan({...batch,checkpoint:[{...reviewed,state:"failed"}]}).rows[0].state,"failed");
console.log("PASS history scope, bounds, duplicates, exclusions, order, resume and changed evidence");

assert.equal(a.rows[0].coverage,"complete");
assert.deepEqual(a.rows[1].missingCameras,["c0","c1"]);
const partial=plan({...batch,events:[events[0],{...events[0],id:"more"}]});
assert.equal(partial.rows[0].coverage,"partial");
assert.deepEqual(partial.rows[0].missingCameras,["c1"]);
const expanded=plan({...batch,cameras:cameras.map(c=>({...c,selected:true})),checkpoint:[reviewed]});
assert.equal(expanded.rows[0].state,"changed");
assert.equal(expanded.rows[0].receipt,undefined);
assert.equal(plan({...batch,cameras:cameras.map(c=>({...c,selected:false}))}).rows[0].coverage,"unconfigured");
assert.throws(()=>plan({...batch,checkpoint:[{...reviewed,time:to}]}));
assert.throws(()=>plan({...batch,checkpoint:[reviewed,{...a.rows[1],state:"reviewed",receipt:reviewed.receipt}]}));
assert.throws(()=>plan({...batch,events:[{...events[0],captured:"2026-01-01T00:00:00"}]}));
assert.throws(()=>plan({...batch,from:"2026-02-30T00:00:00Z",to:"2026-03-02T01:00:00Z"}));

import {historicalCoverage} from "../tools/history-plan.mjs";
const objective={...scope,camera:"c0",channel:1,recorder:"r1",from,to,approved:true,objective:"Gate direction",revision:"1"};
const [hour]=historicalCoverage(batch,[objective]);
assert.equal(hour.cameras[0].captured,1);
assert.equal(hour.cameras[0].assigned,4);
assert.equal(hour.cameras[1].assigned,0);
assert.deepEqual(hour.reasons,["missing_images","purpose_unconfirmed","review_incomplete"]);
for(const patch of [{site:"foreign"},{camera:"c2",recorder:"r3"},{camera:"c3",recorder:"r4"},{channel:9},{approved:false},{revision:""},{to:from}])
 assert.throws(()=>historicalCoverage(batch,[{...objective,...patch}]));
assert.throws(()=>historicalCoverage(batch,[objective,objective]));
const short=historicalCoverage({...batch,to:"2026-01-01T00:30:00Z"},[{...objective,from:"2026-01-01T00:01:00Z"}])[0];
assert.equal(short.cameras[0].assigned,1);
assert.ok(short.reasons.includes("partial_window"));
assert.ok(historicalCoverage({...batch,checkpoint:[{...reviewed,state:"failed"}]})[0].reasons.includes("review_failed"));
assert.ok(historicalCoverage({...batch,checkpoint:[reviewed],events:events.slice(1)})[0].reasons.includes("changed_inputs"));

import {planReviewDay} from "../tools/history-plan.mjs";
{
 const assignments=[{...scope,camera:"c0",channel:1,recorder:"r1",objective:"presence",revision:"v1",approved:true,from,to}];
 const frames=[...events,{...events[0],captured:"2026-01-01T00:08:00Z",id:"later"}];
 const input={...batch,events:frames};
 const result=planReviewDay(input,assignments,["c0","c2","c3"],to);
 assert.deepEqual(result.groups[0].quarters[0].batches[0].map(x=>x.id),["e0","later"]);
 assert.equal(result.missing,3);
 assert.equal(result.publishable,false);
 assert.equal(planReviewDay(input,[],["c0"],to).groups[0].quarters[0].blocked,"purpose_unconfirmed");
 assert.equal(planReviewDay(input,assignments,["c0"],"2026-01-05T00:00:00Z").groups[0].quarters[0].batches.length,0);
 assert.throws(()=>planReviewDay(input,assignments,["c0","c0"],to));
 assert.throws(()=>planReviewDay({...input,from:"2026-01-01T00:15:00Z"},assignments,["c0"],to));
}
