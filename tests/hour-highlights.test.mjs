// 0195 (Phase 3, item 4): owners see the hourly highlights. Run: node --test tests/hour-highlights.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");

test("the hourly highlights read the owner function and show summary, items to check and areas", () => {
  const src = read("owner/hour-highlights.js");
  assert.match(src, /rpc\("wl_my_hour_highlights", \{ p_site_id: siteId, p_date: date \|\| null \}\)/);
  assert.match(src, /Hour by hour/);
  assert.match(src, /groupSame\(h\.to_check\)\.map/);
  assert.match(src, /groupSame\(h\.seen\)\.map/);
  assert.doesNotMatch(src, /picture|image|still|snapshot|ChatGPT|review(er)? /i);
});

test("Home, Insights and Reports show the hourly highlights next to the room counts", () => {
  const mod = read("owner/site-modules.js");
  assert.match(mod, /import HourHighlights from "\.\/hour-highlights";/);
  // Home passes shown={1} (compact); Insights and Reports show the default number of hours.
  assert.match(mod, /\(want\("timeline"\) \|\| want\("zones"\)\) && <HourHighlights siteId=\{siteId\} date=\{date\} shown=\{compact \? 1 : undefined\} \/>/);
});
