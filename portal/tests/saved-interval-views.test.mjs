import test from "node:test";
import assert from "node:assert/strict";
import {validIntervalViews} from "../app/owner/saved-interval-views.mjs";
const site="site",date="2026-12-07",id="77777777-7777-4777-8777-777777777777";
const row={camera_id:id,label:"Office view",peak:6,sample_average:3.5,sample_count:4,represented_intervals:2};
const d={schema:"saved-interval-views-v1",site_id:site,date,status:"available",expected_intervals:44,saved_intervals:2,complete_intervals:0,views:[row]};
test("partial quarter-hour observations are distinct from hourly reviews",()=>{
 assert.ok(validIntervalViews(d,site,date));assert.ok(validIntervalViews({...d,views:[{...row,peak:0,sample_average:0}]},site,date));
 assert.ok(validIntervalViews({...d,saved_intervals:0,views:[]},site,date));
 for(const x of [{...d,complete_intervals:3},{...d,views:[row,row]},{...d,views:[{...row,sample_count:0}]},{...d,views:[{...row,sample_average:7}]},{...d,site_id:"foreign"}])assert.equal(validIntervalViews(x,site,date),false);
});
test("governed and unconfirmed sources cannot disclose counts",()=>{
 for(const status of ["governed_source_required","calendar_unconfirmed"]){assert.ok(validIntervalViews({...d,status,views:[]},site,date));assert.equal(validIntervalViews({...d,status},site,date),false);}
});
