import test from "node:test";
import assert from "node:assert/strict";
import {visitGroups,visitPage,visitKinds} from "../app/people/visit-groups.mjs";
const records=Array.from({length:25},(_,i)=>({id:"Entry-"+i,category:Object.keys(visitKinds)[i%5],departed_at:i%2?null:"2026-12-19T06:30:00Z"}));
test("keep visitor types separate and count missing departures",()=>{
 const grouped=visitGroups(records);
 assert.equal(grouped.length,5);
 assert.equal(grouped.reduce((n,r)=>n+r.pending,0),12);
 assert.ok(grouped.every(g=>g.count===5));
 assert.deepEqual(visitGroups([]),[]);
 assert.throws(()=>visitGroups([{category:"unrecognized"}]));
});
test("combine reference, category and pending filters before pagination",()=>{
 assert.equal(visitPage(records,{page:10}).items.length,5);
 assert.equal(visitPage(records,{pending:true,page:2}).items.length,2);
 assert.deepEqual(visitPage(records,{kind:"contractor",pending:true,query:" ENTRY-17 "}).items,[records[17]]);
 assert.equal(visitPage(records,{kind:"visitor",query:"entry-17"}).matched,0);
 assert.equal(visitPage([]).index,0);
 assert.equal(records.length,25);
});
