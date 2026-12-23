import test from "node:test";
import assert from "node:assert/strict";
import {planUrl,planFilters} from "../app/analytics/cameras/plan.mjs";
test("camera task, recorder and selection survive refresh and reset within the selected day",()=>{
 const base="https://example.test/analytics/cameras/?site=a&date=2026-01-01&shift=day#plan-list";
 const next=planUrl(base,"a","loading","r5","off");
 assert.deepEqual(planFilters(new URL(next).searchParams,[{id:"r5"}]),{task:"loading",device:"r5",filter:"off"});
 assert.equal(planUrl(next,"a","all","","all"),base);
});
test("unavailable and ambiguous selections require explicit reset",()=>{
 for(const q of ["use=constructor","recorder=other","cameraStatus=x","use=loading&use=flow","recorder=r&recorder=r"]){
  assert.equal(planFilters(new URLSearchParams(q),[{id:"r"}]),null);
 }
});
