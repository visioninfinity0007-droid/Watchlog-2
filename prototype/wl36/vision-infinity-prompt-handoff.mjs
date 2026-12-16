// Local, operator-controlled handoff. Never submits a chat message or opens a browser.
import {mkdir,open,readFile,rename,unlink} from "node:fs/promises";
import {join} from "node:path";
import {jobPrompt} from "./vision-infinity-interval-runner.mjs";
const fields=["siteId","tenantId","stage","category","configVersion","startUtc","endUtc","businessDate"];
const same=(a,b)=>fields.every(k=>a?.[k]===b?.[k])&&(a?.afterReceiptId??null)===(b?.afterReceiptId??null);
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function confirms(r,j,prior=false){
 return r?.found===true&&r.shadow===true&&r.promptVersion==="wl36-v1-candidate"&&r.status==="partial"&&uuid(r.receiptId)&&(prior?r.receiptId===j.afterReceiptId:r.receiptId!==j.afterReceiptId)&&Number.isSafeInteger(r.revision)&&r.revision>=1&&fields.every(k=>r[k]===j[k]);
}
export function createPromptHandoff({stateDir,dispatcher,synthetic=false}){
 if(!stateDir||typeof dispatcher?.plan!=="function"||typeof dispatcher?.readSaved!=="function")throw Error("Local directory and approved dispatcher required");
 const file=join(stateDir,"pending-regular-chat.json");
 async function pending(){
  try{
   const p=JSON.parse(await readFile(file,"utf8"));
   if(p?.schema!=="wl36-prompt-handoff-v1"||!uuid(p.job?.siteId)||!uuid(p.job?.tenantId)||!["interval","hour","day"].includes(p.job?.stage)||typeof p.issued!=="boolean"||p.prompt!==jobPrompt(p.job))throw Error("Invalid pending prompt; reconcile manually");
   return p;
  }catch(e){if(e.code==="ENOENT")return null;throw e}
 }
 async function reconcile(){
  const p=await pending();if(!p)return {status:"idle"};
  const r=await dispatcher.readSaved(p.job);
  if(!confirms(r,p.job))return {status:"awaiting_receipt"};
  // Persist authoritative receipt metadata before clearing the handoff.
  const archived=join(stateDir,"receipt-"+r.receiptId+".json");
  const record=JSON.stringify({schema:"wl36-handoff-receipt-v1",job:p.job,receiptId:r.receiptId,revision:r.revision},null,2);
  try{const h=await open(archived,"wx");try{await h.writeFile(record,"utf8");await h.sync()}finally{await h.close()}}
  catch(e){if(e.code!=="EEXIST"||await readFile(archived,"utf8")!==record)throw e}
  // Caller holds the runner's directory lock.
  await unlink(file);
  return {status:"saved",receiptId:r.receiptId};
 }
 return {
  // Manual handoff is deliberately not an automatic regular-chat adapter.
  kind:synthetic?"synthetic":"operator_prompt_handoff",
  plan:stage=>dispatcher.plan(stage),readSaved:j=>dispatcher.readSaved(j),
  pending,reconcile,
  take:async allow=>{
   await mkdir(stateDir,{recursive:true});
   const lockPath=join(stateDir,"runner.lock");let lock;
   try{lock=await open(lockPath,"wx")}catch(e){if(e.code==="EEXIST")return {status:"busy"};throw e}
   try{
    const p=await pending();
    if(!p)return {status:"idle"};
    if(!allow.some(a=>a.siteId===p.job.siteId&&a.tenantId===p.job.tenantId))return {status:"pending_scope_unverified"};
    if(p.issued)return {status:"already_issued"};
    const receipt=await dispatcher.readSaved(p.job);
    if(confirms(receipt,p.job)){await reconcile();return {status:"already_saved"};}
    if(!(receipt?.found===false&&!receipt.reason&&!p.job.afterReceiptId)&&!(p.job.afterReceiptId&&confirms(receipt,p.job,true)))return {status:"receipt_scope_or_fence_unverified"};
    const plan=await dispatcher.plan(p.job.stage);
    if(plan?.ok!==true||plan.shadow!==true||plan.promptVersion!=="wl36-v1-candidate"||!Array.isArray(plan.jobs)||!plan.jobs.some(j=>same(j,p.job)))return {status:"no_longer_approved"};
    // Mark issued before revealing text. No automatic reissue after ambiguous output.
    const temp=file+".issued.tmp",h=await open(temp,"wx");
    try{await h.writeFile(JSON.stringify({...p,issued:true},null,2),"utf8");await h.sync()}finally{await h.close()}
    await rename(temp,file);
    return {status:"issued",prompt:p.prompt};
   }finally{await lock.close();await unlink(lockPath)}
  },
  isIdle:async()=>["idle","saved"].includes((await reconcile()).status),
  submit:async({job,prompt})=>{
   if(prompt!==jobPrompt(job))throw Error("Unexpected prompt scope");
   await mkdir(stateDir,{recursive:true});
   const existing=await pending();
   if(existing){
    if(same(existing.job,job))return {status:"awaiting_operator"};
    return {status:"not_sent"};
   }
   // Exclusive create. A torn file blocks further submissions until manually reconciled.
   let handle;
   try{handle=await open(file,"wx")}catch(e){if(e.code==="EEXIST")return {status:"not_sent"};throw e}
   try{await handle.writeFile(JSON.stringify({schema:"wl36-prompt-handoff-v1",job,prompt,issued:false},null,2),"utf8");await handle.sync()}finally{await handle.close()}
   return {status:"awaiting_operator"};
  }
 };
}
