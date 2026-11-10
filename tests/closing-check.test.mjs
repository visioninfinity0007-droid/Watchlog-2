// 0196 (general analytics): the closing check. Run: node --test tests/closing-check.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");

test("the closing check reads the owner function and shows each area's doors, lights and people", () => {
  const src = read("owner/closing-check.js");
  assert.match(src, /rpc\("wl_my_closing_check", \{ p_site_id: siteId, p_date: date \|\| null \}\)/);
  assert.match(src, /Closing check/);
  // 10 Nov: Home (compact) lists the areas that need a look first; other pages list every area.
  assert.match(src, /shownCameras\(data\.cameras \|\| \[\], compact && !all\)\.map/);
  assert.match(src, /status === "no_check"\) return null/);
  assert.doesNotMatch(src, /picture|image|still|snapshot|ChatGPT|review(er)? /i);
});

test("each area reads as plain doors, lights and people; the headline follows the status", async () => {
  const src = read("owner/closing-check.js");
  const body = src.slice(src.indexOf("const DOORS"), src.indexOf("export default"));
  const mod = await import("data:text/javascript," + encodeURIComponent(body.replace(/export function/g, "function")
    + "\nexport { closingLine, closingHeadline };"));
  assert.equal(mod.closingLine({ doors: "closed", lights: "off", people: 0 }), "Doors closed · Lights off · Nobody inside");
  assert.equal(mod.closingLine({ doors: "none", lights: "on", people: 2 }), "Lights on · 2 people inside");
  assert.equal(mod.closingLine({ doors: "open", lights: "not_visible", people: null }), "Door open · Lights not visible");
  assert.equal(mod.closingHeadline({ status: "all_clear" }).title, "All closed");
  assert.equal(mod.closingHeadline({ status: "attention", problems: 1 }).title, "1 area needs a look");
  assert.equal(mod.closingHeadline({ status: "attention", problems: 3 }).tone, "warn");
  assert.equal(mod.closingHeadline({ status: "unclear" }).tone, "unknown");
});

test("Home, Insights and Reports show the closing check after the hourly highlights", () => {
  const mod = read("owner/site-modules.js");
  assert.match(mod, /import ClosingCheck from "\.\/closing-check";/);
  assert.match(mod, /\(want\("timeline"\) \|\| want\("zones"\)\) && <ClosingCheck siteId=\{siteId\} date=\{date\} compact=\{compact\} \/>/);
});
