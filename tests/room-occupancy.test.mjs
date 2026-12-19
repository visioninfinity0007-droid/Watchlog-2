// 0181: owners see people per room by hour, not "activity episodes". Run: node --test tests/room-occupancy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");

test("the hour-by-hour view is people in each room, read from the owner function", () => {
  const src = read("owner/room-occupancy.js");
  assert.match(src, /rpc\("wl_my_room_occupancy_v2"/);
  assert.match(src, /const heading = title \|\| "People seen by area"/);
  assert.match(src, /Peak people seen in each camera view, not unique people or combined room totals/);
  assert.doesNotMatch(src, /episode|detection|still|snapshot|image/i);
});

test("Home, Insights and Reports show room counts instead of the episode timeline and area bars", () => {
  const mod = read("owner/site-modules.js");
  assert.match(mod, /\(want\("timeline"\) \|\| want\("zones"\)\) && <RoomOccupancy siteId=\{siteId\} date=\{date\}/);
  assert.doesNotMatch(mod, /\{want\("timeline"\) && <SiteTimeline/);
  const insights=read("analytics/page.js");
  assert.match(insights, /<RoomOccupancy key=\{siteId\+":"\+String\(reportDate\|\|siteDayDate\)\} siteId=\{siteId\} date=\{reportDate\|\|siteDayDate\|\|undefined\} profile=\{profile.key\} first\/>/);
  assert.doesNotMatch(insights, /<SiteOperations /);
  assert.match(read("reports/customer-workspace.js"), /date=\{r\.view==="yesterday"\?\(r\.snapshot\?\.report_date\|\|r\.officeDay\?\.meta\?\.date\|\|null\):null\}/);
});

test("Insights hides detection trends and empty rule panels for business sites", () => {
  const src = read("analytics/page.js");
  assert.match(src, /<IndustryPeriod siteId=\{siteId\} profile=\{profile.key\} days=\{days\} endDate=\{reportDate\|\|siteDayDate\} calendar=\{days===30\|\|restaurantComposer\}\/>/);
  assert.doesNotMatch(src, /<LegacyCharts|<DetectionTrend|<Section title="What changed"/);
  assert.match(src, /They are not combined into one business total/);
});

test("the daily report shows the customer's own analytics when present", () => {
  const src = read("reports/customer-workspace.js");
  assert.match(src, /title="Your custom analytics"/);
  assert.match(src, /<CustomMetrics items=\{p\.custom_metrics\}\/>/);
});

test("0182: only a confirmed count for the exact camera-hour may be zero", async () => {
  const src=read("owner/room-occupancy.js");
  const code=src.match(/export function confirmedViewCount\(v\) \{[\s\S]*?\n\}/)[0];
  const {confirmedViewCount}=await import("data:text/javascript,"+encodeURIComponent(code));
  assert.equal(confirmedViewCount({max:0}),0);
  assert.equal(confirmedViewCount({max:4}),4);
  for(const v of [null,undefined,{}, {max:null},{max:-1},{max:1.5},{max:"0"},{max:NaN}])assert.equal(confirmedViewCount(v),null);
  assert.match(src, /const n = confirmedViewCount\(v\)/);
  assert.match(src, /\{n === null \? "\u2014" : n\}/u);
  assert.doesNotMatch(src, /reviewed\.has\(h\)|"1\+"/);
  assert.match(src, /r\.data\?\.schema !== "room-occupancy-v2"/);
  assert.match(src, /String\(r\.data\?\.site_id\) !== String\(siteId\)/);
  assert.match(src, /date && r\.data\?\.date !== date/);
});

test("0192: a count that could not be confirmed shows a dash, never a false zero", () => {
  const room = read("owner/room-occupancy.js");
  assert.match(room, /typeof m\.total === "number" \|\| m\.total === null/);
  assert.match(room, /"Not confirmed"/);
  assert.match(room, /return typeof m\?\.total === "number" \? m\.total : "not confirmed";/);
  const report = read("reports/customer-workspace.js");
  assert.match(report, /typeof x\.value==="number"\|\|x\.value===null/);
  assert.match(report, /title="Not confirmed">—<\/b>/);
});

import {safeRows,periodRows,industryMetrics} from "../portal/app/owner/industry-measurements.mjs";

test("calendar comparisons bound scheduled dates and retain measured zero",()=>{
 const end="2026-03-01";
 const row=(date,peak)=>({date,views:[{camera_id:"a",purpose:"reception",peak,confirmed_hours:peak===null?0:1}]});
 const days=[row("2026-01-30",9),row("2026-01-31",0),row(end,null)];
 const data={schema:"room-occupancy-period-v2",site_id:"example",schedule_configured:true,days};
 const valid=items=>safeRows({...data,days:items},"example",30,end);
 assert.ok(valid(days));
 const {start,rows}=periodRows(days,30,end,true);
 assert.equal(start,"2026-01-31");
 assert.deepEqual(rows.map(r=>r.date),[start,end]);
 assert.deepEqual(rows.map(r=>industryMetrics("office",{hour_slots:[{key:"day"}],rooms:r.views.map(v=>({...v,hours:{day:{max:v.peak}}}))})[0].value),[0,null]);
 assert.equal(periodRows(days,7,end,false).rows.length,3);
 for(const bad of [[...days,days[2]],[row("2026-02-30",1)],[row("2026-03-02",1)],[row(end,1.5)],[{...days[0],site_id:"other"}],[{date:end,views:[{peak:0,confirmed_hours:0}]}]])assert.equal(valid(bad),false);
});
