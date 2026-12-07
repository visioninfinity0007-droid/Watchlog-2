// Owner Home refresh (9 Nov 2026): urgent first, staff today, compact hourly views.
// Run: node --test tests/home-refresh.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");

// Load named top-level functions/consts from a client file without its React imports.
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
    const next = rest.slice(1).search(/\n(?:export )?(?:async )?function |\nconst [A-Z_]+=|\nexport default/);
    parts.push((next < 0 ? rest : rest.slice(0, next + 1)).replace(/^export /, ""));
  }
  const code = parts.join("\n") + `\nexport { ${names.join(", ")} };`;
  return import("data:text/javascript," + encodeURIComponent(code));
}

test("urgent items come first under the lead that counts them, newest first within each level", async () => {
  const { byUrgency } = await pick("home/customer-workspace.js", ["sev", "byUrgency"], ["SEV_ORDER"]);
  const list = [
    { id: 1, severity: "attention", created_at: "2026-11-08T09:09:00Z" },
    { id: 2, severity: "critical", created_at: "2026-11-07T06:05:00Z" },
    { id: 3, severity: "warning", created_at: "2026-11-08T10:00:00Z" },
    { id: 4, severity: "critical", created_at: "2026-11-07T08:12:00Z" },
    { id: 5, severity: "info", kind: "health", created_at: "2026-11-09T08:00:00Z" },
  ];
  assert.deepEqual(byUrgency(list).map((x) => x.id), [4, 2, 3, 1, 5]);
  assert.deepEqual(list.map((x) => x.id), [1, 2, 3, 4, 5], "does not reorder the input");
  const src = read("home/customer-workspace.js");
  assert.match(src, /const attention=byUrgency\(unread\.filter\(needsAttention\)\);/);
});

test("the latest report date reads as a day, not an ISO date", async () => {
  const { reportDayLabel } = await pick("home/customer-workspace.js", ["reportDayLabel"]);
  assert.equal(reportDayLabel("2026-11-08"), "Sun 8 Nov");
  assert.match(read("home/customer-workspace.js"), /<small>\{reportDayLabel\(latestReportDate\)\}<\/small>/);
});

test("staff today: who was seen, earliest first; nobody is called absent", async () => {
  const { staffToday, staffLead, staffNote, minutesLabel } = await pick("owner/staff-today.js",
    ["minutesLabel", "staffNote", "staffToday", "staffLead"]);
  const attendance = { open: "08:00", working_day: true, people: [
    { person_id: "a", name: "Haris", role: "staff", present: true, arrived: "15:20", left: "18:46", late: true, minutes_on_site: 206 },
    { person_id: "b", name: "Kashif", role: "staff", present: true, arrived: "08:52", left: "17:58", minutes_on_site: 546 },
    { person_id: "c", name: "Ramzan", role: "staff", present: false },
    { person_id: "d", name: "Guest", role: "regular_visitor", present: true, arrived: "11:00" },
  ] };
  const s = staffToday(attendance, { staff_on_site_now: 1, visitors_today: 2 });
  assert.equal(s.total, 3, "regular visitors are not staff");
  assert.equal(staffToday(attendance, null).onSiteNow, null, "missing recent count is unknown");
  assert.equal(staffToday(attendance, null).visitors, null, "missing unidentified-sighting count is unknown");
  assert.equal(staffToday(attendance, {staff_on_site_now:0}).onSiteNow, 0, "verified zero is preserved");
  assert.deepEqual(s.seen.map((p) => p.name), ["Kashif", "Haris"]);
  assert.deepEqual(s.unseen, ["Ramzan"]);
  assert.equal(staffLead(s), "2 of 3 staff recognised today · 1 recognised in the last hour");
  assert.equal(staffNote(s.seen[1]), "Recognised");
  assert.equal(staffNote(s.seen[0]), "Recognised");
  assert.equal(minutesLabel(206), "3h 26m");
  assert.equal(minutesLabel(60), "1h");
  assert.equal(minutesLabel(0), null);
  const src = read("owner/staff-today.js").split(/\r?\n/).filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.match(src, /Not recognised today: /);
  assert.match(src, /so someone may have been missed/);
  // 2026-11-11: face recognition is a WatchLog feature; "recognised" wording is allowed on Home.
  assert.doesNotMatch(src, /absent/i, "not recognised is never reported as absent");
});

test("Home shows staff today only for a site with the People module on", () => {
  const src = read("home/customer-workspace.js");
  assert.match(src, /sb\.rpc\("wl_my_people_settings",\{p_site_id:id\}\)/);
  assert.match(src, /ps\.data\.enabled!==true\)return;/);
  assert.match(src, /sb\.rpc\("wl_my_attendance",\{p_site_id:id,p_date:null\}\)/);
  assert.match(src, /\{staff&&<StaffToday attendance=\{staff\.attendance\}/);
});

test("compact Home: room table starts at the first counted hour; one hour of highlights", async () => {
  const { trimEmptyColumns } = await pick("owner/room-occupancy.js", ["trimEmptyColumns"]);
  const data = { rooms: [{ room: "Reception", hours: { 13: { max: 8 }, 14: { max: 3 } } },
                         { room: "Office", hours: { 15: { max: 0 } } }], metrics: [] };
  assert.deepEqual(trimEmptyColumns([0, 1, 12, 13, 14, 15, 16, 17], data), [13, 14, 15]);
  assert.deepEqual(trimEmptyColumns([0, 1], { rooms: [], metrics: [] }), [0, 1], "nothing counted: unchanged");
  const mod = read("owner/site-modules.js");
  assert.match(mod, /trim=\{compact\}/);
  assert.match(mod, /shown=\{compact \? 1 : undefined\}/);
  const home = read("home/customer-workspace.js");
  assert.match(home, /<RoomOccupancy key=\{"occupancy:"\+siteId\} siteId=\{siteId\} profile=\{profile.key\} trim first\/>/);
  assert.equal((home.match(/<RoomOccupancy\b/g)||[]).length,1,"one occupancy section");
  assert.match(read("owner/hour-highlights.js"), /const limit = shownCount \|\| SHOWN;/);
});

test("What changed: the chart and first row answer the headline's question", () => {
  const src = read("home/customer-workspace.js");
  assert.match(src, /rows=\[afterRow,activityRow\];/);
  assert.match(src, /chart_="Times seen after hours by "/);
  assert.match(src, /value:seen\?Number\(d\.after_hours_count\|\|0\):0/);
  assert.match(src, /return\{ready:true,kind:"office",chart:chart_,headline,qualifier,days:days_,rows\};/);
});

test("Home asks the owner to name cameras that still have the recorder's name", async () => {
  const { unnamedCameras } = await pick("home/customer-workspace.js", ["unnamedCameras"], ["DEFAULT_CAMERA_NAME"]);
  const cams = [{ name: "Reception Main Entrance" }, { name: "Channel6" }, { name: "CH 7" }, { name: "Camera 3" },
                { name: "" }, { name: "Armory" }, { name: "Channel Room" }];
  assert.deepEqual(unnamedCameras(cams).map((c) => c.name), ["Channel6", "CH 7", "Camera 3", ""]);
  const src = read("home/customer-workspace.js");
  assert.match(src, /title="Finish setting up"/);
  assert.match(src, /withSite\("\/analytics\/studio\/"\+\(nameless\[0\]&&nameless\[0\]\.id\?"\?camera="/);
  assert.match(read("analytics/studio/page.js"), /cams\.some\(\(x\)=>x\.id===wantCam\)\?wantCam/);
});

test("staff facts reach the rail and the shared responsive content without a redundant mobile summary", () => {
  const src = read("home/customer-workspace.js");
  assert.match(src, /staffFacts&&staffFacts.total>0&&<RailSection label="Staff today"/);
  assert.match(src, /<Stat label="Seen today" value=\{staffFacts.seen.length\+" of "\+staffFacts.total\}/);
  assert.match(src, /\{staff&&<StaffToday attendance=\{staff.attendance\} headcount=\{staff.headcount\} coverage=\{currentCoverage\} siteId=\{siteId\}\/>\}/);
  assert.equal((src.match(/<StaffToday\b/g)||[]).length,1);
  const component=read("owner/staff-today.js");
  assert.match(component, /<Section title="Staff today"/);
  assert.match(component, /note=\{staffLead\(s\)/);
});

test("customer Home places urgent work and confirmed management priorities ahead of analytics", () => {
  const src=read("home/customer-workspace.js");
  const lead=src.indexOf("<Lead tone={leadTone}");
  const attention=src.indexOf('title="Needs attention"',lead);
  const priorities=src.indexOf('title="Management priorities"',lead);
  const kpi=src.indexOf("<VisualKpis",lead);
  const occupancy=src.indexOf("<RoomOccupancy",lead);
  assert.ok(lead>=0&&lead<attention&&attention<priorities&&priorities<kpi&&kpi<occupancy);
  assert.match(src,/management\.state==="confirmed"&&<Section title="Management priorities"/);
  assert.match(src,/not measured goal results/);
  assert.match(src,/management\.state==="unconfirmed"&&<Notice/);
});
