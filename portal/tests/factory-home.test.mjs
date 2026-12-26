import test from "node:test";
import assert from "node:assert/strict";
import {recorderCoverage,registers,projection,plot} from "../app/home/factory-model.mjs";
const id="plant",date="2026-09-30",tz="Asia/Karachi";
const key="2026-09-30T06:00:00Z",now=Date.parse(key);
const slot={key,label:"11 AM",shift:"First"};
const room={room:"Line",camera_id:"1",purpose:"assembly",hours:{[key]:{max:0}}};
const payload={site_id:id,date,timezone:tz,schema:"room-occupancy-v2",rooms:[room],hour_slots:[slot]};
const check=x=>projection(x,id,date,tz);
test("reject conflicting scope, repeated slots, cameras and malformed readings",()=>{
 assert.equal(check(payload),payload);
 for(const delta of [{site_id:"other"},{date:"2026-10-01"},{timezone:"UTC"},{rooms:[room,room]},{hour_slots:[slot,slot]},
 {rooms:[{...room,site_id:"other"}]},{rooms:[{...room,hours:{[key]:{max:-1}}}]}])assert.equal(check({...payload,...delta}),null);
});
test("current zero, future, missing area and shift are distinct",()=>{
 const at=t=>plot(payload,"All areas","","",t)[0];
 assert.equal(at(now-1).phase,"Future");
 assert.equal(at(now).peak,null);
 assert.equal(at(now+3600000).peak,0);
 assert.equal(plot(payload,"Production","Second","",now).length,0);
 assert.equal(plot(payload,"Security","First","",now+3600000)[0].peak,null);
});
test("two cameras show the highest single observation, never a sum",()=>{
 const views=[4,7].map((max,i)=>({...room,camera_id:String(i),hours:{[key]:{max}}}));
 assert.equal(plot({...payload,rooms:views},"Production","First","",now)[0].peak,7);
});
test("visitor count requires positive records or a reviewed close and excludes contractors",()=>{
 const v={site_id:id,date,timezone:tz,schema:"visit-day-v1",status:"closed",completeness:"reviewed",records:[],recorded_visits:0,open_visits:0,can_register:false,can_close:false};
 const read=x=>registers(null,{...v,...x},id,date,tz);
 assert.equal(read({}).arrivals,0);
 assert.equal(read({status:"provisional"}).arrivals,null);
 assert.equal(read({site_id:"other"}).arrivals,null);
 assert.equal(read({}).present,null);
 assert.equal(read({records:[{arrived_at:key,departed_at:key,category:"contractor",id:"c"}],recorded_visits:1}).arrivals,0);
});

import {dailyTargets,historySources} from "../app/home/factory-model.mjs";
test("history separates absent and partial results and fails closed on wrong site",()=>{
 const h={schema:"saved-interval-views-v1",site_id:id,date,status:"available",expected_intervals:12,saved_intervals:10,complete_intervals:9,views:[]};
 assert.equal(historySources(h,null,id,date).history,h);
 for(const bad of [{site_id:"other"},{date:"2000-01-01"},{complete_intervals:11},{saved_intervals:14}])
  assert.equal(historySources({...h,...bad},null,id,date).history,null);
 assert.equal(dailyTargets(null,h,null,null)[1][1],75);
 assert.equal(dailyTargets(null,{...h,expected_intervals:0},null,null)[1][1],null);
});
test("goal preview only uses reconciled staff and matching reviewed measurements",()=>{
 const m={key:"a",label:"Entries",value:5,unit:"entries",denominator:3,denominator_unit:"hours"};
 const saved={date,rows:[m]},period={days:[{date,status:"reviewed",measurements:[m]}]};
 const staff={attendance:{status:"incomplete",confirmed_present:9,scheduled:10}};
 const targets=()=>dailyTargets(staff,null,period,saved);
 assert.equal(targets()[0][1],null);
 assert.equal(targets()[3][1],5);
 staff.attendance.status="reconciled";
 assert.equal(targets()[0][1],90);
 period.days[0].status="provisional";
 assert.equal(targets().length,3);
});

import {completedWeekEnd} from "../app/home/factory-model.mjs";
test("weekly comparisons end on completed site dates only",()=>{
 assert.equal(completedWeekEnd("2026-01-01","2026-01-01"),"2025-12-31");
 assert.equal(completedWeekEnd("2024-03-01","2024-03-01"),"2024-02-29");
 assert.equal(completedWeekEnd("2026-12-21","2026-12-23"),"2026-12-21");
 assert.equal(completedWeekEnd("2026-12-24","2026-12-23"),null);
 assert.equal(completedWeekEnd("2026-02-29","2026-12-23"),null);
});

test("recorder status uses actual checks, never channel totals or page refresh time",()=>{
 const row={checked:key,connected:true,cameras:Array(16).fill({})};
 const plan={asOf:now,site:{recorders:[row,{...row,connected:false}]}};
 assert.deepEqual(recorderCoverage(plan,now),{total:2,unknown:0,offline:1,latest:now});
 assert.equal(recorderCoverage(plan,now+900001).offline,null);
 assert.equal(recorderCoverage({...plan,asOf:now+3600000},now+3600000).unknown,2);
 for(const checked of [null,"invalid",new Date(now+90000).toISOString()]){
  const x=recorderCoverage({asOf:now,site:{recorders:[row,{...row,checked}]}},now);
  assert.equal(x.unknown,1);assert.equal(x.offline,null);
 }
 assert.equal(recorderCoverage(null,now),null);
});
