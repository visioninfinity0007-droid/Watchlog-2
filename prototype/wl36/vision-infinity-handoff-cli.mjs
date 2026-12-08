#!/usr/bin/env node
// Explicit operator commands only. No timer, browser automation or installed job.
import {resolve} from "node:path";
import {tick,createDispatchClient} from "./vision-infinity-interval-runner.mjs";
import {createPromptHandoff} from "./vision-infinity-prompt-handoff.mjs";
async function main(){
 const command=process.argv[2]||"status";
 if(!["status","tick","take"].includes(command))throw Error("Use status, tick or take");
 if(process.env.WL36_OPERATOR_HANDOFF_ENABLED!=="1"){
  console.log(JSON.stringify({status:"disabled"}));return;
 }
 if(process.env.WL36_OPERATOR_APPROVED!=="1"||process.env.WL36_COMPETING_WRITERS_PAUSED!=="1")throw Error("Pilot approval and competing-writer pause confirmation required");
 const allow=JSON.parse(process.env.WL36_OPERATOR_ALLOWLIST||"[]");
 const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
 if(!Array.isArray(allow)||allow.length!==1||!uuid(allow[0]?.siteId)||!uuid(allow[0]?.tenantId))throw Error("Exactly one approved tenant/site required");
 if(!process.env.WL36_OPERATOR_STATE_DIR)throw Error("Dedicated private state directory required");
 const stateDir=resolve(process.env.WL36_OPERATOR_STATE_DIR);
 const dispatcher=createDispatchClient({baseUrl:process.env.WL36_DISPATCH_URL,bearer:process.env.WL36_DISPATCH_TOKEN});
 const adapter=createPromptHandoff({stateDir,dispatcher});
 if(command==="tick"){const stage=process.argv[3]||"interval";console.log(JSON.stringify(await tick({stage,stateDir,allow,mode:"operator_handoff",operatorApproved:true,nativeWriterPaused:true,adapter})));return}
 if(command==="take"){const r=await adapter.take(allow);console.log(r.status==="issued"?r.prompt:JSON.stringify(r));return}
 const p=await adapter.pending();
 if(p&&!allow.some(x=>x.siteId===p.job.siteId&&x.tenantId===p.job.tenantId))throw Error("Pending scope unverified");
 console.log(JSON.stringify(p?{status:p.issued?"issued_waiting_receipt":"awaiting_operator",job:p.job}:{status:"idle"}));
}
main().catch(()=>{console.error("Handoff blocked or unavailable; reconcile the authorized receipt before retrying.");process.exitCode=1});
