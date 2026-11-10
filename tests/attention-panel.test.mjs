// Home "Needs attention" 24-hour strip + list (10 Nov 2026). Run: node --test tests/attention-panel.test.mjs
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
    const next = rest.slice(1).search(/\n(?:export )?(?:async )?function |\nconst [A-Z_]+=|\nexport default|\n\/\*\*/);
    parts.push((next < 0 ? rest : rest.slice(0, next + 1)).replace(/^export /, ""));
  }
  const code = parts.join("\n") + `\nexport { ${names.join(", ")} };`;
  return import("data:text/javascript," + encodeURIComponent(code));
}

const F = "owner/attention-panel.js";
const fns = ["levelOf", "itemKey", "parts", "clockLabel", "whenLabel", "itemWhen", "clusterMarks", "hourTicks", "workingBands"];
const consts = ["LEVEL", "LEVEL_WORD", "RANK"];

test("severity maps to a level and a word, never colour alone", async () => {
  const { levelOf } = await pick(F, fns, consts);
  assert.equal(levelOf({ severity: "critical" }), "bad");
  assert.equal(levelOf({ severity: "warning" }), "warn");
  assert.equal(levelOf({ severity: "attention" }), "warn");
  assert.equal(levelOf({ severity: "info" }), "info");
  assert.equal(levelOf({}), "info");
  assert.match(read(F), /LEVEL_WORD=\{bad:"Urgent",warn:"Attention",info:"Your answer needed"\}/);
});

test("items close in time merge into one marker coloured by the most serious item", async () => {
  const { clusterMarks } = await pick(F, fns, consts);
  const from = "2026-11-09T06:00:00Z", to = "2026-11-10T06:00:00Z";
  const items = [
    { id: 1, kind: "incident", severity: "attention", created_at: "2026-11-09T14:01:00Z" },
    { id: 2, kind: "review", severity: "critical", created_at: "2026-11-09T15:16:00Z" },
    { id: 3, kind: "review", severity: "critical", created_at: "2026-11-09T14:57:00Z" },
    { id: 4, kind: "incident", severity: "attention", created_at: "2026-11-08T10:00:00Z" },
  ];
  const marks = clusterMarks(items, from, to);
  assert.equal(marks.length, 2, "item 4 is older than 24 hours; items 2 and 3 are 19 minutes apart");
  assert.equal(marks[0].level, "warn");
  assert.equal(marks[1].level, "bad");
  assert.deepEqual(marks[1].items.map((x) => x.id), [2, 3], "newest first inside a marker");
  assert.ok(marks[1].pos > marks[0].pos && marks[1].pos < 100);
});

test("times read in site time, and a title that has its own time gets only the day", async () => {
  const { whenLabel, itemWhen } = await pick(F, fns, consts);
  const now = new Date("2026-11-10T06:00:00Z");
  assert.equal(whenLabel("2026-11-09T15:16:00Z", "Asia/Karachi", now), "Yesterday, 8:16 pm");
  assert.equal(whenLabel("2026-11-10T04:30:00Z", "Asia/Karachi", now), "Today, 9:30 am");
  assert.equal(whenLabel("2026-11-07T08:12:00Z", "Asia/Karachi", now), "7 Nov, 1:12 pm");
  assert.equal(itemWhen({ title: "Person at the armory doorway - Armory Gate, 19:29", created_at: "2026-11-09T15:16:00Z" }, "Asia/Karachi", now), "Yesterday");
  assert.equal(itemWhen({ title: "Someone in a restricted area", created_at: "2026-11-09T14:57:00Z" }, "Asia/Karachi", now), "Yesterday, 7:57 pm");
});

test("working hours become shaded bands; hour marks fall on site-time hours", async () => {
  const { workingBands, hourTicks } = await pick(F, fns, consts);
  const from = "2026-11-09T06:00:00Z", to = "2026-11-10T06:00:00Z"; // 11 am → 11 am PKT
  const bands = workingBands(from, to, "Asia/Karachi", "08:00:00", "19:00:00", [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(bands.length, 2);
  assert.ok(Math.abs(bands[0].left) < 0.01 && Math.abs(bands[0].width - (8 / 24) * 100) < 1.1, "11 am–7 pm");
  assert.ok(Math.abs(bands[1].left - (21 / 24) * 100) < 1.1, "8 am next day");
  assert.deepEqual(workingBands(from, to, "Asia/Karachi", null, null), []);
  const ticks = hourTicks(from, to, "Asia/Karachi");
  assert.ok(ticks.length >= 6 && ticks.every((k) => /^(12|3|6|9) (am|pm)$/.test(k.label)), ticks.map((k) => k.label).join(","));
});

test("the strip is interactive and accessible; Home uses it for the attention list", () => {
  const src = read(F);
  assert.match(src, /className=\{"ow-att-mark "/);
  assert.match(src, /aria-pressed=\{pinned===m\.key\}/);
  assert.match(src, /e\.key==="ArrowRight"\|\|e\.key==="ArrowLeft"/);
  assert.match(src, /e\.key==="Escape"/);
  assert.match(src, /onMouseEnter=\{\(\)=>setLitRow\(k\)\}/);
  const code = src.split(/\r?\n/).filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /pulse|blink/i);
  const home = read("home/customer-workspace.js");
  assert.match(home, /<AttentionPanel items=\{attention\}/);
  assert.match(home, /title="Needs attention"/);
  assert.match(home, /meta=\{coverageStatus\}/);
  const css = read("owner/owner.css");
  assert.match(css, /\.ow \.ow-att-mark\{/, "scoped above the generic .ow button reset");
});
