import test from "node:test";
import assert from "node:assert/strict";
import {hourlySeries,dailyBars} from "../app/people/factory-series.mjs";
const date="2026-12-21",row={hour:12,visitors:4},series=hours=>hourlySeries({date,hours},"one",date);
test("preserves measured zero and absent hour",()=>{
 const v=series([row,{hour:5,visitors:0}]);
 assert.equal(v[12],4);assert.equal(v[5],0);assert.equal(v[4],null);assert.equal(v.length,24);
});
test("rejects ambiguous, wrong scope and malformed counts",()=>{
 for(const x of [null,row,{...row,site_id:"two"},{...row,site:{id:"two"}},{...row,date:"wrong"},{hour:24,visitors:0},{hour:5,visitors:-1},{hour:3,visitors:1.1}])assert.equal(series([row,x]),null);
 assert.equal(hourlySeries({date,hours:[]},"one","other"),null);
 assert.equal(hourlySeries({date,hours:[],site_id:"two"},"one",date),null);
});
test("only closed reviewed visits and reconciled days enter the graph",()=>{
 const d={date,reviewed:true,reconciled:true,entries:0,present:5,scheduled:10};
 assert.deepEqual(dailyBars([d]),[{date,visits:0,attendance:50}]);
 assert.deepEqual(dailyBars([{...d,reviewed:false,reconciled:false}]),[{date,visits:null,attendance:null}]);
 assert.equal(dailyBars([{...d,scheduled:0}])[0].attendance,null);
});
