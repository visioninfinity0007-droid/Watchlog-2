import {test} from "node:test";
import assert from "node:assert/strict";
import {sameSite,siteChoices,alertList,alertDestination,scopedRows} from "../portal/app/owner/site-response.mjs";
const origin="https://example.invalid";
const row={site_id:"a",id:"7",kind:"incident",read:false,href:"/incidents/?site=a&incident=7"};
test("one assigned location and one alert identity",()=>{
 assert.ok(siteChoices([]));
 assert.ok(!siteChoices([{id:"a"},{id:"a"}]));
 assert.ok(!sameSite({site:{id:"b"}},"a"));
 assert.ok(!scopedRows([{site_id:"a"},{site_id:"b"}],"a"));
 assert.ok(alertList([row,{...row,kind:"review"}],"a"));
 for(const rows of [[row,row],[{...row,read:null}],[{...row,site_id:"b"}],[{...row,site_id:null}]])assert.ok(!alertList(rows,"a"));
});
test("same event through Home and alerts, no unrelated actions",()=>{
 const resolve=item=>alertDestination(item,"a",origin,"security");
 assert.equal(resolve(row).searchParams.get("attention"),"security");
 for(const href of [row.href+"&site=b",row.href+"&moment=8",row.href+"&camera=x",row.href+"8","//example.invalid/other","https://elsewhere.invalid/","/incidents/?site=b&incident=7"])assert.equal(resolve({...row,href}),null);
 const cases=[["report","/reports/?view=yesterday&date=2026-02-28"],["people","/people/?tab=today&date=2026-02-28"],["answer","/ai/?conversation=abc"],["review","/incidents/?moment=7"]];
 for(const [kind,path] of cases){
  const item={...row,kind,id:kind==="people"?"a|employee|2026-02-28":"7",href:path+"&site=a"};
  assert.ok(resolve(item));assert.equal(resolve({...item,href:item.href+"&site=a"}),null);
 }
 assert.equal(resolve({...row,kind:"report",href:"/reports/?site=a&view=yesterday&date=2026-02-29"}),null);
});
