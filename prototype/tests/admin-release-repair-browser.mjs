// Isolated static-export browser test. All auth/RPC responses are test fixtures, never sent to production.
import {createServer} from 'node:http';
import {readFile,stat,mkdtemp,rm} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
const root=resolve('portal/out'),port=4180,debug=9248,base='http://127.0.0.1:'+port;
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
 let sources=[],sourceWrites=[],sourceProfile='office',badSourceReceipt=false;const stagedId='55555555-5555-4555-8555-555555555555',activeId='66666666-6666-4666-8666-666666666666';
 const fixtures={
 wl_platform_me:{role:'platform_owner',email:'fixture@example.invalid'},
 wl_platform_management_overview:{as_of:now,sites:[siteRow],finance:{mrr:null,provider_month_minor:0,manual_month_minor:0,invoiced_month_minor:0}},
 wl_platform_recurring_rates:rates,wl_platform_overview:{tenants:{total:1,active:1},sites:1,cameras:3},wl_platform_tenants:{items:[tenantRow],total:1},
 wl_platform_tenant:{tenant:{...tenantRow,created_at:now,account_status:'active'},sites:[{id:site,name:'QA Main',cameras:3,agents_online:1,last_seen_at:now}],members:[],analytics:{},transactions:[],audit:[],report_recipients:[]},
 wl_platform_commercial:{billing_profile:{currency:'PKR'},invoices:[],contracts:[],payments:[],support_notes:[]},wl_platform_customer_lifecycle:{account_status:'active'},wl_platform_pending_signups:[],
 wl_platform_billing:{by_plan:[],by_status:[],transactions:[],trials_expiring:[]},wl_platform_operations:{sites:[{...siteRow,agent_online:true,cameras:3,analytics_rules:1,incidents_24h:4,analytics_24h:2,report_failures_7d:0}]},
 wl_platform_installer_inventory:{total:1,items:[{id:actor,tenant_id:tenant,site_id:site,tenant:siteRow.tenant,site:siteRow.site,hostname:'qa-computer',agent_version:'QA',connected:true,last_seen_at:now,bound_recorders:1}]},
 wl_platform_site_profile:()=>({site_id:site,site_type:sourceProfile,open_time:'08:00:00',close_time:'19:00:00',overnight:false,working_days:[1,2,3,4,5]}),
 wl_platform_warehouse_sources:p=>({tenant_id:p.p_tenant_id,site_id:p.p_site_id,site_type:sourceProfile,sources}),
 wl_platform_warehouse_stage:p=>{sourceWrites.push(['stage',p]);sources=[...sources,{id:stagedId,provider_ref:p.p_provider,enabled:false,state:'not_run',last_success:null}];return {id:stagedId,tenant_id:p.p_tenant_id,site_id:badSourceReceipt?tenant:p.p_site_id,enabled:false}},
 wl_platform_warehouse_pause:p=>{sourceWrites.push(['pause',p]);sources=sources.map(x=>x.id===p.p_integration?{...x,enabled:false}:x);return {id:p.p_integration,tenant_id:p.p_tenant_id,site_id:p.p_site_id,enabled:false}},
 wl_platform_site_history:p=>p.p_kind==='report'?{site_id:site,id:report,date:'2026-11-25',revision:1,coverage:.8,status:'sent',summary:'Isolated QA report summary',deliveries:[]}:p.p_kind==='analytics'?{site_id:site,rules:[],metrics:[],cameras:[]}:p.p_kind==='delivery'?{site_id:site,recipients:[],items:[]}:p.p_kind==='chats'?{site_id:site,total:0,items:[]}:history,
 wl_platform_audit:[],wl_platform_admins:[],wl_ai_admin_config:{providers:[],modes:{}},wl_ai_route_audit:[],wl_platform_recommendation_feedback:{items:[]}
 };
 const runtimeErrors=[];
 ws.addEventListener('message',async e=>{const v=JSON.parse(e.data);if(v.id&&pending.has(v.id)){const p=pending.get(v.id);pending.delete(v.id);v.error?p.fail(v.error):p.ok(v.result);return}
 if(v.method==='Runtime.exceptionThrown')runtimeErrors.push(v.params.exceptionDetails?.text||'exception');
 if(v.method==='Fetch.requestPaused'){
 const q=v.params.request,u=new URL(q.url),key=u.pathname.split('/').pop();let payload=null,status=200;
 if(q.method==='OPTIONS')payload={};
 else if(u.pathname.includes('/rest/v1/rpc/')){const f=fixtures[key];if(f===undefined){status=400;payload={message:'Fixture not configured: '+key}}else payload=typeof f==='function'?f(JSON.parse(q.postData||'{}')):f}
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
 const nav=async(path,label)=>{await send('Page.navigate',{url:base+path});check(await until(label),path+' '+label)};
 const click=async label=>{check(await ev('(()=>{const b=[...document.querySelectorAll("button,a")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b)return false;b.click();return true})()'),'click '+label)};
 if(process.env.WL_WAREHOUSE_ADMIN_ONLY!=='1'){
 await nav('/admin/','Agreed monthly charges');check(await until('PKR 12,345'),'recurring overview');
 await nav('/admin/tenants/','Add customer');await click('Add customer');check(await until('Verified owner email'),'admin customer setup form');
 await nav('/admin/tenants/?tenant='+tenant+'&site='+site+'&tab=sites','Issue enrollment code');await click('Reports');check(await until('Report library'),'customer report tab');await click('Open report →');check(await until('Isolated QA report summary'),'report detail');
 await nav('/admin/analytics/?tenant='+tenant+'&site='+site,'Industry intelligence catalogue');check(await until('Save business profile'),'business profile editor');
 await nav('/admin/communications/?tenant='+tenant+'&site='+site,'Configured recipients');await click('Portal conversations');check(await until('Reason for access'),'conversation access pane');
 await nav('/admin/operations/','Site health');await click('Installations');check(await until('Installer inventory'),'installation view');check(await until('qa-computer'),'real inventory UI fixture');
 await nav('/admin/billing/','Commercial action queue');await click('Agreed monthly charges');check(await until('Edit rate'),'rate editor list');await click('Edit rate');check(await ev('[...document.querySelectorAll("input")].some(x=>x.value==="12345")'),'rate editor prefill');
 }
 sourceProfile='warehouse';sources=[{id:activeId,provider_ref:'existing-fixture',enabled:true,state:'ok',last_success:now}];
 await nav('/admin/analytics/?tenant='+tenant+'&site='+site,'Stage a disabled source');
 const change=async(label,value)=>check(await ev('(()=>{const l=[...document.querySelectorAll("label")].find(x=>x.textContent.trim().startsWith('+JSON.stringify(label)+'));const e=l?.querySelector("input,textarea");if(!e)return false;Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,'+JSON.stringify(value)+');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()'),'set '+label);
 const approve=async()=>check(await ev('(()=>{const l=[...document.querySelectorAll("label")].find(x=>x.textContent.includes("Confirm this site and approved change"));const e=l?.querySelector("input");if(!e)return false;e.click();return true})()'),'explicit confirmation');
 await change('Approved source identifier','fixture-new');await change('Source change audit reason','Approved fixture source');await approve();await click('Stage disabled source');check(await until('Disabled source staged. No live connection enabled.'),'disabled staging confirmed');check(sourceWrites[0][1].p_tenant_id===tenant&&sourceWrites[0][1].p_site_id===site&&sourceWrites[0][1].p_provider==='fixture-new','exact staging scope');
 await click('Pause source');await change('Source change audit reason','Approved fixture pause');await approve();await click('Confirm pause');check(await until('Source paused. Historical records retained.'),'pause confirmed');check(sourceWrites[1][1].p_integration===activeId,'exact pause scope');
 badSourceReceipt=true;await change('Approved source identifier','fixture-wrong');await change('Source change audit reason','Fixture mismatched receipt');await approve();await click('Stage disabled source');check(await until('Change not confirmed. Reload sources'),'wrong scope receipt rejected');check(!await ev('document.body.innerText.includes("Stage a disabled source")'),'uncertain receipt removes controls');
 check(runtimeErrors.length===0,'no browser runtime exceptions');
 console.log('All isolated browser journey tests passed. No production HTTP calls or writes.');
}finally{ws?.close();chrome.kill();server.close();await wait(500);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
