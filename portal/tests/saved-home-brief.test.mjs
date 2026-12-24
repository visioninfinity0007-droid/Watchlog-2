import test from "node:test";
import assert from "node:assert/strict";
import {savedHomeBrief} from "../app/home/saved-home-brief.mjs";
const site="site",date="2026-12-07",m={key:"entries",label:"Entry movements",value:0,unit:"movements",denominator:11,denominator_unit:"qualified hours"};
const snap={site_id:site,report_date:date,report_id:"r",revision:2,payload:{meta:{date,site_id:site},business_measurements:{schema:"business-measurements-v1",site_id:site,date,measurements:[m]}}};
const period={schema:"saved-report-period-v1",site_id:site,days_requested:7,end_date:date,saved_days:2,qualified_days:2,completed_scheduled_days:7,days:Array.from({length:7},(_,i)=>({date:new Date(Date.parse(date)-i*86400000).toISOString().slice(0,10),calendar_state:"scheduled",status:i<2?"reviewed":"missing",report_id:i===0?"r":i===1?"p":null,revision:i===0?2:i===1?1:null,measurements:i<2?[{...m,value:i?5:0}]:[]}))};
test("saved zero and equal-denominator previous observation remain distinct",()=>{
 const b=savedHomeBrief(snap,site,date,period);assert.equal(b.rows[0].value,0);assert.equal(b.pairs[0].previous,5);assert.equal(b.previousDate,"2026-12-06");
});
test("provisional, missing, different denominator, foreign scope and stale revision never become a comparison",()=>{
 for(const change of [p=>p.days[0].status="provisional",p=>p.days[1].calendar_state="unknown",p=>p.days[1].measurements[0].denominator=2,p=>p.site_id="foreign",p=>p.days[0].revision=1]){
  const p=structuredClone(period);change(p);assert.equal(savedHomeBrief(snap,site,date,p).pairs.length,0);
 }
 assert.equal(savedHomeBrief(snap,"foreign",date,period).rows.length,0);
});

test("provisional day overrides a stale comparison and preserves a measured zero",()=>{
 const s=structuredClone(snap);
 s.payload.review_completeness={schema:"review-completeness-v1",status:"provisional"};
 const result=savedHomeBrief(s,site,date,period);
 assert.equal(result.limited,true);
 assert.equal(result.rows[0].value,0);
 assert.deepEqual(result.pairs,[]);
 s.payload.review_completeness.status="reviewed";
 assert.equal(savedHomeBrief(s,site,date,period).limited,false);
});
