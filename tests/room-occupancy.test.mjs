// 0181: owners see people per room by hour, not "activity episodes". Run: node --test tests/room-occupancy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");

test("the hour-by-hour view is people in each room, read from the owner function", () => {
  const src = read("owner/room-occupancy.js");
  assert.match(src, /rpc\("wl_my_room_occupancy"/);
  assert.match(src, /People in each room/);
  assert.match(src, /Most people seen at once in each room during the hour/);
  assert.doesNotMatch(src, /episode|detection|still|snapshot|image/i);
});

test("Home, Insights and Reports show room counts instead of the episode timeline and area bars", () => {
  const mod = read("owner/site-modules.js");
  assert.match(mod, /\(want\("timeline"\) \|\| want\("zones"\)\) && <RoomOccupancy siteId=\{siteId\} date=\{date\}/);
  assert.doesNotMatch(mod, /\{want\("timeline"\) && <SiteTimeline/);
  assert.match(read("analytics/page.js"), /<SiteOperations profile=\{profile\} day=\{siteDay\} siteId=\{siteId\} date=\{dayDate\|\|null\} first\/>/);
  assert.match(read("reports/customer-workspace.js"), /date=\{r\.view==="yesterday"\?\(r\.snapshot\?\.report_date\|\|r\.officeDay\?\.meta\?\.date\|\|null\):null\}/);
});

test("Insights hides detection trends and empty rule panels for business sites", () => {
  const src = read("analytics/page.js");
  assert.match(src, /const legacyCharts=!business;/);
  assert.match(src, /\{legacyCharts&&op&&<Section title="What changed"/);
});

test("the daily report shows the customer's own analytics when present", () => {
  const src = read("reports/customer-workspace.js");
  assert.match(src, /title="Your custom analytics"/);
  assert.match(src, /<CustomMetrics items=\{p\.custom_metrics\}\/>/);
});

test("0182: an hour shows 0 only when its review counted rooms, otherwise a dash", () => {
  const src = read("owner/room-occupancy.js");
  assert.match(src, /const reviewed = new Set\(rooms\.flatMap\(\(r\) => Object\.keys\(r\.hours \|\| \{\}\)\.map\(Number\)\)\);/);
  assert.match(src, /\{n === null \? \(reviewed\.has\(h\) \? "0" : "—"\) : seenOnly \? "1\+" : n\}/);
  // 0223: the recorder detected someone the hour's count could not confirm: "1+", never a false 0
  assert.match(src, /const seenOnly = n === 0 && v\?\.detected === true;/);
  assert.match(src, /\{typeof v === "number" \? v : "—"\}/);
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
