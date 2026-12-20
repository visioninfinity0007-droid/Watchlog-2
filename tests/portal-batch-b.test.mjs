// Portal audit Batch B + owner feedback (6 Nov 2026). Run: node --test tests/portal-batch-b.test.mjs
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

test("report Security: saved incidents without titles are grouped in the owner's words", async () => {
  const { securityCards } = await pick("reports/customer-workspace.js", ["securityCards"], ["INCIDENT_TITLES", "SEV_RANK"]);
  const cards = securityCards([
    { type: "after_hours_presence", camera: "Reception", time: "19:07", severity: "attention" },
    { type: "after_hours_presence", camera: "Reception", time: "23:40", severity: "attention" },
    { type: "restricted_area_activity", camera: "Armory Gate", time: "00:32", severity: "critical" },
    { title: "Already titled", body: "x", severity: "info" },
  ]);
  assert.equal(cards.length, 3);
  assert.equal(cards[0].title, "Already titled");
  assert.equal(cards[1].title, "Someone in a restricted area · Armory Gate");
  assert.equal(cards[1].body, "Seen once at 00:32.");
  assert.equal(cards[2].title, "Someone on site after hours · Reception");
  assert.equal(cards[2].body, "Seen 2 times, 19:07–23:40.");
  assert.ok(cards.every((c) => c.title && c.body), "no empty rows");
});

test("incidents: customer titles, text and the review's verdict in plain words", async () => {
  const m = await pick("incidents/customer-workspace.js", ["human", "incidentTitle", "incidentText", "settledLine", "momentTitle", "momentText"], ["TITLES"]);
  assert.equal(m.incidentTitle("after_hours_presence"), "Someone on site after hours");
  assert.equal(m.incidentText({ incident_type: "restricted_area_activity", camera: "Armory Gate" }), "Seen at Armory Gate, a restricted area, after working hours.");
  assert.equal(m.settledLine({ settled: "normal", moments: [{}] }).title, "Checked: normal activity");
  assert.equal(m.settledLine({ settled: "high", moments: [{}] }).tone, "bad");
  assert.equal(m.settledLine({ moments: [] }).title, "No completed review");
  assert.equal(m.settledLine({ unavailable: true }).title, "Review unavailable");
  const {evidenceLabel}=await pick("incidents/customer-workspace.js",["evidenceLabel"]);
  assert.equal(evidenceLabel({lifecycle_state:"report_ready",summary:{footage_status:"not_requested"}}), "Activity ended");
  // A request status alone cannot establish that a retained clip can be opened.
  assert.equal(evidenceLabel({summary:{footage_status:"ready"}}), "Check saved footage");
  assert.equal(evidenceLabel({summary:{footage_status:"retrieving"}}), "Retrieving evidence");
  assert.equal(evidenceLabel({summary:{footage_status:"incomplete"}}), "Evidence incomplete");
  assert.equal(evidenceLabel({summary:{footage_status:"not_available"}}), "Video not available");
  assert.equal(m.settledLine({moments:[],footage_status:"ready"}).title,"No completed review");
  assert.equal(m.momentTitle({ verdict: "real", attention: "low" }), "Normal activity");
  assert.equal(m.momentTitle({ verdict: "real", attention: "medium", title: "Person at gate after closing" }), "Person at gate after closing");
  assert.equal(m.momentText({ verdict: "real", people: 2 }), "2 people were seen.");
  const src = read("incidents/customer-workspace.js");
  assert.match(src, /get\("incident"\)/, "opens ?incident=ID");
  assert.match(src, /get\("moment"\)/, "opens ?moment=ID");
  assert.match(src, /rpc\("wl_my_incident_review"/);
  assert.match(src, /rpc\("wl_my_moment_view"/);
  assert.doesNotMatch(src, /grouped into one incident episode/);
});

test("Insights/Home: counts are said with what they compare to, not as +1359", async () => {
  const { afterHoursSentence, wasLabel } = await pick("owner/ui.js", ["afterHoursSentence", "wasLabel"]);
  assert.equal(afterHoursSentence(1444, 1359, 7),
    "People were seen after working hours 1,444 times in the last 7 working days, compared with 85 in the 7 working days before.");
  assert.equal(wasLabel(4800, 2885), "4,800 (was 1,915)");
  assert.equal(afterHoursSentence(1444, 1359, 7, undefined, 6, 4),
    "People were seen after working hours about 241 times a day on the 6 working days observed, compared with about 21 a day on the 4 observed before.");
  for (const f of ["analytics/page.js", "home/customer-workspace.js"]) {
    assert.doesNotMatch(read(f), /"rose by "|"fell by "/, f);
  }
  for (const [f, words] of [["reports/customer-workspace.js", /"Activity detections"|people detected outside|person detected|restricted-area episode/],
                            ["analytics/page.js", /"Rule entries"|people detected outside/],
                            ["control-room/recent-people.js", /Recent people detected/]]) {
    assert.doesNotMatch(read(f), words, f);
  }
});

test("rooms table: no columns for hours that have not happened; a real table on phones", async () => {
  const { siteHourToday, occupancyColumns } = await pick("owner/room-occupancy.js", ["siteHourToday", "occupancyColumns"]);
  const now = new Date("2026-11-06T21:30:00Z"); // 02:30 on 7 Nov in Karachi
  const data = { date: "2026-11-07", timezone: "Asia/Karachi", open_hour: 8, close_hour: 19, hours_reviewed: [0, 1] };
  assert.equal(siteHourToday(data, now), 2);
  assert.deepEqual(occupancyColumns(data, now), [0, 1, 2]);
  assert.deepEqual(occupancyColumns({ ...data, date: "2026-11-05" }, now).length, 19, "past days keep the working hours");
  assert.match(read("owner/room-occupancy.js"), /ow-table ow-table-grid/);
  assert.match(read("owner/owner.css"), /\.ow-table\.ow-table-grid thead\{display:table-header-group\}/);
});

test("timeline and charts respond to hover and keyboard", () => {
  const ui = read("owner/ui.js"), css = read("owner/owner.css");
  assert.match(ui, /data-tip=\{x\.label\}/);
  assert.match(ui, /onPick/);
  assert.match(css, /\.ow-timeline-mark:hover,\.ow-timeline-mark:focus-visible\{transform:scale/);
  assert.match(css, /@keyframes ow-grow\{/);
  // 2026-11-11: Attention uses Home's 24-hour strip; a marker narrows the list to its items.
  assert.match(read("notifications/customer-workspace.js"), /<AttentionStrip [^>]*onPick=\{setPinned\}/);
});

test("Ask WatchLog cards read both answer shapes in plain words", async () => {
  const { incidentLine } = await pick("ai/customer-card.js", ["incidentLine"], ["KIND"]);
  assert.equal(incidentLine({ time: "12:11 AM", detections: 2, dwell_seconds: 293 }, { camera: "Armory Gate" }), "Armory Gate · 12:11 AM · about 5 min");
  assert.equal(incidentLine({ incident_type: "after_hours_presence", camera: "Reception" }, {}), "Someone on site after hours · Reception");
  assert.match(read("ai/customer-card.js"), /d\.offline_cameras/);
});

test("customer pages keep internal camera rows and developer notes out", async () => {
  const { isCustomerCamera, customerStudio } = await import(new URL("../portal/app/owner/customer-cameras.js", import.meta.url));
  assert.equal(isCustomerCamera({ name: "MediaProfile_Channel3_MainStream", channel: "legacy-profile-3" }), false);
  assert.equal(isCustomerCamera({ name: "Armory Room", channel: "6" }), true);
  assert.deepEqual(customerStudio({ sites: [{ cameras: [{ name: "Reception", channel: "1" }, { name: "MediaProfile_Channel1_MainStream" }] }] }).sites[0].cameras.map((c) => c.name), ["Reception"]);
  for (const f of ["control-room/legacy.js", "control-room/reports/page.js", "analytics/studio/page.js"]) assert.match(read(f), /customer-cameras/, f);
  assert.doesNotMatch(read("site-control/recorder-control.js"), /note:cap\.constraints/);
});

test("0202: incidents awaiting review are not urgent and not counted as needing review", () => {
  const src = read("incidents/customer-workspace.js");
  assert.match(src, /function isChecking\(r\)/);
  assert.match(src, /x==="candidate"\?"Awaiting review"/);
  assert.match(src, /needsReview\(selected\)&&<Status tone=\{severityTone/);
  assert.match(src, /return !isChecking\(r\)&&/);
});

test("camera evidence: people and movement by default, views load as rows come into sight", async () => {
  const { humanType, isActivityEvent } = await pick("incidents/legacy.js", ["humanType", "isActivityEvent"], ["EVENT_NAMES", "NOT_EVIDENCE"]);
  assert.equal(humanType("tamper"), "Camera view blocked");
  assert.equal(humanType("person"), "Person seen");
  assert.equal(isActivityEvent({ event_type: "tamper_end", camera: "Reception" }), false);
  assert.equal(isActivityEvent({ event_type: "recorddelete", camera: null }), false);
  assert.equal(isActivityEvent({ event_type: "person", camera: "Reception" }), true);
  const src = read("incidents/legacy.js");
  assert.match(src, /useState\("activity"\)/);
  assert.match(src, /IntersectionObserver/);
  assert.doesNotMatch(src, /slice\(0,24\)/);
});

test("the same note on several cameras is shown once, listing them", async () => {
  const { groupSame } = await pick("owner/hour-highlights.js", ["groupSame"]);
  const g = groupSame([{ area: "A", note: "Too dark.", severity: "low" }, { area: "B", note: "Too dark.", severity: "low" },
                       { area: "C", note: "Too dark.", severity: "low" }, { area: "A", note: "Door open.", severity: "medium" }]);
  assert.equal(g.length, 2);
  assert.equal(g[0].area, "3 cameras");
  assert.equal(g[0].cameras, "A, B, C");
  const { groupFaults } = await pick("site-health/health-workspace.js", ["groupFaults", "faultView"]);
  const f = groupFaults([{ camera: "A", reason: "tamper" }, { camera: "B", reason: "tamper" }]);
  assert.equal(f.length, 1);
  assert.deepEqual(f[0].cameras, ["A", "B"]);
});

test("Insights page defines every value it renders (6 Nov crash: configured is not defined)", () => {
  const src = read("analytics/page.js");
  const page = src.slice(src.indexOf("export default function"));
  assert.match(page, /const configured=\(data\?\.by_rule\|\|\[\]\)\.length>0;/);
});

test("0205 audit: closed alerts stay folded without asserting a completed review", async () => {
  const src = read("incidents/customer-workspace.js");
  assert.doesNotMatch(src, /checked and closed by WatchLog|WatchLog checked and closed|nobody there\. A light change/);
  assert.match(src, /alert\{closed\.length===1\?"":"s"\} in closed history/);
  assert.doesNotMatch(src, /incident\{rows\.length===1\?"":"s"\} in the \{periodLabel\}/);
  const { closedTitle, closedText } = await pick("incidents/customer-workspace.js", ["human", "incidentTitle", "closedTitle", "closedText"], ["TITLES"]);
  assert.equal(closedTitle({ review_status: "dismissed", incident_type: "restricted_area_activity" }), "Dismissed incident");
  assert.equal(closedText({ review_status: "resolved", camera: "Entry" }), "Marked resolved at Entry.");
  assert.match(closedText({ review_status: "dismissed", camera: "Entry" }), /Dismissed at Entry/);
  assert.doesNotMatch(read("owner/closing-check.js"), /has not been completed/);
  assert.match(read("owner/room-occupancy.js"), /allMetrics\.filter\(m => Object\.values\(m\.hours \|\| \{\}\)\.some\(v => typeof v === "number"\)\)/);
});

test("0207 audit: System Health lists camera views the review asked the owner to improve", async () => {
  const { cameraViewIssues } = await pick("site-health/health-workspace.js", ["dayName", "cameraViewIssues"], ["VIEW_WORDS"]);
  const items = [
    { id: "glare", title: "Reduce glare at Armory Gate", body: "Bright doorway glare obscured part of the view." },
    { id: "night", title: "Improve nighttime camera visibility", body: "Reception was too dark after dark." },
    { id: "staff", title: "Check after-hours office presence", body: "People appeared after closing." },
  ];
  const v = cameraViewIssues(items, "2026-11-05");
  assert.deepEqual(v.map(x => x.key), ["glare", "night"]);
  assert.equal(v[0].date, "5 Nov");
});

test("People module page: consent first, owner words, the right figures", async () => {
  const src = read("people/customer-workspace.js");
  for (const fn of ["wl_add_person", "wl_add_person_photo", "wl_remove_person", "wl_set_people_module", "wl_my_attendance",
                    "wl_my_headcount", "wl_my_people_productivity", "wl_confirm_face_sighting", "wl_my_face_sightings"]) {
    assert.ok(src.includes(`rpc("${fn}"`), fn);
  }
  assert.match(src, /p_consent:true/);
  assert.match(src, /Record the person's consent before adding them\./);
  assert.match(src, /People not recognised from the approved list remain unidentified/);
  assert.doesNotMatch(src, /detection|ChatGPT|SFace|YuNet|embedding/i);
  assert.match(read("nav-config.js"), /\["People","\/people\/","People"\]/);
  const { minutesLabel, attendanceNote, photoProblem } = await pick("people/customer-workspace.js", ["minutesLabel", "attendanceNote", "photoProblem"]);
  assert.equal(minutesLabel(80), "1 h 20 min");
  assert.equal(minutesLabel(0), "—");
  assert.equal(attendanceNote({ present: true, late: true, left_early: false }), "Recognised");
  assert.equal(attendanceNote({ present: false }), "Not seen");
  assert.equal(photoProblem({ photos_problem: 2 }), "2 photos had no clear single face — add others");
});

test("B5: the daily report carries staff and visitor counts, never names", async () => {
  const src = read("reports/customer-workspace.js");
  assert.match(src, /<StaffDay staff=\{p\.staff\} siteId=\{siteId\}\/>/);
  assert.match(src, /<StaffDay staff=\{r\.officeDay\?\.staff\} siteId=\{r\.siteId\}\/>/);
  const { staffLines } = await pick("reports/customer-workspace.js", ["staffLines"]);
  assert.deepEqual(staffLines(null), []);
  const lines = staffLines({ on_list: 5, present: 4, late: 1, left_early: null, visitors: 3, to_confirm: 0 });
  assert.deepEqual(lines.map((l) => [l.label, l.value]),
    [["Staff recognised", "4 of 5"], ["Unidentified sighting groups", "3"]]);
  assert.doesNotMatch(JSON.stringify(lines), /name/i);
  const saved=staffLines({on_list:3,present:1,stayed_late_count:0,visitors:null});
  assert.equal(saved.find(x=>x.label==="Staff flagged outside working hours").value,"0");
  assert.ok(!saved.some(x=>x.label==="Unidentified sighting groups"));
  const legacy=staffLines({on_list:3,present:1,stayed_late:[{name:"Private fixture",until:"23:00"}]});
  assert.equal(legacy.find(x=>x.label==="Staff flagged outside working hours").value,"1");
  assert.doesNotMatch(JSON.stringify(legacy),/Private fixture|23:00/);
});

test("B6: Check names shows the camera view, measures accuracy and sets strictness in owner words", async () => {
  const src = read("people/customer-workspace.js");
  for (const fn of ["wl_my_people_checks", "wl_my_people_accuracy", "wl_my_face_view", "wl_set_people_strictness", "wl_confirm_face_sighting"]) {
    assert.ok(src.includes(`rpc("${fn}"`), fn);
  }
  assert.match(src, /\["checks","Check names"\]/);
  assert.match(src, /Show camera view/);
  assert.doesNotMatch(src, /threshold|similarity|face template|picture|snapshot|\bstills?\b/i);
  const { accuracyLead, suggestionText, faceBoxStyle, nextLevel } =
    await pick("people/customer-workspace.js", ["accuracyLead", "suggestionText", "faceBoxStyle", "nextLevel"]);
  assert.equal(accuracyLead({ gate: "failed", names_checked: 40, names_wrong: 1, days: 30 }).tone, "bad");
  assert.equal(accuracyLead({ gate: "passed", names_checked: 240, names_wrong: 0, days: 30 }).body, "240 names checked in the last 30 days, none wrong.");
  assert.equal(accuracyLead({ gate: "checking", names_checked: 0, names_needed: 200 }).body,
    "After 200 checked names WatchLog can tell you how reliable recognition is here.");
  assert.equal(accuracyLead({ gate: "checking", names_checked: 50, names_needed: 150 }).body,
    "50 names checked so far. After 150 more checked names WatchLog can tell you how reliable recognition is here.");
  assert.equal(suggestionText({ suggest: "keep" }), null);
  assert.match(suggestionText({ suggest: "more_photos", staff_missed: 3, visitors_checked: 10 }), /^3 of 10 visitors you checked were your staff/);
  assert.deepEqual(faceBoxStyle([10, 20, 60, 70], [200, 100]), { left: "5.00%", top: "20.00%", width: "30.00%", height: "70.00%" });
  assert.equal(faceBoxStyle(null, [200, 100]), null);
  assert.equal(nextLevel("standard", "stricter"), "stricter");
  assert.equal(nextLevel("strictest", "stricter"), "strictest");
  assert.equal(nextLevel(undefined, "looser"), "looser");
});

test("People figures as planned: month attendance, staffed hours, time away, work area edit, sign text", async () => {
  const src = read("people/customer-workspace.js");
  assert.ok(src.includes('rpc("wl_update_person"'), "work area can be changed for a person already on the list");
  // 2026-11-11 (0221): one presence for every page; "longest away" was dropped as it was not supported by the data.
  assert.match(src, /First-to-last sighting span/);
  assert.match(src, /Span during working hours/);
  assert.match(src, /Days seen outside hours/);
  assert.match(src, /Days recognised this month/);
  assert.match(src, /Copy sign text/);
  assert.match(src, /a person seen as a visitor can also be named on Check names/);
  const { monthLine } = await pick("people/customer-workspace.js", ["monthLine"]);
  const SIGN_TEXT = src.match(/export const SIGN_TEXT="([^"]+)"/)[1];
  assert.match(src, /not continuous presence or hours worked/);
  assert.doesNotMatch(src, /Staffed during working hours|Time on site/);
  assert.equal(monthLine({ days_present_month: 12 }, { month_working_days: 15 }), "12 of 15 days");
  assert.equal(monthLine({}, { month_working_days: 15 }), "—");
  assert.match(SIGN_TEXT, /Visitors who are not enrolled with consent are not identified/);
  assert.match(SIGN_TEXT, /not to establish attendance/);
  assert.doesNotMatch(SIGN_TEXT, /AI|ChatGPT|WatchLog/);
});

test("Add a person takes face photos in the same form, with previews, and uploads them after adding", async () => {
  const src = read("people/customer-workspace.js");
  assert.match(src, /<PhotoPicker files=\{form\.photos\}/);
  assert.match(src, /Choose face photos/);
  assert.match(src, /Add at least one clear photo of /);
  assert.match(src, /Add face photos/);
  assert.match(src, /3 to 5 clear photos of their face, and their written consent/);
  const add = src.slice(src.indexOf("async function addPerson"), src.indexOf("async function addPhotos"));
  assert.ok(add.indexOf('rpc("wl_add_person"') < add.indexOf('rpc("wl_add_person_photo"'), "the person is added first, then each photo");
  assert.match(add, /p_person_id:r\.data/);
  const { photoCountLabel } = await pick("people/customer-workspace.js", ["photoCountLabel"]);
  assert.equal(photoCountLabel(0), "No photos chosen yet");
  assert.equal(photoCountLabel(1), "1 photo chosen — 3 to 5 work best");
  assert.equal(photoCountLabel(4), "4 photos chosen");
});

test("Staff join page: details, face photos and consent through the employer's link, waiting for approval", async () => {
  const src = read("join/join-form.js");
  assert.ok(src.includes('rpc("wl_people_invite_info"') && src.includes('rpc("wl_people_invite_submit"'));
  assert.doesNotMatch(src, /requireTenant|OwnerPage/, "the join page needs no account");
  assert.match(src, /I agree that \{company\} may use these photos/);
  assert.match(src, /Type your full name to sign/);
  assert.doesNotMatch(src, /ChatGPT|AI\b|embedding|template|snapshot|picture/i);
  const { joinProblem, normaliseName, closedText } =
    await pick("join/join-form.js", ["joinProblem", "normaliseName", "closedText"], ["MAX_JOIN_PHOTOS"]);
  {
    const f = { name: "Ahmed  Khan", photos: [{}], consent: true, signed: "ahmed khan" };
    assert.equal(joinProblem(f), null);
    assert.equal(joinProblem({ ...f, photos: [] }), "Add at least one photo of your face.");
    assert.equal(joinProblem({ ...f, consent: false }), "Tick the consent statement to continue.");
    assert.equal(joinProblem({ ...f, signed: "Someone" }), "Type your full name exactly as above to sign.");
    assert.equal(normaliseName("  Ahmed   Khan "), "Ahmed Khan");
    assert.match(closedText("expired"), /expired/);
  }
});

test("People page: invite links, waiting list with photos, approve or reject", async () => {
  const src = read("people/customer-workspace.js");
  for (const fn of ["wl_create_people_invite", "wl_my_people_invites", "wl_revoke_people_invite", "wl_my_person_photos", "wl_review_self_enrolment"]) {
    assert.ok(src.includes(`rpc("${fn}"`), fn);
  }
  assert.match(src, /Invite your staff to add themselves/);
  assert.match(src, /Waiting for your approval/);
  assert.match(src, /Share on WhatsApp/);
  assert.ok(src.includes('from "../../lib/face-photo"'), "one shared photo helper");
  const { joinUrl, whatsappHref, waitingLine } = await pick("people/customer-workspace.js", ["joinUrl", "whatsappHref", "waitingLine"]);
  assert.equal(joinUrl("ab12", "https://portal.example"), "https://portal.example/join/?t=ab12");
  assert.match(whatsappHref("https://p/join/?t=1", null), /^https:\/\/wa\.me\/\?text=Please%20add%20your%20details/);
  assert.equal(waitingLine({ role: "staff", employee_ref: "E-7", phone: "0300", photos: 3, photos_enrolled: 2, photos_checking: 0 }),
    "Staff · ID E-7 · 0300 · 2 of 3 photos show a clear face");
  assert.equal(waitingLine({ role: "staff", photos: 2, photos_checking: 1 }), "Staff · 2 photos, being checked");
});
