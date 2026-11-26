// Isolated static-export browser test. All auth/RPC responses are test fixtures, never sent to production.
import {createServer} from 'node:http';
import {readFile,stat,mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
const root=resolve('portal/out'),port=4185,debug=9253,base='http://127.0.0.1:'+port;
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
 const dir=join(tmpdir(),'watchlog-admin-tenant-audit-final');await mkdir(dir,{recursive:true});
 const shots=[];
 const capture=async(name,path,after)=>{if(path){await send('Page.navigate',{url:base+path});await wait(1500)}if(after){try{await click(after);await wait(850)}catch(e){console.log('CLICK FAIL',name,e.message)}}await wait(500);const details=await ev('(()=>({url:location.pathname+location.search,headings:[...document.querySelectorAll("main h1,main h2,main h3")].map(x=>x.innerText),buttons:[...document.querySelectorAll("main button")].filter(x=>x.offsetWidth>0).map(x=>({text:x.innerText,disabled:x.disabled})),width:document.documentElement.scrollWidth,viewport:innerWidth,height:document.documentElement.scrollHeight,body:document.querySelector("main")?.innerText?.slice(0,1600)||""}))()');const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(dir,name+'.png'),Buffer.from(shot.data,'base64'));shots.push({name,...details});console.log('CAPTURE',name,details.url,details.headings.slice(0,3).join(' | '));};
 Object.assign(fixtures,{wl_platform_capacity:{live:{sites:5,cameras:85,cameras_per_site:17,camera_views_gb:4,database_gb:8},server:null,resources:[],settings:{}},wl_platform_invoice:{invoice:{id:1,invoice_number:'QA-001',status:'draft',currency:'PKR',total_minor:1234500,issue_date:'2026-11-25',due_date:'2026-12-09'},tenant:{id:tenant,name:siteRow.tenant},billing_profile:{},items:[],payments:[]},wl_platform_contract:{contract:{id:1,contract_number:'QA-C001',title:'QA Service Agreement',status:'draft',currency:'PKR',value_minor:1234500,starts_on:'2026-11-25'},tenant:{id:tenant,name:siteRow.tenant},billing_profile:{}},wl_platform_support_session:{id:1,tenant_id:tenant,customer:fixtures.wl_platform_tenant,commercial:fixtures.wl_platform_commercial},wl_platform_recommendation_feedback:{items:[],total:0},wl_ai_admin_config:{providers:[],modes:[],routes:[]}});
 await capture('01-overview','/admin/');
 await capture('02-customers','/admin/tenants/');
 await capture('03-add-customer',null,'Add customer');
 const customer='/admin/tenants/?tenant='+tenant+'&site='+site+'&tab=';
 for(const t of ['overview','sites','reports','analytics','communications','billing','support','audit'])await capture('customer-'+t,customer+t);
 await capture('customer-billing-details',customer+'billing&billing=profile'); await capture('customer-invoices',customer+'billing&billing=invoices'); await capture('customer-contracts',customer+'billing&billing=contracts'); await capture('customer-payments',customer+'billing&billing=payments'); await capture('customer-plan-verification',customer+'billing'); console.log('PLAN VALUES',await ev('Array.from(document.querySelectorAll("select")).map(s=>s.value)')); await capture('04-billing','/admin/billing/'); await capture('04b-rates',null,'Agreed monthly charges');
 await capture('05-operations','/admin/operations/'); await capture('05b-installations',null,'Installations');
 await capture('06-analytics','/admin/analytics/?tenant='+tenant+'&site='+site);
 await capture('07-reports','/admin/reports/');
 await capture('08-report-detail','/admin/tenants/?tenant='+tenant+'&site='+site+'&tab=reports','Open report →');
 await capture('09-communications','/admin/communications/?tenant='+tenant+'&site='+site);
 await capture('10-portal-conversations',null,'Portal conversations');
 await capture('11-whatsapp','/admin/whatsapp/');
 await capture('12-support','/admin/support/?tenant='+tenant);
 await capture('13-support-session','/admin/support/?session=1');
 await capture('14-capacity','/admin/capacity/');
 await capture('15-feedback','/admin/feedback/');
 await capture('16-audit','/admin/audit/');
 await capture('17-admins','/admin/admins/');
 await capture('18-ai','/admin/ai/');
 await capture('19-invoice','/admin/invoices/?invoice=1');
 await capture('20-contract','/admin/contracts/?contract=1');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await capture('21-mobile-overview','/admin/');
 await capture('22-mobile-menu',null,'Menu'); await capture('22b-mobile-admin-menu',null,'Administration+');
 await capture('23-mobile-customer',customer+'billing');
 let revision=0,draft={},approved={},context={site_type:null,captured:false};
 const discovery=()=>({site_id:site,site_name:"QA Main",company:"Isolated QA Company",timezone:"Asia/Karachi",can_edit:true,context,approved,draft,revision});
 Object.assign(fixtures,{wl_my_account:{tenant_id:tenant,account_status:"active"},wl_my_tenant:tenant,wl_sites:[{id:site,name:"QA Main",site_type:null}],wl_my_business_discovery:discovery,wl_save_business_discovery:p=>{if(p.p_expected_revision!==revision)throw Error("Fixture stale");revision++;if(p.p_approve){approved={answers:p.p_profile.answers,skipped:p.p_profile.skipped,approved_at:now,source:"customer_confirmed"};context={site_type:p.p_profile.industry,captured:true,open_time:p.p_profile.open_time,close_time:p.p_profile.close_time,working_days:p.p_profile.working_days};draft={};}else draft=p.p_profile;return discovery();}});
 await send("Emulation.clearDeviceMetricsOverride");
 await capture("24-discovery-industry","/business-profile/?site="+site);
 check(await until("Tell me about your business."),"discovery entry");
 await click("Restaurant");await click("Continue");check(await until("When is this location normally open?"),"hours");
 await ev('(()=>{const el=[...document.querySelectorAll("input[type=time]")];const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;for(const [i,x] of el.entries()){setter.call(x,i?"04:00":"16:00");x.dispatchEvent(new Event("input",{bubbles:true}));x.dispatchEvent(new Event("change",{bubbles:true}));}return el.map(x=>x.value)})()');
 for(const day of ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"])await click(day);
 await capture("25-discovery-hours",null);
 await click("Confirm hours");check(await until("Your business"),"business question");
 await click("Skip for now");check(await until("Management priorities"),"priorities question");
 await ev('(()=>{const el=document.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"Understand service patterns and closing routines");el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
 await capture("26-discovery-priorities",null);
 await click("Save and continue");check(await until("Important areas"),"answer saved");
 await send("Page.reload");check(await until("Important areas"),"resume from saved draft");
 for(let i=0;i<7;i++){await click("Skip for now");await wait(350);}
 check(await until("Review your business profile"),"review");
 await capture("27-discovery-review",null);
 await click("Approve business profile");check(await until("Your business profile is confirmed"),"approval");
 await capture("28-discovery-approved",null);
 await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await capture("29-discovery-mobile","/business-profile/?site="+site);
 check(runtimeErrors.length===0,"no runtime exceptions");

 await writeFile(join(dir,'audit.json'),JSON.stringify({shots,runtimeErrors},null,2));
 console.log('AUDIT COMPLETE',shots.length,dir,'runtime errors',runtimeErrors.length);
}finally{ws?.close();chrome.kill();server.close();await wait(500);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
