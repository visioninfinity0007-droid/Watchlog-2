// Isolated static-export browser test. All auth/RPC responses are test fixtures, never sent to production.
import {createServer} from 'node:http';
import {readFile,stat,mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
const root=resolve('portal/out'),port=4195,debug=9265,base='http://127.0.0.1:'+port;
const mime={'.js':'application/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{try{let p=resolve(root,'.'+decodeURIComponent(new URL(req.url,base).pathname));if(!p.startsWith(root))throw Error();if((await stat(p)).isDirectory())p=join(p,'index.html');const data=await readFile(p);res.setHeader('Content-Type',mime[extname(p)]||'application/octet-stream');res.end(data)}catch{res.statusCode=404;res.end('Not found')}});
await new Promise(ok=>server.listen(port,'127.0.0.1',ok));
const profile=await mkdtemp(join(tmpdir(),'wl-admin-fixture-'));
const chrome=spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+debug,'--user-data-dir='+profile,'--window-size=1440,1000','about:blank'],{stdio:'ignore'});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let ws;
try{
 let tab;for(let i=0;i<40&&!tab;i++){try{tab=(await(await fetch('http://127.0.0.1:'+debug+'/json/list')).json()).find(x=>x.type==='page')}catch{}if(!tab)await wait(250)}
 if(!tab)throw Error('Browser did not start');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,fail)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',fail,{once:true})});
 let id=0;const pending=new Map();
 const send=(method,params={})=>new Promise((ok,fail)=>{const n=++id;pending.set(n,{ok,fail});ws.send(JSON.stringify({id:n,method,params}));setTimeout(()=>{if(pending.delete(n))fail(Error('Timeout '+method))},10000).unref()});
 const tenant='11111111-1111-4111-8111-111111111111',site='22222222-2222-4222-8222-222222222222',report='33333333-3333-4333-8333-333333333333',actor='44444444-4444-4444-8444-444444444444';
 const now=new Date().toISOString(),siteRow={tenant_id:tenant,tenant:'Isolated QA Company',site_id:site,site:'QA Main',account_group:'established',configured_cameras:3,registrations:1,connected:true,evidence_1h:5,evidence_24h:10,last_contact:now,latest_report:{id:report,date:'2026-11-25',coverage:0.8,status:'sent'}};
 const tenantRow={id:tenant,name:siteRow.tenant,sites:1,cameras:3,agents_online:1,agents_total:1,subscription_status:'active',plan:'growth',last_seen_at:now};
 const rates={items:[{tenant_id:tenant,name:siteRow.tenant,status:'active',account_status:'active',amount_minor:1234500,currency:'PKR',updated_at:now}],active_accounts:1,missing_active_rates:0,totals:[{currency:'PKR',amount_minor:1234500,accounts:1}]};
 const history={site_id:site,total:1,items:[{id:report,report_date:'2026-11-25',revision:1,coverage_ratio:.8,delivery_status:'sent'}]};
 const fixtures={
 wl_platform_me:{role:'platform_owner',email:'fixture@example.invalid'},
 wl_platform_management_overview:{as_of:now,sites:[siteRow],finance:{mrr:null,provider_month_minor:0,manual_month_minor:0,invoiced_month_minor:0}},
 wl_platform_recurring_rates:rates,wl_platform_overview:{tenants:{total:1,active:1},sites:1,cameras:3},wl_platform_tenants:{items:[tenantRow],total:1},
 wl_platform_tenant:{tenant:{...tenantRow,created_at:now,account_status:'active'},sites:[{id:site,name:'QA Main',cameras:3,agents_online:1,last_seen_at:now}],members:[],analytics:{},transactions:[],audit:[],report_recipients:[]},
 wl_platform_commercial:{billing_profile:{currency:'PKR'},invoices:[],contracts:[],payments:[],support_notes:[]},wl_platform_customer_lifecycle:{account_status:'active'},wl_platform_pending_signups:[],
 wl_platform_billing:{by_plan:[],by_status:[],transactions:[],trials_expiring:[]},wl_platform_operations:{sites:[{...siteRow,agent_online:true,cameras:3,analytics_rules:1,incidents_24h:4,analytics_24h:2,report_failures_7d:0}]},
 wl_platform_installer_inventory:{total:1,items:[{id:actor,tenant_id:tenant,site_id:site,tenant:siteRow.tenant,site:siteRow.site,hostname:'qa-computer',agent_version:'QA',connected:true,last_seen_at:now,bound_recorders:1}]},
 wl_platform_site_profile:{site_id:site,site_type:'office',open_time:'08:00:00',close_time:'19:00:00',overnight:false,working_days:[1,2,3,4,5]},
 wl_platform_site_history:p=>p.p_kind==='report'?{site_id:site,id:report,date:'2026-11-25',revision:1,coverage:.8,status:'sent',summary:'Isolated QA report summary',deliveries:[]}:p.p_kind==='analytics'?{site_id:site,rules:[],metrics:[],cameras:[]}:p.p_kind==='delivery'?{site_id:site,recipients:[],items:[]}:p.p_kind==='chats'?{site_id:site,total:0,items:[]}:history,
 wl_platform_audit:[],wl_platform_admins:[],wl_ai_admin_config:{providers:[],modes:{}},wl_ai_route_audit:[],wl_platform_recommendation_feedback:{items:[]}
 };
 const runtimeErrors=[];
 const unexpectedRequests=[];
 let auditRoute="initial";
 ws.addEventListener('message',async e=>{const v=JSON.parse(e.data);if(v.id&&pending.has(v.id)){const p=pending.get(v.id);pending.delete(v.id);v.error?p.fail(v.error):p.ok(v.result);return}
 if(v.method==='Runtime.exceptionThrown')runtimeErrors.push(v.params.exceptionDetails?.text||'exception');
 if(v.method==='Fetch.requestPaused'){
 const q=v.params.request,u=new URL(q.url),key=u.pathname.split('/').pop();let payload=null,status=200;
 if(q.method==='OPTIONS')payload={};
 else if(u.pathname.includes('/rest/v1/rpc/')){const f=fixtures[key];if(f===undefined){unexpectedRequests.push({route:auditRoute,key});status=400;payload={message:'Fixture not configured: '+key}}else payload=typeof f==='function'?f(JSON.parse(q.postData||'{}')):f}
 else if(u.pathname.endsWith('/functions/v1/watchlog-ai')){
 const request=JSON.parse(q.postData||"{}");if(request.task==="business_discovery"){check(!request.answers&&!request.profile,"discovery does not send raw answers");payload={question:"Which management patterns matter most for your business?",mode:"personalised"};}else payload={answer:"Isolated test response",mode:"guided_fallback"};
 }
 else if(u.pathname.includes('/rest/v1/')&&['cameras','monitoring_rules','archive_scans'].includes(key)){payload=key==='cameras'?cams.map(c=>({...c,site_id:site,channel:'1'})):[];}
 else if(u.pathname.endsWith('/auth/v1/user'))payload={id:actor,email:'fixture@example.invalid',role:'authenticated'};
 else {status=404;payload={message:'Unconfigured fixture'}}
 await send('Fetch.fulfillRequest',{requestId:v.params.requestId,responseCode:status,responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Access-Control-Allow-Origin',value:base},{name:'Access-Control-Allow-Headers',value:'*'},{name:'Access-Control-Allow-Methods',value:'GET,POST,OPTIONS'}],body:Buffer.from(JSON.stringify(payload)).toString('base64')});
 }
 });
 await send('Runtime.enable');await send('Page.enable');
 await send('Fetch.enable',{patterns:[{urlPattern:'https://example.supabase.co/*'}]});
 const user={id:actor,email:'fixture@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:now};
 const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
 const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:actor,exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated',role:'authenticated'})+'.fixture';
 const session={access_token:token,refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,token_type:'bearer',user};
 await send('Page.addScriptToEvaluateOnNewDocument',{source:'if(location.origin==='+JSON.stringify(base)+'){localStorage.setItem("sb-example-auth-token",'+JSON.stringify(JSON.stringify(session))+');}'});
 const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value};
 const until=async s=>{for(let i=0;i<65;i++){try{if((await ev('document.body?.innerText||""')).includes(s))return true}catch{}await wait(200)}return false};
 const check=(x,label)=>{if(!x)throw Error('FAIL '+label);console.log('PASS '+label)};
 const nav=async(path,label)=>{auditRoute=path;await send('Page.navigate',{url:base+path});check(await until(label),path+' '+label)};
 const click=async label=>{const expression='(()=>{const b=[...document.querySelectorAll("button,a")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b||b.disabled||!b.getClientRects().length)return false;b.click();return true})()';for(let i=0;i<65;i++){if(await ev(expression)){console.log('PASS click '+label);return}await wait(200)}throw Error('FAIL click '+label)};
 const dir=resolve('../qa/review-operations-v2');await mkdir(dir,{recursive:true});
 const shots=[];
 const capture=async(name,path,after)=>{if(path){await send('Page.navigate',{url:base+path});await wait(1500)}if(after){try{await click(after);await wait(850)}catch(e){console.log('CLICK FAIL',name,e.message)}}await wait(500);const details=await ev('(()=>({url:location.pathname+location.search,headings:[...document.querySelectorAll("main h1,main h2,main h3")].map(x=>x.innerText),buttons:[...document.querySelectorAll("main button")].filter(x=>x.offsetWidth>0).map(x=>({text:x.innerText,disabled:x.disabled})),width:document.documentElement.scrollWidth,viewport:innerWidth,height:document.documentElement.scrollHeight,body:document.querySelector("main")?.innerText?.slice(0,1600)||""}))()');const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(dir,name+'.png'),Buffer.from(shot.data,'base64'));shots.push({name,...details});console.log('CAPTURE',name,details.url,details.headings.slice(0,3).join(' | '));};
 fixtures.wl_platform_review_operations={schema:"review-operations-v1",as_of:now,frame_scope:"Attributed attempts only.",hour_scope:"Last 24 completed UTC hours.",interval_scope:"Samples are not continuous monitoring.",sites:[{site_id:site,tenant:"Fixture Office",site:"Main",last_agent_seen:now,last_frame_at:now,frames_available:8,frames_unavailable:2,eligible_detections:5,claimed_detections:1,deferred_detections:2,exhausted_detections:1,oldest_eligible_detection:now,interval_complete:4,interval_partial:2,interval_unavailable:1,interval_pending:1,hourly_saved:3,latest_hour:now,daily_compiled:1,latest_report:"2026-11-27"},{site_id:"55555555-5555-4555-8555-555555555555",tenant:"Fixture Restaurant",site:"Service",frames_available:null,frames_unavailable:null,eligible_detections:0,claimed_detections:0,deferred_detections:0,exhausted_detections:0,interval_complete:0,interval_partial:0,interval_unavailable:1,interval_pending:0,hourly_saved:0,daily_compiled:0}]};
 await nav("/admin/review-operations/","Fixture Office");
 check(await until("Fixture Restaurant"),"multiple tenant rows render");
 check(await until("Unknown"),"unknown evidence telemetry stays unknown");
 // A site without telemetry stays Unknown in its row but must not blank the headline (8 of 10 attempts available).
 check(await until("80%"),"headline evidence rate sums the sites that report telemetry");
 check(await until("1/2 authorized sites report this measure"),"partial telemetry denominator disclosed");
 const original=fixtures.wl_platform_review_operations;
 fixtures.wl_platform_review_operations={...original,sites:[...original.sites,{site_id:"66666666-6666-4666-8666-666666666666",tenant:"One-sided telemetry",site:"Fixture",frames_available:100,frames_unavailable:null}]};
 await click("Refresh");check(await until("One-sided telemetry"),"one-sided telemetry rendered");check(await until("80%"),"one-sided counts cannot inflate paired success rate");check(await until("1/3 authorized sites report this measure"),"paired site denominator displayed");
 fixtures.wl_platform_review_operations={...original,sites:[original.sites[0],original.sites[0]]};await click("Refresh");check(await until("Review health response unavailable or invalid."),"duplicate scope rejected");check(!await ev('document.body.innerText.includes("Fixture Office")'),"invalid refresh clears previous metrics");
 fixtures.wl_platform_review_operations=original;await click("Refresh");check(await until("Fixture Office"),"successful refresh recovers health view");
 await capture("review-operations-desktop");
 await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await nav("/admin/review-operations/","Fixture Office");await capture("review-operations-mobile");
 check(shots.every(s=>s.width<=s.viewport+1),"no document horizontal overflow");
 check(runtimeErrors.length===0,"no runtime exceptions");
 check(unexpectedRequests.length===0,"all RPCs use fixtures");
 await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));
 console.log("REVIEW OPERATIONS VISUAL ACCEPTANCE",dir);
}finally{ws?.close();chrome.kill();server.close();await wait(500);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
