import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {lastCompletedInterval,jobPrompt,tick,createDispatchClient} from "./vision-infinity-interval-runner.mjs";
const site="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222",tenant="33333333-3333-4333-8333-333333333333",receiptId="44444444-4444-4444-8444-444444444444",later="55555555-5555-4555-8555-555555555555";
const now="2026-12-08T03:20:01Z",start="2026-12-08T03:00:00.000Z",version="wl36-v1-candidate";
const job={siteId:site,tenantId:tenant,stage:"interval",category:"office",configVersion:"3",startUtc:start,endUtc:"2026-12-08T03:15:00.000Z",businessDate:null};
const receipt=(j=job,extra={})=>({...j,found:true,receiptId,revision:1,shadow:true,promptVersion:version,status:"partial",reviewStatus:"complete",...extra});
async function fixture(fn){const dir=await mkdtemp(join(tmpdir(),"wl36-runner-"));try{await fn(dir)}finally{await rm(dir,{recursive:true,force:true})}}
function fake(overrides={}){
 let saved={found:false};const calls={plan:0,read:0,idle:0,submit:0};
 const adapter={kind:"synthetic",plan:async()=>{calls.plan++;return {ok:true,shadow:true,promptVersion:version,jobs:[job]}},readSaved:async()=>{calls.read++;return saved},isIdle:async()=>{calls.idle++;return true},submit:async x=>{calls.submit++;assert.equal(x.job.siteId,site);saved=receipt(x.job);return {status:"sent"}},...overrides};
 return {adapter,calls,setSaved:r=>{saved=r}};
}
const opts=(dir,adapter,extra={})=>({now,allow:[{siteId:site,tenantId:tenant}],stateDir:dir,mode:"synthetic",adapter,...extra});
test("settled quarter uses UTC, five-minute grace and previous day",()=>{
 assert.equal(lastCompletedInterval(now),start);
 assert.equal(lastCompletedInterval("2026-12-08T03:19:59Z"),"2026-12-08T02:45:00.000Z");
 assert.equal(lastCompletedInterval("2026-12-08T00:05:00+05:00"),"2026-12-07T18:45:00.000Z");
 assert.match(jobPrompt(job),/wl36_next_images/);
 assert.match(jobPrompt({...job,stage:"hour"}),/four saved interval receipt partitions/);
 assert.match(jobPrompt({...job,stage:"day"}),/frozen hourly receipt partitions/);
 assert.doesNotMatch(jobPrompt({...job,stage:"hour"}),/wl36_next_images/);
 assert.doesNotMatch(jobPrompt({...job,stage:"day"}),/wl36_next_images/);
});
test("disabled and dual-writer guard cause no adapter calls",()=>fixture(async dir=>{
 const {adapter,calls}=fake();
 assert.equal((await tick(opts(dir,adapter,{mode:"disabled"}))).status,"disabled");
 assert.equal((await tick(opts(dir,adapter,{mode:"approved_pilot",operatorApproved:true,nativeWriterPaused:false}))).status,"blocked_dual_writer_or_approval");
 assert.equal(calls.plan,0);
}));
test("authoritative receipt is durable; repeated tick is deduplicated",()=>fixture(async dir=>{
 const {adapter,calls}=fake();
 assert.equal((await tick(opts(dir,adapter))).results[0].status,"saved");
 assert.equal((await tick(opts(dir,adapter))).results[0].receiptId,receiptId);assert.equal(calls.submit,1);
}));
test("foreign plan or busy chat does not submit",()=>fixture(async dir=>{
 const {adapter,calls}=fake();
 assert.equal((await tick(opts(dir,adapter,{allow:[{siteId:other,tenantId:tenant}]}))).status,"invalid_or_out_of_scope_plan");
 adapter.isIdle=async()=>false;
 assert.equal((await tick(opts(dir,adapter))).results[0].status,"chat_busy");assert.equal(calls.submit,0);
 adapter.isIdle=async()=>true;assert.equal((await tick(opts(dir,adapter))).results[0].status,"saved");
}));
test("not-sent retries bounded to two",()=>fixture(async dir=>{
 let n=0;const f=fake({submit:async()=>{n++;return {status:"not_sent"}}});
 assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"not_sent");
 assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"not_sent");
 assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"retry_exhausted");assert.equal(n,2);
}));
test("ambiguous send cannot repeat; foreign receipt rejected; exact receipt accepted",()=>fixture(async dir=>{
 let n=0;const f=fake({submit:async()=>{n++;throw Error("lost after send")}});
 assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"awaiting_authoritative_receipt");
 f.setSaved(receipt(job,{tenantId:other}));assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"receipt_scope_or_fence_unverified");
 f.setSaved(receipt());assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"saved");assert.equal(n,1);
}));
test("prior revision fence does not falsely acknowledge an old receipt",()=>fixture(async dir=>{
 const j={...job,afterReceiptId:receiptId};const f=fake({plan:async()=>({ok:true,shadow:true,promptVersion:version,jobs:[j]}),submit:async()=>({status:"sent"})});
 f.setSaved(receipt());assert.equal((await tick(opts(dir,f.adapter))).results[0].status,"awaiting_authoritative_receipt");
 f.setSaved(receipt(j,{receiptId:later,revision:2}));assert.equal((await tick(opts(dir,f.adapter))).results[0].receiptId,later);
}));
test("crash lock excludes concurrent writers",()=>fixture(async dir=>{
 const {adapter,calls}=fake();await writeFile(join(dir,"runner.lock"),"locked");
 assert.equal((await tick(opts(dir,adapter))).status,"busy");assert.equal(calls.plan,0);
}));
test("documented HTTPS plan/receipt endpoints and no redirects",async()=>{
 const calls=[];const client=createDispatchClient({baseUrl:"https://fixture.invalid",bearer:"x".repeat(32),fetchImpl:async(url,options)=>{calls.push({url:String(url),options});return new Response(JSON.stringify({ok:true,receipt:receipt(),jobs:[job]}))}});
 await client.plan("interval");assert.equal((await client.readSaved(job)).receiptId,receiptId);
 assert.equal(calls[0].url,"https://fixture.invalid/wl36/dispatch/plan?stage=interval");
 assert.match(calls[1].url,/\/wl36\/dispatch\/receipt\?stage=interval&site_id=/);
 assert.equal(calls[0].options.redirect,"error");
 assert.throws(()=>createDispatchClient({baseUrl:"http://fixture.invalid",bearer:"x".repeat(32)}));
});
test("hour and day use their own authoritative receipt and never request image tools",()=>fixture(async dir=>{
 for(const j of [{...job,stage:"hour",startUtc:"2026-12-08T02:00:00.000Z",endUtc:"2026-12-08T03:00:00.000Z"},{...job,stage:"day",startUtc:"2026-12-07T03:00:00.000Z",endUtc:"2026-12-07T14:00:00.000Z",businessDate:"2026-12-07"}]){
  let saved={found:false};
  const f=fake({plan:async()=>({ok:true,shadow:true,promptVersion:version,jobs:[j]}),readSaved:async()=>saved,submit:async x=>{assert.equal(x.job.stage,j.stage);assert.doesNotMatch(x.prompt,/wl36_next_images|wl36_save_image_observations/);saved=receipt(j,{reviewStatus:"provisional"});return {status:"sent"}}});
  assert.equal((await tick(opts(dir,f.adapter,{stage:j.stage}))).results[0].status,"saved");
 }
}));
test("unsettled, duplicated, malformed and oversized plans fail closed",()=>fixture(async dir=>{
 for(const jobs of [[{...job,startUtc:"2026-12-08T03:15:00.000Z",endUtc:"2026-12-08T03:30:00.000Z"}],[job,job],[{...job,configVersion:"3.0\nuntrusted"}],[job,job,job,job]]){
  const f=fake({plan:async()=>({ok:true,shadow:true,promptVersion:version,jobs})});
  assert.equal((await tick(opts(dir,f.adapter))).status,"invalid_or_out_of_scope_plan");assert.equal(f.calls.submit,0);
 }
}));

test("dispatcher aliases and conflicting revisions cannot submit a period twice",()=>fixture(async dir=>{
 for(const duplicate of [
  {...job,startUtc:start.replace(".000Z","Z")},
  {...job,afterReceiptId:receiptId},
  {...job,configVersion:"4"}
 ]){
  const f=fake({plan:async()=>({ok:true,shadow:true,promptVersion:version,jobs:[job,duplicate]})});
  assert.equal((await tick(opts(dir,f.adapter))).status,"invalid_or_out_of_scope_plan");
  assert.equal(f.calls.read,0);
  assert.equal(f.calls.submit,0);
 }
}));
test("a timestamp alias cannot bypass an unresolved submission on a later tick",()=>fixture(async dir=>{
 const f=fake({readSaved:async()=>({found:false})});
 await tick(opts(dir,f.adapter));
 assert.equal(f.calls.submit,1);
 f.adapter.plan=async()=>({ok:true,shadow:true,promptVersion:version,jobs:[{...job,endUtc:job.endUtc.replace(".000Z","Z")}]});
 assert.equal((await tick(opts(dir,f.adapter))).status,"invalid_or_out_of_scope_plan");
 assert.equal(f.calls.submit,1);
}));
