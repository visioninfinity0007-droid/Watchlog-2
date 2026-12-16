// Home "What changed" with real people figures (0219) + compact closing check + camera names (10 Nov 2026).
// Run: node --test tests/people-change.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");

async function pick(file, names, consts = []) {
  const src = read(file);
  const parts = [];
  for (const c of consts) {
    const m = src.match(new RegExp(`(?:export )?const ${c}=[^;]*;`));
    assert.ok(m, `${c} in ${file}`);
    parts.push(m[0].replace(/^export /, ""));
  }
  for (const n of names) {
    const start = src.search(new RegExp(`(?:export )?function ${n}\\(`));
    assert.ok(start >= 0, `${n} in ${file}`);
    const rest = src.slice(start);
    const next = rest.slice(1).search(/\n(?:export )?(?:async )?function |\nconst [A-Z_]+=|\nexport default|\n\/\*\*|\n\/\/ /);
    parts.push((next < 0 ? rest : rest.slice(0, next + 1)).replace(/^export /, ""));
  }
  const code = parts.join("\n") + `\nexport { ${names.join(", ")} };`;
  return import("data:text/javascript," + encodeURIComponent(code));
}

const PC = "owner/people-change.js";
const fns = ["dayShort", "dayLong", "hour12", "time12", "lateLabel", "mins", "peopleChange", "headline"];
const consts = ["DAY", "DATE"];

const day = (date, o = {}) => ({ date, reviewed_hours: 12, staff_present: null, peak: null, gender: null, after_hours: null, ...o });

test("real people figures: busiest moment, staff from the first tracked day, days with people while closed", async () => {
  const { peopleChange } = await pick(PC, fns, consts);
  const prev = Array.from({ length: 7 }, (_, i) => day(`2026-10-${27 + i}`.replace("-10-32", "-11-01").replace("-10-33", "-11-02"),
    { reviewed_hours: i < 4 ? 10 : 0, peak: i < 4 ? { people: 3, room: "Office", hour: 11 } : null,
      after_hours: i < 4 ? { seen: i < 3, latest: "21:10", from_hour_review: false } : null }));
  const cur = [
    day("2026-11-03", { staff_present: 0, peak: { people: 5, room: "Reception", hour: 10 }, after_hours: { seen: true, latest: "23:58", from_hour_review: false } }),
    day("2026-11-04", { staff_present: 0, reviewed_hours: 0, after_hours: null }),
    day("2026-11-05", { staff_present: 0, peak: { people: 4, room: "Office", hour: 12 }, after_hours: { seen: false, latest: null } }),
    day("2026-11-06", { staff_present: 2, peak: { people: 8, room: "Reception", hour: 13, men: 6, women: 2 },
      gender: { men: 9, women: 3, people: 14 }, after_hours: { seen: true, latest: "23:40", from_hour_review: false } }),
    day("2026-11-07", { staff_present: 3, peak: { people: 6, room: "Office", hour: 11 }, after_hours: { seen: true, latest: "22:00", from_hour_review: true } }),
    day("2026-11-08", { staff_present: 1, reviewed_hours: 0 }),
    day("2026-11-09", { staff_present: 2, peak: { people: 7, room: "Reception", hour: 9 }, gender: { men: 3, women: 1, people: 4 },
      after_hours: { seen: true, latest: "23:59", from_hour_review: false } }),
  ];
  const c = peopleChange({ days: 7, staff_enrolled: 4, close_time: "19:00:00", daily: [...prev, ...cur] });
  assert.equal(c.observed, 5);
  assert.equal(c.peak.date, "2026-11-06");
  assert.equal(c.peak.peak.people, 8);
  assert.equal(c.prevPeak.peak.people, 3);
  assert.equal(c.staffDays, 4, "tracking starts on 6 Nov, the first day a staff member was named");
  assert.equal(c.staffAvg, 2, "(2+3+1+2)/4 — earlier zeros are not averaged in");
  assert.equal(c.prevStaffAvg, null);
  assert.equal(c.evenings.days, 5);
  assert.equal(c.evenings.seen, 4);
  assert.deepEqual(c.gender, { men: 12, women: 4, people: 18 });
  assert.match(c.headline, /^Busiest moment: up to 8 people at Reception, Fri 6 Nov around 1 pm\./);
  assert.match(c.headline, /People were on site while closed on 4 of 5 days, usually until past 11:30 pm\./);
});

test("late times read honestly", async () => {
  const { lateLabel, time12, hour12 } = await pick(PC, fns, consts);
  assert.equal(lateLabel("23:59"), "past 11:30 pm", "the day ends at midnight");
  assert.equal(lateLabel("22:00", true), "around 10 pm", "only the hour is known from the hourly check");
  assert.equal(lateLabel("21:15"), "9:15 pm");
  assert.equal(time12("08:05"), "8:05 am");
  assert.equal(hour12(0), "12 am");
});

test("nobody seen while closed is stated only for days that were checked", async () => {
  const { peopleChange } = await pick(PC, fns, consts);
  const daily = Array.from({ length: 14 }, (_, i) => day(`2026-11-${String(i + 1).padStart(2, "0")}`,
    { after_hours: i >= 12 ? { seen: false, latest: null } : null }));
  const c = peopleChange({ days: 7, close_time: "19:00", daily });
  assert.match(c.headline, /Nobody was seen while closed on the 2 days that were checked\./);
});

test("legacy estimates are not requested or rendered by the customer Home", () => {
  const src = read(PC);
  assert.match(src, /Men and women seen/);
  assert.match(src, /at busy moments · estimate/);
  assert.match(src, /never recorded for any one person/);
  assert.match(src, /estimates start with the next hourly checks/);
  const home = read("home/customer-workspace.js");
  assert.doesNotMatch(home, /sb\.rpc\("wl_my_people_period"/);
  assert.doesNotMatch(home, /<PeopleChange|import PeopleChange|men and women seen/i);
});

test("compact closing check: areas needing a look first, at most three", async () => {
  const { shownCameras } = await pick("owner/closing-check.js", ["shownCameras"]);
  const cams = [{ area: "A", problem: true, lights: "on" }, { area: "B", doors: "open", problem: true },
    { area: "C", people: 1, problem: true }, { area: "D" }, { area: "E", doors: "open" }];
  assert.deepEqual(shownCameras(cams, true).map((c) => c.area), ["C", "B", "E"]);
  assert.equal(shownCameras(cams, false).length, 5);
});

test("unnamed cameras are listed by channel when names repeat", async () => {
  const { cameraList } = await pick("home/customer-workspace.js", ["cameraList"]);
  assert.equal(cameraList([{ name: "Camera 01", channel: "1" }, { name: "Camera 01", channel: "2" }, { name: "Channel6", channel: "6" }]),
    "Channel 1, Channel 2, Channel6");
});

test("restaurant Home is selected by governed site profile, not pilot name or query flag", () => {
  const home=read("home/customer-workspace.js");
  assert.match(home,/const restaurantComposer=profile.composer==="restaurant"/);
  assert.match(home,/\{restaurantComposer&&siteId&&<RestaurantSessions siteId=\{siteId\}\/>\}/);
  assert.match(home,/<RoomOccupancy key=\{"occupancy:"\+siteId\} siteId=\{siteId\} profile=\{profile.key\} trim first\/>/);
  assert.equal((home.match(/<RoomOccupancy\b/g)||[]).length,1,"one occupancy section");
  assert.doesNotMatch(home,/Chai Wala|[?&]view=restaurant|\.get\("view"\)==="restaurant"/i);
});
