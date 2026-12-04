// Synthetic ticket workflow: intercept every API call and never contact production.
import {createServer} from "node:http";
import {readFile,stat,mkdtemp,rm,writeFile,mkdir} from "node:fs/promises";
import {resolve,join,extname,sep} from "node:path";
import {tmpdir} from "node:os";
import {spawn} from "node:child_process";
const root=resolve("portal/out"),base="http://127.0.0.1:4197",debug=9267;
const mime={".js":"application/javascript",".css":"text/css",".html":"text/html",".json":"application/json",".svg":"image/svg+xml",".woff2":"font/woff2"};
const server=createServer(async(req,res)=>{try{let p=resolve(root,"."+decodeURIComponent(new URL(req.url,base).pathname));if(p!==root&&!p.startsWith(root+sep))throw Error();if((await stat(p)).isDirectory())p=join(p,"index.html");res.setHeader("Content-Type",mime[extname(p)]||"application/octet-stream");res.end(await readFile(p));}catch{res.statusCode=404;res.end("Not found");}});
await new Promise(ok=>server.listen(4197,"127.0.0.1",ok));
const profile=await mkdtemp(join(tmpdir(),"wl-tickets-fixture-"));
const chrome=spawn("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",["--headless=new","--disable-gpu","--no-first-run","--no-default-browser-check","--remote-debugging-port="+debug,"--user-data-dir="+profile,"--window-size=1440,1000","about:blank"],{stdio:"ignore"});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const check=(condition,label)=>{if(!condition)throw Error("FAIL "+label);console.log("PASS "+label);};
let ws;
try{
 let tab;for(let i=0;i<60&&!tab;i++){try{tab=(await(await fetch("http://127.0.0.1:"+debug+"/json/list")).json()).find(x=>x.type==="page");}catch{}if(!tab)await wait(250);}
 if(!tab)throw Error("Browser did not start");
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,fail)=>{ws.addEventListener("open",ok,{once:true});ws.addEventListener("error",fail,{once:true});});
 let id=0;const pending=new Map();
 const send=(method,params={})=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});ws.send(JSON.stringify({id:n,method,params}));setTimeout(()=>{if(pending.delete(n))fail(Error("Timeout "+method));},12000).unref();});
 const actor="44444444-4444-4444-8444-444444444444",site="22222222-2222-4222-8222-222222222222",other="33333333-3333-4333-8333-333333333333";
 const now=new Date().toISOString(),due=new Date(Date.now()+3600000).toISOString();
 let role="platform_owner",state="created",revision=1,assignee=null,alertRead=null;
 const writes=[],errors=[],unexpected=[],manualWrites=[],evidenceWrites=[],policyWrites=[],rosterWrites=[],loginAttempts=[];let workloadForeign=false;let batchRows=[];let batchReceiptWrong=false;let shiftRow=null;let segmentRow=null;let rosterReadFailure=false;let rosterReceiptWrong=false;let failRefreshAfterCreate=false;let extra=null;let detailRequests=[];let extraEvidence=null;let policyAck=15;
 let deliveryPrefs={enabled:false,minimum_severity:"attention",quiet_start:null,quiet_end:null,timezone:"UTC",urgent_override:false},deliveryDevices=[],deliveryWrites=[],deliveryMode="ok",deliveryReadFailure=false;const device="66666666-6666-4666-8666-666666666666";
 const sites=[{site_id:site,site:"Main QA",tenant:"Fixture Company",role:"platform"},{site_id:other,site:"Second QA",tenant:"Fixture Company",role:"platform"}];
 const ticket=()=>({id:123,source_incident_id:456,severity:"critical",state,revision,assignee,ack_due_at:due,resolution_due_at:due});
 const workspace=p=>p.p_site?{role:role?"platform":"operator",tickets:p.p_site===site?[ticket(),...(extra?[extra]:[])]:[],candidates:[],assignees:role?[{user_id:actor,email:"operator@fixture.invalid"}]:[],staff:[]}: {sites:role?sites:[{...sites[0],role:"operator"}]};
 ws.addEventListener("message",async e=>{
  const v=JSON.parse(e.data);
  if(v.id&&pending.has(v.id)){const p=pending.get(v.id);pending.delete(v.id);v.error?p.fail(v.error):p.ok(v.result);return;}
  if(v.method==="Runtime.exceptionThrown")errors.push(v.params.exceptionDetails?.text||"exception");
  if(v.method!=="Fetch.requestPaused")return;
  const q=v.params.request,u=new URL(q.url),key=u.pathname.split("/").pop();let payload=null,status=200;
  if(q.method==="OPTIONS")payload={};
  else if(key==="token"&&u.searchParams.get("grant_type")==="password"){loginAttempts.push(JSON.parse(q.postData||"{}"));payload=session;}
  else if(key==="wl_platform_me")payload=role?{role,email:"owner@fixture.invalid"}:null;
  else if(key==="wl_ticket_workspace")payload=workspace(JSON.parse(q.postData||"{}"));
  else if(key==="wl_ticket_link_detail"){
   const p=JSON.parse(q.postData||"{}");detailRequests.push(p);payload=p.p_site===site&&p.p_ticket==="9223372036854775807"?{id:p.p_ticket,site_id:site,title:"Historical fixture ticket",state:"closed",severity:"info",ack_due_at:due,resolution_due_at:due,updated_at:now}:null;
  }
  else if(key==="wl_monitoring_workspace"){
   const p=JSON.parse(q.postData||"{}");if(rosterReadFailure){status=503;payload={message:"Fixture roster unavailable"};}else payload={site_id:workloadForeign&&p.p_site===other?site:p.p_site,role:role?"platform":"operator",open_tickets:p.p_site===site?1:0,ack_overdue:0,unresolved_tickets:p.p_site===site?[{id:123,state,severity:"critical",ack_due_at:due}]:[],shifts:p.p_site===site?(batchRows.length?batchRows:shiftRow?[{...shiftRow,segments:segmentRow?[segmentRow]:[],coverage_gaps:segmentRow?[]:[{from:shiftRow.starts_at,to:shiftRow.ends_at,planned:0,required:1}],current_declared_checkins:segmentRow?.checked_in_at&&!segmentRow.checked_out_at?1:0}]:[]):[]};
  }
  else if(key==="wl_monitoring_shift_create"){
   const p=JSON.parse(q.postData||"{}");rosterWrites.push([key,p]);shiftRow={id:801,site_id:p.p_site,label:p.p_label,starts_at:p.p_start,ends_at:p.p_end,required_operators:p.p_required,escalation_note:p.p_escalation};payload=rosterReceiptWrong?{...shiftRow,site_id:other}:shiftRow;if(failRefreshAfterCreate)rosterReadFailure=true;
  }
  else if(key==="wl_monitoring_shift_repeat"){
   const p=JSON.parse(q.postData||"{}");rosterWrites.push([key,p]);const shifts=p.p_windows.map((w,i)=>({id:901+i,site_id:p.p_site,label:p.p_label,starts_at:w.from,ends_at:w.to,required_operators:p.p_required,escalation_note:p.p_escalation}));payload={site_id:p.p_site,shifts:rosterReceiptWrong?shifts.slice(0,1):shifts};if(!rosterReceiptWrong){shiftRow=shifts[0];segmentRow=null;}
  }
  else if(key==="wl_monitoring_assign_batch"){
   const p=JSON.parse(q.postData||"{}");rosterWrites.push([key,p]);const segments=p.p_shift_ids.map((id,i)=>{const row=batchRows.find(s=>String(s.id)===id);return {id:String(990+i),shift_id:id,operator_id:p.p_operator,starts_at:row.starts_at,ends_at:row.ends_at,revision:1};});payload={site_id:p.p_site,segments:batchReceiptWrong?segments.slice(0,1):segments};if(!batchReceiptWrong)batchRows=batchRows.map(s=>({...s,segments:segments.filter(a=>a.shift_id===String(s.id))}));
  }
  else if(key==="wl_monitoring_shift_assign"){
   const p=JSON.parse(q.postData||"{}");rosterWrites.push([key,p]);segmentRow={id:802,shift_id:801,operator_id:p.p_operator,starts_at:p.p_start,ends_at:p.p_end,revision:1,currently_authorized:true};payload=segmentRow;
  }
  else if(key==="wl_monitoring_segment_action"){
   const p=JSON.parse(q.postData||"{}");rosterWrites.push([key,p]);
   if(p.p_action==="check_in")segmentRow={...segmentRow,checked_in_at:now,checklist:p.p_checklist,revision:2};
   else if(p.p_action==="check_out")segmentRow={...segmentRow,checked_out_at:now,handover_note:p.p_reason,handover_ticket_ids:p.p_ticket_ids,revision:3};
   else{status=400;}
   payload=segmentRow;
  }
  else if(key==="wl_my_ticket_delivery_status"){if(deliveryReadFailure){status=503;payload={message:"Fixture unavailable"};}else payload={preferences:deliveryPrefs,devices:deliveryDevices,history:[]};}
  else if(key==="wl_my_ticket_delivery_preferences"){const p=JSON.parse(q.postData||"{}");deliveryWrites.push([key,p]);deliveryPrefs={enabled:p.p_enabled,minimum_severity:p.p_minimum,timezone:p.p_timezone,urgent_override:p.p_urgent_override,quiet_start:p.p_quiet_start?p.p_quiet_start+":00":null,quiet_end:p.p_quiet_end?p.p_quiet_end+":00":null};payload=deliveryMode==="wrong"?{...deliveryPrefs,enabled:!deliveryPrefs.enabled}:deliveryPrefs;if(deliveryMode==="refresh_fail")deliveryReadFailure=true;if(deliveryMode==="readback_wrong")deliveryPrefs={...deliveryPrefs,enabled:!deliveryPrefs.enabled};}
  else if(key==="wl_my_ticket_delivery_revoke"){const p=JSON.parse(q.postData||"{}");deliveryWrites.push([key,p]);payload=p.p_device===device;if(payload&&deliveryMode!=="readback_wrong")deliveryDevices=deliveryDevices.map(d=>d.id===device?{...d,enabled:false}:d);}
  else if(key==="wl_my_ticket_alerts")payload=state==="assigned"?[{id:77,ticket_id:123,site_id:site,severity:"critical",kind:"assigned",created_at:now,read_at:alertRead}]:[];
  else if(key==="wl_my_ticket_alert_read"){const p=JSON.parse(q.postData||"{}");payload=String(p.p_alert)==="77";if(payload)alertRead=now;}
  else if(key==="wl_ticket_sla_get")payload=[{severity:"attention",ack_minutes:policyAck,resolution_minutes:120,configured:false},{severity:"critical",ack_minutes:5,resolution_minutes:30,configured:false}];
  else if(key==="wl_ticket_evidence_list")payload=[{source_event_id:321,note:"Fixture evidence",available:true},...(extraEvidence?[extraEvidence]:[])];
  else if(key==="wl_ticket_create_manual"){const p=JSON.parse(q.postData||"{}");manualWrites.push(p);extra={id:124,source_kind:p.p_kind,title:p.p_title,severity:p.p_severity,state:"created",revision:1,ack_due_at:due,resolution_due_at:due};payload=extra;}
  else if(key==="wl_ticket_evidence_add"){const p=JSON.parse(q.postData||"{}");evidenceWrites.push(p);extraEvidence={source_event_id:p.p_event,note:p.p_note,available:true};payload=true;}
  else if(key==="wl_ticket_sla_set"){const p=JSON.parse(q.postData||"{}");policyWrites.push(p);policyAck=p.p_ack;payload=null;}
  else if(key==="wl_ticket_history")payload=[{id:1,action:"create",reason:"Synthetic fixture",state:"created",created_at:now}];
  else if(key==="wl_platform_ticket_transition"){
   const p=JSON.parse(q.postData||"{}");writes.push(p);
   if(p.p_action==="assign"&&p.p_revision===revision&&String(p.p_ticket)==="123"&&p.p_assignee===actor){state="assigned";revision++;assignee=actor;payload=ticket();}
   else{status=400;payload={code:"40001",message:"Stale ticket revision"};}
  }else if(key==="user")payload={id:actor,email:"operator@fixture.invalid",role:"authenticated"};
  else {status=400;unexpected.push(key);payload={message:"Unconfigured fixture"};}
  await send("Fetch.fulfillRequest",{requestId:v.params.requestId,responseCode:status,responseHeaders:[{name:"Content-Type",value:"application/json"},{name:"Access-Control-Allow-Origin",value:base},{name:"Access-Control-Allow-Headers",value:"*"},{name:"Access-Control-Allow-Methods",value:"GET,POST,OPTIONS"}],body:Buffer.from(JSON.stringify(payload)).toString("base64")});
 });
 await send("Runtime.enable");await send("Page.enable");
 await send("Fetch.enable",{patterns:[{urlPattern:"http://127.0.0.1:54321/*"}]});
 const b64=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
 const token=b64({alg:"HS256",typ:"JWT"})+"."+b64({sub:actor,exp:Math.floor(Date.now()/1000)+3600,aud:"authenticated",role:"authenticated"})+".fixture";
 const session={access_token:token,refresh_token:"fixture-only",expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,token_type:"bearer",user:{id:actor,email:"operator@fixture.invalid",aud:"authenticated",role:"authenticated",app_metadata:{},user_metadata:{},created_at:now}};
 const seedScript=await send("Page.addScriptToEvaluateOnNewDocument",{source:"if(location.origin==="+JSON.stringify(base)+"){localStorage.setItem('sb-127-auth-token',"+JSON.stringify(JSON.stringify(session))+");}"});
 const ev=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
 const until=async text=>{for(let i=0;i<80;i++){try{if((await ev("document.body?.innerText||''")).includes(text))return true;}catch{}await wait(200);}return false;};
 const click=async label=>check(await ev("(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==="+JSON.stringify(label)+");if(!b||b.disabled)return false;b.click();return true})()"),"click "+label);
 const change=async (text,value)=>check(await ev("(()=>{const l=[...document.querySelectorAll('label')].find(x=>x.textContent.startsWith("+JSON.stringify(text)+"));const el=l?.querySelector('select,input,textarea');if(!el)return false;const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set;setter.call(el,"+JSON.stringify(value)+");el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));return true})()"),"set "+text);
 await send("Page.navigate",{url:base+"/admin/tickets/"});
 check(await until("Incident #456"),"authorized ticket loads");
 check(await until("No devices enrolled"),"delivery settings default to no enrolled devices");
 check(await until("No shift requirements configured"),"unknown roster coverage rendered");
 const datetime=v=>{const d=new Date(v);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
 await change("Shift label","Fixture Morning Shift");
 await change("Shift starts",datetime(Date.now()-60000));await change("Shift ends",datetime(Date.now()+3600000));
 await change("Escalation contact / procedure","Contact duty supervisor");await change("Plan approval reason","Fixture approved roster");
 await change("Shift ends",datetime(Date.now()-120000));await click("Create shift requirement");check(await until("Choose an end after the start"),"invalid roster window rejected");check(rosterWrites.length===0,"invalid roster window sends no write");
 await change("Shift ends",datetime(Date.now()+3600000));await click("Create shift requirement");check(await until("Fixture Morning Shift"),"shift receipt renders");
 check(rosterWrites[0]?.[0]==="wl_monitoring_shift_create"&&rosterWrites[0][1].p_site===site&&rosterWrites[0][1].p_required===1,"exact shift creation scope");
 await click("View shift");check(await until("1 gap intervals"),"unassigned coverage shown");
 await change("Assigned operator",actor);await change("Assignment reason","Fixture relief assignment");await click("Assign segment");
 check(await until("No planned gaps"),"assigned coverage reflected");
 check(rosterWrites[1]?.[0]==="wl_monitoring_shift_assign"&&rosterWrites[1][1].p_shift==="801"&&rosterWrites[1][1].p_operator===actor,"exact relief assignment scope");
 await click("Open");check(await until("Synthetic fixture"),"action history loads");
 check(await until("Fixture evidence"),"scoped evidence references render");
 check(await until("Create service ticket"),"manual ticket form renders");
 check(await until("Site SLA policy"),"SLA configuration renders");
 await change("Action","assign");check(await until("Assignee"),"assignment form");
 await change("Assignee",actor);await change("Reason or resolution details","Fixture assignment");
 await click("Save action");check(await until("Change saved."),"assignment receipt displayed");
 check(writes.length===1&&writes[0].p_reason==="Fixture assignment"&&writes[0].p_revision===1,"exact scoped assignment RPC");
 check(await until("assigned"),"updated ticket state");
 check(await until("Unread"),"assignment alert is shown");
 await click("Mark read");check(await until(" | Read"),"alert marked read independently");

 await change("Site",other);check(await until("No matching tickets"),"site switch clears previous queue");
 check(!(await ev("document.body.innerText")).includes("Incident #456"),"previous site not displayed");
 await change("Site",site);check(await until("Incident #456"),"return to site");
 await change("Policy acknowledgment minutes","20");await change("Policy change reason","Fixture SLA change");await click("Save SLA policy");
 check(await until("SLA: 20 min acknowledgment"),"saved policy updates displayed deadline defaults");
 check(policyWrites.length===1&&policyWrites[0].p_site===site&&policyWrites[0].p_ack===20,"exact scoped policy RPC");
 await change("Source reference","fixture-fault-001");await change("Ticket title","Fixture recorder fault");await change("Service ticket reason","Verified synthetic fault");
 await click("Create service ticket");check(await until("Fixture recorder fault"),"manual ticket receipt renders");
 check(manualWrites.length===1&&manualWrites[0].p_site===site&&manualWrites[0].p_key==="fixture-fault-001","exact manual ticket RPC");
 await click("Open");check(await until("Fixture evidence"),"reopen detail for attachment");
 await change("Existing event ID","654");await change("Evidence note","Second fixture reference");await click("Attach evidence reference");
 for(let i=0;i<60&&!evidenceWrites.length;i++)await wait(200);
 check(evidenceWrites.length===1&&String(evidenceWrites[0].p_ticket)==="123"&&evidenceWrites[0].p_event==="654","exact evidence RPC");
 check(await until("Change saved."),"attachment receipt displayed");

 const dir=resolve("../qa/wl27-delivery-workspace");await mkdir(dir,{recursive:true});
 const desktop=await send("Page.captureScreenshot",{format:"png"});await writeFile(join(dir,"desktop.png"),Buffer.from(desktop.data,"base64"));
 await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await wait(500);check(await ev("document.documentElement.scrollWidth<=innerWidth+1"),"mobile no document overflow");
 const mobile=await send("Page.captureScreenshot",{format:"png"});await writeFile(join(dir,"mobile.png"),Buffer.from(mobile.data,"base64"));
 role=null;await send("Page.navigate",{url:base+"/"});check(await until("Incident #456"),"site staff login routes to ticket workspace");
 check(!(await ev("document.body.innerText")).includes("Site staff access"),"operator cannot see staff administration");
 check(await until("Fixture Morning Shift"),"operator sees assigned roster");
 check(!(await ev("document.body.innerText")).includes("Create shift requirement"),"operator cannot create coverage requirements");
 await click("View shift");await click("View segment");await change("Segment action","check_in");
 await change("Camera availability","checked");await change("Recorder availability","issue");await change("Reason / review note","Fixture start checklist");
 await click("Save segment action");
 for(let i=0;i<60&&rosterWrites.length<3;i++)await wait(200);
 check(rosterWrites[2]?.[1].p_segment==="802"&&rosterWrites[2][1].p_revision===1&&rosterWrites[2][1].p_checklist.recorder_availability==="issue","exact check-in and checklist");
 check(await until("Fixture Morning Shift"),"roster refreshed after check-in");
 await click("View shift");await click("View segment");await change("Segment action","check_out");
 await change("Handover note","Fixture unresolved work");
 check(await ev("(()=>{const l=[...document.querySelectorAll('label')].find(x=>x.textContent.includes('#123'));const el=l?.querySelector('input[type=checkbox]');if(!el)return false;el.click();return true})()"),"select unresolved ticket");
 await click("Save segment action");
 for(let i=0;i<60&&rosterWrites.length<4;i++)await wait(200);
 check(rosterWrites[3]?.[1].p_revision===2&&rosterWrites[3][1].p_ticket_ids[0]===123,"exact handover ticket link");
 check(await until("Fixture Morning Shift"),"check-out refreshed");
 await click("View shift");check(await until("Handover awaiting acceptance"),"handover awaits supervisor");

 await send("Page.navigate",{url:base+"/admin/tickets/?site="+site+"&ticket=123"});check(await until("Action history"),"authorized ticket deep link opens");
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+other+"&ticket=123"});check(await until("Requested site is not available"),"unauthorized site link rejected");
 // Real sign-in through the mocked password endpoint, without a preseeded session.
 await send("Page.removeScriptToEvaluateOnNewDocument",{identifier:seedScript.identifier});
 await ev("localStorage.clear();sessionStorage.clear();true");
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+site+"&ticket=123"});
 check(await until("Sign in"),"logged-out ticket link prompts sign-in");
 check(await ev("location.pathname==='/login/' && new URLSearchParams(location.search).get('return_ticket_id')==='123'"),"ticket destination survives logged-out redirect");
 await wait(600);await change("Email","operator@fixture.invalid");await change("Password","fixture-only-password");await click("Sign in");
 if(!await until("Action history")){console.log("SIGN-IN FIXTURE DIAGNOSTIC",JSON.stringify({page:await ev("({path:location.pathname,search:location.search,body:document.body.innerText})"),attempts:loginAttempts.map(a=>({email:a.email,hasPassword:Boolean(a.password)})),unexpected,errors}));throw Error("FAIL signed-in operator returns to the authorized ticket");}
 check(true,"signed-in operator returns to the authorized ticket");
 console.log("LOGIN FIXTURE REQUESTS",JSON.stringify(loginAttempts.map(a=>({email:a.email,hasPassword:Boolean(a.password)}))));
 check(loginAttempts.length===1&&loginAttempts[0].email==="operator@fixture.invalid","real password sign-in used synthetic backend");
 check(await ev("location.pathname==='/admin/tickets/' && new URLSearchParams(location.search).get('ticket')==='123'"),"exact internal destination after login");
 await ev("localStorage.clear();sessionStorage.clear();true");
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+other+"&ticket=123"});
 check(await until("Sign in"),"foreign site link requires sign-in");
 await wait(600);await change("Email","operator@fixture.invalid");await change("Password","fixture-only-password");await click("Sign in");
 check(await until("Requested site is not available"),"foreign site remains denied after sign-in");
 check(!(await ev("document.body.innerText")).includes("Action history"),"foreign ticket was not opened");
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+site+"&ticket=9223372036854775807"});
 check(await until("Historical fixture ticket"),"authorized historical ticket outside recent queue opens");
 check(await until("read-only"),"historical ticket is read-only");
 check(detailRequests.length===1&&detailRequests[0].p_site===site&&detailRequests[0].p_ticket==="9223372036854775807","lookup preserves exact bigint string and site");
 check(!(await ev("document.body.innerText")).includes("Save action"),"historical ticket has no write form");
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+site+"&ticket=999"});
 check(await until("Requested ticket is not available"),"missing ticket is unavailable");
 check(!(await ev("document.body.innerText")).includes("Historical fixture ticket"),"previous historical detail cleared");
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+other+"&ticket=9223372036854775807"});
 check(await until("Requested site is not available"),"foreign site historical link denied");
 check(detailRequests.length===2,"no lookup against unapproved site");
 // Fresh supervisor session for receipt-negative cases.
 role="platform_owner";await send("Page.navigate",{url:base+"/admin/tickets/?site="+site});check(await until("Create shift requirement"),"supervisor roster available for negative receipts");
 async function fillShift(){await change("Shift label","Fixture Receipt Shift");await change("Shift starts",datetime(Date.now()+60000));await change("Shift ends",datetime(Date.now()+3600000));await change("Escalation contact / procedure","Contact duty supervisor");await change("Plan approval reason","Fixture receipt verification");}
 await fillShift();rosterReceiptWrong=true;await click("Create shift requirement");check(await until("Write receipt not confirmed"),"mismatched site receipt rejected");check(!await ev("document.body.innerText.includes('Create shift requirement')"),"unconfirmed receipt blocks additional writes until reload");
 rosterReceiptWrong=false;await click("Load roster");check(await until("Create shift requirement"),"explicit refresh restores write controls");
 await fillShift();failRefreshAfterCreate=true;await click("Create shift requirement");check(await until("Change saved; roster refresh failed"),"confirmed write with failed refresh distinguished");check(!await ev("document.body.innerText.includes('Create shift requirement')"),"failed refresh leaves write controls unavailable");
 failRefreshAfterCreate=false;rosterReadFailure=false;await click("Load roster");check(await until("Fixture Receipt Shift"),"successful recovery read shows saved record");
 await fillShift();await change("Occurrences (including first)","2");await change("Repeat cadence","7");
 check(await until("All listed requirements are saved together"),"repeat plan preview rendered");
 rosterReceiptWrong=true;await click("Create repeated shift requirements");check(await until("Write receipt not confirmed"),"partial repeat receipt rejected");
 rosterReceiptWrong=false;await click("Load roster");check(await until("Create repeated shift requirements"),"repeat controls recover after reload");
 await click("Create repeated shift requirements");check(await until("Change saved. Review the refreshed roster"),"complete repeat receipt accepted");
 check(rosterWrites.at(-1)[0]==="wl_monitoring_shift_repeat"&&rosterWrites.at(-1)[1].p_site===site&&rosterWrites.at(-1)[1].p_windows.length===2,"exact repeat windows and site scope");
 batchRows=[1,2].map((n)=>({id:910+n,site_id:site,label:"Batch fixture "+n,starts_at:new Date(Date.now()+n*3600000).toISOString(),ends_at:new Date(Date.now()+n*3600000+1800000).toISOString(),required_operators:1,escalation_note:"Contact supervisor",segments:[],coverage_gaps:[],current_declared_checkins:null}));
 await click("Load roster");check(await until("Batch fixture 2"),"batch fixture requirements loaded");
 async function fillBatch(){check(await ev("(()=>{const d=[...document.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent.includes('Assign operator to multiple'));if(!d)return false;d.open=true;for(const c of d.querySelectorAll('input[type=checkbox]'))if(!c.checked)c.click();return true})()"),"select two future shifts");await change("Batch operator",actor);await change("Batch assignment reason","Fixture batch assignment");}
 await fillBatch();batchReceiptWrong=true;await click("Assign selected shifts");check(await until("Write receipt not confirmed"),"partial assignment receipt rejected");
 batchReceiptWrong=false;await click("Load roster");check(await until("Batch fixture 2"),"batch reload restored");await fillBatch();await click("Assign selected shifts");check(await until("Change saved. Review the refreshed roster"),"batch assignment receipt confirmed");check(rosterWrites.at(-1)[0]==="wl_monitoring_assign_batch"&&rosterWrites.at(-1)[1].p_site===site&&rosterWrites.at(-1)[1].p_shift_ids.join(',')==='911,912',"exact selected shift IDs");batchRows=[];
 await ev("(()=>{const s=[...document.querySelectorAll('section')].find(x=>x.querySelector('h2')?.textContent==='Cross-site planned workload');if(!s)return false;for(const c of s.querySelectorAll('input[type=checkbox]'))if(!c.checked)c.click();return true})()");
 await click("Load selected workload");check(await until("2 of 2 selected sites returned valid data"),"cross-site workload uses two scoped reads");check(await until("Unknown"),"unconfigured roster remains unknown");
 workloadForeign=true;await click("Load selected workload");check(await until("1 of 2 selected sites returned valid data"),"foreign site response rejected");check(await until("Unavailable"),"failed site not converted into zero");workloadForeign=false;
 // Delivery settings: synthetic account preferences and revocation, never provider transport.
 deliveryDevices=[{id:device,provider:"fixture",enabled:true,registered_at:now,invalidated_at:null}];
 await send("Page.navigate",{url:base+"/admin/tickets/?site="+site});check(await until("Revoke device"),"synthetic enrolled device visible");
 await change("Quiet hours start","22:00");await click("Save delivery settings");check(await until("Enter valid delivery settings"),"incomplete quiet hours rejected");check(deliveryWrites.length===0,"invalid preferences send no write");
 await change("Quiet hours end","07:00");await change("Delivery timezone","Asia/Karachi");await change("Minimum severity","critical");await click("Save delivery settings");check(await until("Delivery settings saved."),"overnight settings receipt and readback confirmed");check(deliveryWrites[0][1].p_quiet_start==="22:00"&&deliveryWrites[0][1].p_quiet_end==="07:00"&&deliveryWrites[0][1].p_timezone==="Asia/Karachi","exact preference payload");
 deliveryMode="wrong";await click("Save delivery settings");check(await until("Change not confirmed. Load delivery settings"),"incorrect preference receipt rejected");check(!await ev("document.body.innerText.includes('Save delivery settings')"),"unconfirmed delivery write hides controls");deliveryMode="ok";await click("Load delivery settings");check(await until("Save delivery settings"),"delivery reload restores controls");
 deliveryMode="refresh_fail";await click("Save delivery settings");check(await until("Change confirmed; delivery settings refresh failed"),"confirmed settings save with failed refresh distinguished");deliveryReadFailure=false;deliveryMode="ok";await click("Load delivery settings");check(await until("Revoke device"),"device restored after read recovery");
 deliveryMode="readback_wrong";await click("Revoke device");check(await until("refreshed settings differ"),"revocation requires exact disabled device readback");deliveryMode="ok";await click("Load delivery settings");check(await until("Revoke device"),"reload after uncertain revocation");await click("Revoke device");check(await until("Device revocation saved."),"device revocation confirmed");check(deliveryWrites.at(-1)[1].p_device===device,"exact device scope");check(!await ev("document.body.innerText.includes('Revoke device')"),"revoked device no longer offers revoke");
 check(errors.length===0,"no runtime exceptions");check(unexpected.length===0,"all API calls used fixtures");
 console.log("TICKET WORKSPACE BROWSER ACCEPTANCE",dir);
}finally{ws?.close();chrome.kill();server.close();await wait(500);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
