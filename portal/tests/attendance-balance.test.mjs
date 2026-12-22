import test from "node:test";
import assert from "node:assert/strict";
import {attendanceBalance} from "../app/people/attendance-balance.mjs";
test("missing counts do not become zero",()=>{
 for(const invalid of [null,[],[1,1,0],[5,1,null,4],[1,1,0,NaN],[2,1.5,0,0],[1,2,-1,0],[100001,100001,0,0]])assert.equal(attendanceBalance(invalid),null);
 assert.equal(attendanceBalance([0,0,0,0]).gap,0);
});
test("unresolved records are counted separately in the draft",()=>{
 assert.equal(attendanceBalance([12,9,2,0]).gap,1);
 assert.equal(attendanceBalance([12,9,2,1]).gap,0);
 assert.equal(attendanceBalance([12,9,2,3]).gap,-2);
});
