import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createPromptHandoff} from "./vision-infinity-prompt-handoff.mjs";
import {tick,jobPrompt} from "./vision-infinity-interval-runner.mjs";
const siteId="11111111-1111-4111-8111-111111111111",tenantId="22222222-2222-4222-8222-222222222222",receiptId="33333333-3333-4333-8333-333333333333",foreign="44444444-4444-4444-8444-444444444444";
const job={siteId,tenantId,stage:"interval",category:"office",configVersion:"1",startUtc:"2026-12-08T03:00:00.000Z",endUtc:"2026-12-08T03:15:00.000Z",businessDate:null};
const now="2026-12-08T03:20:01Z",version="wl36-v1-candidate";
const receipt={...job,found:true,shadow:true,promptVersion:version,status:"partial",receiptId,revision:1};
async function fixture(fn){
 const stateDir=await mkdtemp(join(tmpdir(),"wl36-handoff-"));let saved={found:false},jobs=[job],reads=0;
 const dispatcher={plan:async()=>({ok:true,shadow:true,promptVersion:version,jobs}),readSaved:async()=>{reads++;return saved}};
 const adapter=createPromptHandoff({stateDir,dispatcher}),options={now,stateDir,adapter,allow:[{siteId,tenantId}],mode:"operator_handoff",nativeWriterPaused:true,operatorApproved:true};
 try{await fn({stateDir,adapter,options,setSaved:r=>saved=r,setJobs:r=>jobs=r,reads:()=>reads})}finally{await rm(stateDir,{recursive:true,force:true})}
}
test("manual mode requires approval and competing-writer pause",()=>fixture(async f=>{
 assert.equal((await tick({...f.options,operatorApproved:false})).status,"blocked_dual_writer_or_approval");
 assert.equal((await tick({...f.options,nativeWriterPaused:false})).status,"blocked_dual_writer_or_approval");
 assert.equal(await f.adapter.pending(),null);assert.equal(f.reads(),0);
}));
test("one durable prompt, repeated ticks do not enqueue or submit again",()=>fixture(async f=>{
 assert.equal((await tick(f.options)).results[0].status,"awaiting_operator");
 const p=await f.adapter.pending();assert.equal(p.prompt,jobPrompt(job));
 assert.equal((await tick(f.options)).status,"awaiting_operator_receipt");
 assert.deepEqual(await f.adapter.pending(),p);
 f.setJobs([]);assert.equal((await tick(f.options)).status,"awaiting_operator_receipt");
}));
test("foreign and prior receipts cannot clear pending prompt; exact receipt can",()=>fixture(async f=>{
 await tick(f.options);f.setSaved({...receipt,siteId:foreign});
 assert.equal((await tick(f.options)).status,"awaiting_operator_receipt");
 f.setSaved(receipt);assert.equal((await tick(f.options)).results[0].status,"saved");
 assert.equal(await f.adapter.pending(),null);
}));
test("pending tenant cannot be changed by later allowlist",()=>fixture(async f=>{
 await tick(f.options);let reads=f.reads();
 assert.equal((await tick({...f.options,allow:[{siteId,tenantId:foreign}]})).status,"pending_scope_unverified");
 assert.equal(f.reads(),reads);assert.ok(await f.adapter.pending());
}));
test("torn or modified handoff fails closed",()=>fixture(async f=>{
 await writeFile(join(f.stateDir,"pending-regular-chat.json"),"{}");
 await assert.rejects(tick(f.options),/Invalid pending prompt/);
}));
test("only exact prompt accepted and exclusive file prevents replacement",()=>fixture(async f=>{
 await assert.rejects(f.adapter.submit({job,prompt:"changed"}),/Unexpected prompt/);
 assert.equal((await f.adapter.submit({job,prompt:jobPrompt(job)})).status,"awaiting_operator");
 const j={...job,siteId:foreign};
 assert.equal((await f.adapter.submit({job:j,prompt:jobPrompt(j)})).status,"not_sent");
 assert.equal((await f.adapter.pending()).job.siteId,siteId);
}));
test("revision fence and unavailable receipt prevent early completion",()=>fixture(async f=>{
 const j={...job,afterReceiptId:receiptId};f.setJobs([j]);f.setSaved(receipt);
 assert.equal((await tick(f.options)).results[0].status,"awaiting_operator");
 assert.equal((await tick(f.options)).status,"awaiting_operator_receipt");
 f.setSaved({...receipt,receiptId:foreign,revision:2});
 assert.equal((await tick(f.options)).results[0].status,"saved");
 assert.equal(await f.adapter.pending(),null);
}));


test("take exposes prompt exactly once and revalidates plan",()=>fixture(async f=>{
 await tick(f.options);
 f.setJobs([]);assert.equal((await f.adapter.take(f.options.allow)).status,"no_longer_approved");
 f.setJobs([job]);const issued=await f.adapter.take(f.options.allow);
 assert.equal(issued.status,"issued");assert.equal(issued.prompt,jobPrompt(job));
 assert.deepEqual(await f.adapter.take(f.options.allow),{status:"already_issued"});
 assert.equal((await tick(f.options)).status,"awaiting_operator_receipt");
}));
test("receipt survives queue removal and clears issued handoff",()=>fixture(async f=>{
 await tick(f.options);await f.adapter.take(f.options.allow);
 f.setSaved(receipt);f.setJobs([]);
 await tick(f.options);
 assert.equal(await f.adapter.pending(),null);
 const saved=JSON.parse(await readFile(join(f.stateDir,"receipt-"+receiptId+".json"),"utf8"));
 assert.equal(saved.receiptId,receiptId);assert.equal(saved.job.siteId,siteId);assert.ok(!("prompt" in saved));
}));
