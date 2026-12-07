import test from "node:test";
import assert from "node:assert/strict";
import {savedPeriodPrint} from "../app/reports/saved-period-print.mjs";
import {validSavedPeriod} from "../app/reports/saved-period-model.mjs";
const fixture=()=>({schema:"saved-report-period-v1",site_id:"a",end_date:"2026-12-07",days_requested:7,saved_days:1,qualified_days:1,completed_scheduled_days:6,days:Array.from({length:7},(_,i)=>({date:"2026-12-0"+(7-i),status:i?"missing":"provisional",report_id:i?null:"report-1",revision:i?null:1,measurements:i?[]:[{key:"peak",label:"Peak",unit:"people in one view",value:0,denominator:2,denominator_unit:"observations"}]}))});
test("confirmed zero and missing days remain distinct",()=>assert.equal(validSavedPeriod(fixture(),"a",7),true));
test("reject mismatched scope, invalid dates, duplicate dates and inconsistent counts",()=>{
 for(const change of [p=>p.site_id="b",p=>p.days[1].date=p.days[0].date,p=>p.saved_days=2,p=>p.qualified_days=0,p=>p.days[1].measurements=p.days[0].measurements,p=>p.days[0].measurements[0].denominator=0,p=>p.days[0].measurements[0].value=null]){
 const p=fixture();change(p);assert.equal(validSavedPeriod(p,"a",7),false);
 }
});

test("print export preserves per-date source, denominator, missing days, scope and escapes content",()=>{
 const p=fixture();p.days[0].measurements[0].label="<script>bad()</script>";
 const html=savedPeriodPrint(p,"a",7,"QA & <Office>");
 assert.ok(html.includes("QA &amp; &lt;Office&gt;"));
 assert.ok(html.includes("&lt;script&gt;bad()&lt;/script&gt;"));
 assert.ok(!html.includes("<script>"));
 assert.ok(html.includes("0 people in one view"));
 assert.ok(html.includes("2 observations"));
 assert.equal(html.split("No qualified measurements for this date.").length-1,6);
 assert.ok(html.includes("Saved revision 1"));
 assert.ok(html.includes("not monitoring coverage"));
 assert.equal(savedPeriodPrint(p,"foreign",7,"QA"),null);
});
