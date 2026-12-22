import {test} from "node:test";
import assert from "node:assert/strict";
import {factorySite,factoryLink} from "../app/factory-route.mjs";
const link=(url,src)=>new URL(factoryLink(url,"one","/reports/",src),"https://example.org");
test("Only an unambiguous factory site selects factory journeys",()=>{
 const row={id:"one",site_type:"manufacturing"};
 assert.equal(factorySite({sites:[row]},"one"),row);
 for(const sites of [[row,row],[{...row,site_type:"office_commercial"}],[],null])
  assert.equal(factorySite({sites},"one"),null);
 assert.equal(factorySite({sites:[row]},"another"),null);
});
test("Weekly report and monthly report keep the return date separate from the report filter",()=>{
 for(const view of ["week","monthly"]){
 const a=link("/reports/?view="+view,"site=one&date=2026-10-12&shift=Morning");
 assert.equal(a.searchParams.has("date"),false);
 const b=link("/people/#staff-source",a.search);
 assert.equal(b.searchParams.get("date"),"2026-10-12");
 assert.equal(b.searchParams.get("shift"),"Morning");
 assert.equal(b.hash,"#staff-source");
 }
});
test("No invalid period, cross-site carry or external link rewrite",()=>{
 for(const s of ["date=2026-02-29","date=2026-03-01&date=2026-03-01","site=other&date=2026-03-01"])
 assert.equal(link("/home/",s).searchParams.has("date"),false);
 assert.equal(link("/home/?site=other","site=one&shift=Night").searchParams.has("shift"),false);
 assert.equal(link("https://example.net/","date=2026-03-01").search,"");
});
