import test from "node:test";
import assert from "node:assert/strict";
import {kinds,validWarehouseDay} from "../app/settings/warehouse-record-model.mjs";
const id="77777777-7777-4777-8777-777777777777",site="site",date="2026-12-07";
const row={id,enabled:true,state:"recorded",record_count:2,kinds:{...Object.fromEntries(Object.keys(kinds).map(k=>[k,0])),dispatch:1,goods_received:1}};
const data={schema:"warehouse-record-day-v1",site_id:site,date,status:"stored_records_only",source_window_completeness:"unknown",window_start:"2026-12-07T08:00:00Z",window_end:"2026-12-07T18:00:00Z",sources:[row]};
test("stored record counts are exact and source completeness remains unknown",()=>{
 assert.ok(validWarehouseDay(data,site,date));
 for(const d of [{...data,source_window_completeness:"complete"},{...data,sources:[row,row]},{...data,sources:[{...row,record_count:3}]},{...data,sources:[{...row,kinds:{...row.kinds,dispatch:-1}}]}])assert.equal(validWarehouseDay(d,site,date),false);
 assert.equal(validWarehouseDay(data,"other",date),false);
});
test("empty sources and oversized windows cannot become business zero",()=>{
 assert.ok(validWarehouseDay({...data,sources:[{id,enabled:false,state:"no_records",record_count:null,kinds:null}]},site,date));
 assert.equal(validWarehouseDay({...data,sources:[{id,enabled:false,state:"no_records",record_count:0,kinds:null}]},site,date),false);
 assert.ok(validWarehouseDay({...data,status:"limit_exceeded",sources:[]},site,date));
 assert.equal(validWarehouseDay({...data,status:"limit_exceeded"},site,date),false);
});
