import test from "node:test";
import assert from "node:assert/strict";
import {operationAreas} from "../app/people/operation-areas.mjs";
const cam={id:"c",device:"Unit A",channel:"1",labels:["stock"],monitored:true,restricted:false,connected:true,staleSync:false,imageState:"recent",rules:[{enabled:true}]};
const stock=rows=>operationAreas({rows}).find(a=>a.key==="stock");
test("missing inventory and empty areas are distinct",()=>{
 assert.equal(operationAreas(null),null);
 assert.equal(stock([]).status,"Location needed");
 assert.equal(stock([{...cam,monitored:false}]).status,"No views selected");
 assert.equal(stock([{...cam,restricted:true}]).total,0);
});
test("selected evidence excludes unselected and restricted inputs",()=>{
 const area=stock([cam,{...cam,id:"b",device:"Unit B",imageState:"older"},{...cam,id:"d",imageState:"unknown",rules:null},
  {...cam,id:"unselected",monitored:false},{...cam,id:"private",restricted:true}]);
 assert.deepEqual([area.total,area.selected,area.recent,area.old,area.unknown,area.rules],[4,3,1,1,1,null]);
 assert.deepEqual(area.views.map(c=>c.id),["c","b","d"]);
 assert.equal(area.status,"Coverage unknown");
});
test("recent images do not mask disconnection, stale sync or old evidence",()=>{
 assert.equal(stock([cam]).status,"Recent coverage");
 assert.equal(stock([{...cam,connected:false}]).status,"Check connection");
 assert.equal(stock([{...cam,connected:null}]).status,"Check recorder");
 assert.equal(stock([{...cam,staleSync:true}]).status,"Check recorder");
 assert.equal(stock([{...cam,imageState:"older"}]).status,"Coverage out of date");
});
