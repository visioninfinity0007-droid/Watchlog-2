import test from "node:test";
import assert from "node:assert/strict";
import {securitySummary,incidentLink} from "../app/people/security-summary.mjs";
const cam=(n,open,extra={})=>({name:"Camera "+n,id:"55555555-5555-4555-8555-55555555555"+n,device:"Recorder "+n,channel:"1",open,restricted:false,...extra});
const board=(rows,open=6)=>({site:{site_id:"plant",open},rows});
test("unresolved counts preserve site-only and restricted cases",()=>{
 const x=securitySummary(board([cam(1,1),cam(2,3),cam(3,1,{restricted:true})]),"plant");
 assert.deepEqual(x.rows.map(c=>c.open),[3,1]);
 assert.equal(x.remaining,2);
 assert.equal(x.total,6);
 assert.equal(JSON.stringify(x).includes("Camera 3"),false);
 assert.equal(securitySummary(board([],0),"plant").total,0);
});
test("no false totals or invented camera counts",()=>{
 for(const b of [null,board([cam(1,7)]),board([cam(1,1),cam(1,1)]),board([cam(1,1,{site_id:"other"})]),board([],null)])
  assert.equal(securitySummary(b,"plant").total,null);
 assert.equal(securitySummary(board([]),"different").total,null);
 assert.equal(securitySummary(board([cam(1,null)]),"plant").remaining,null);
});
test("queue, camera and calendar links stay distinct",()=>{
 const camera=cam(1,1).id;
 assert.equal(incidentLink("plant"),"/incidents/?site=plant&queue=unresolved");
 assert.equal(incidentLink("plant",{camera}),"/incidents/?site=plant&queue=unresolved&camera="+camera);
 assert.equal(incidentLink("plant",{date:"2026-12-20"}),"/incidents/?site=plant&reportDay=2026-12-20");
 for(const args of [{camera:"invalid"},{date:"2026-02-29"},{camera,date:"2026-12-01"}])assert.equal(incidentLink("plant",args),null);
});
