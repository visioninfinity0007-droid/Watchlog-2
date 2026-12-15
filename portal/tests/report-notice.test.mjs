import test from "node:test";
import assert from "node:assert/strict";
import {reportNotice, reportGroupKey} from "../app/owner/report-notice.mjs";

const item = {kind:"report", title:"Daily report ready", body:"It is ready.", id:"r1",
  site_id:"s", href:"/reports/?view=yesterday&date=2026-12-15&site=s", read:false};
test("snapshot alone does not establish completeness", () => {
  const notice = reportNotice(item);
  assert.equal(notice.title, "Daily report · 15 Dec 2026");
  assert.doesNotMatch(notice.body, /ready|complete/i);
  assert.deepEqual({...notice, title:item.title, body:item.body}, item);
  assert.equal(item.title, "Daily report ready");
});
test("invalid, missing or ambiguous dates stay undated", () => {
  for (const href of [null, "/reports/?date=2026-02-30", "/reports/?date=2026-12-15&date=2026-12-16"]) {
    assert.equal(reportNotice({...item,href}).title, "Daily report saved");
  }
});
test("reports from different sites, days or revisions remain separate", () => {
  for (const patch of [{site_id:"other"}, {id:"r2"}, {href:item.href.replace("15","16")}]) {
    assert.notEqual(reportGroupKey(item), reportGroupKey({...item,...patch}));
  }
});
test("specific statuses and other alerts survive unchanged", () => {
  for (const patch of [{title:"Partial report"}, {kind:"incident"}]) {
    const other = {...item,...patch};
    assert.equal(reportNotice(other),other);
  }
  assert.equal(reportGroupKey({kind:"incident"}),"");
});
