// Isolated static-export browser test. All auth/RPC responses are test fixtures, never sent to production.
import {createServer} from 'node:http';
import {readFile,stat,mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,extname,relative,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
const root=resolve('portal/out');
const fixtureRef=process.env.WL_QA_SUPABASE_REF||"example";
if(!["example","visual-qa"].includes(fixtureRef))throw Error("Only synthetic Supabase references are allowed");
const fixtureOrigin="https://"+fixtureRef+".supabase.co";
const chromePath=process.env.WL_QA_CHROME||(process.platform==="win32"?"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe":"");
if(!chromePath||!isAbsolute(chromePath))throw Error("Provide an absolute WL_QA_CHROME path to the isolated test browser");
await stat(chromePath);await stat(join(root,"index.html"));
let base;
const mime={'.js':'application/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{try{let p=resolve(root,'.'+decodeURIComponent(new URL(req.url,base).pathname));const rel=relative(root,p);if(rel==='..'||rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))||isAbsolute(rel))throw Error();if((await stat(p)).isDirectory())p=join(p,'index.html');const data=await readFile(p);res.setHeader('Content-Type',mime[extname(p)]||'application/octet-stream');res.end(data)}catch{res.statusCode=404;res.end('Not found')}});
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
base='http://127.0.0.1:'+server.address().port;
const profile=await mkdtemp(join(tmpdir(),'wl-admin-fixture-'));
const chrome=spawn(chromePath,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1440,1000',...(process.platform==="linux"?['--no-sandbox']:[]),'about:blank'],{stdio:'ignore'});
let launchError;chrome.once('error',e=>{launchError=e});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let ws;
try{
 let tab;for(let i=0;i<60&&!tab;i++){if(launchError)throw launchError;try{
  const [port]= (await readFile(join(profile,"DevToolsActivePort"),"utf8")).split(/\r?\n/);
  if(!/^\d+$/.test(port))throw Error("Invalid private browser port");
  tab=(await(await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(x=>x.type==="page");
 }catch{}if(!tab)await wait(250)}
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
 if(u.origin===base){await send('Fetch.continueRequest',{requestId:v.params.requestId});return}
 if(u.origin!==fixtureOrigin){await send('Fetch.failRequest',{requestId:v.params.requestId,errorReason:'BlockedByClient'});return}
 if(q.method==='OPTIONS')payload={};
 else if(key==="wl_my_warehouse_health"&&warehouseFailure){status=503;payload={message:"Synthetic unavailable source"};}
 else if(u.pathname.includes('/rest/v1/rpc/')){const f=fixtures[key];if(f===undefined&&key==='wl_platform_me'){status=403;payload={code:'42501',message:'Synthetic platform access denied'}}else if(f===undefined){unexpectedRequests.push({route:auditRoute,key});status=400;payload={message:'Fixture not configured: '+key}}else payload=typeof f==='function'?f(JSON.parse(q.postData||'{}')):f}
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
 await send('Fetch.enable',{patterns:[{urlPattern:'http://*'},{urlPattern:'https://*'}]});
 const user={id:actor,email:'fixture@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:now};
 const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
 const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:actor,exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated',role:'authenticated'})+'.fixture';
 const session={access_token:token,refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,token_type:'bearer',user};
 await send('Page.addScriptToEvaluateOnNewDocument',{source:'if(location.origin==='+JSON.stringify(base)+'){localStorage.setItem('+JSON.stringify("sb-"+fixtureRef+"-auth-token")+','+JSON.stringify(JSON.stringify(session))+');}'});
 const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value};
 const until=async s=>{for(let i=0;i<65;i++){try{if((await ev('document.body?.innerText||""')).includes(s))return true}catch{}await wait(200)}return false};
 const check=(x,label)=>{if(!x)throw Error('FAIL '+label);console.log('PASS '+label)};
 const nav=async(path,label)=>{auditRoute=path;await send('Page.navigate',{url:base+path});check(await until(label),path+' '+label)};
 const click=async label=>{const expression='(()=>{const b=[...document.querySelectorAll("button,a")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b||b.disabled||!b.getClientRects().length)return false;b.click();return true})()';for(let i=0;i<65;i++){if(await ev(expression)){console.log('PASS click '+label);return}await wait(200)}throw Error('FAIL click '+label)};
 const dir=resolve(process.env.WL_QA_OUTPUT||'../qa/customer-intelligence-v2-team-permissions-matrix');await mkdir(dir,{recursive:true});
 const shots=[];
 const capture=async(name,path,after)=>{if(path){await send('Page.navigate',{url:base+path});await wait(1500)}if(after){try{await click(after);await wait(850)}catch(e){console.log('CLICK FAIL',name,e.message)}}await wait(500);const details=await ev('(()=>({url:location.pathname+location.search,headings:[...document.querySelectorAll("main h1,main h2,main h3")].map(x=>x.innerText),buttons:[...document.querySelectorAll("main button")].filter(x=>x.offsetWidth>0).map(x=>({text:x.innerText,disabled:x.disabled})),width:document.documentElement.scrollWidth,viewport:innerWidth,height:document.documentElement.scrollHeight,body:document.querySelector("main")?.innerText?.slice(0,1600)||""}))()');const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(dir,name+'.png'),Buffer.from(shot.data,'base64'));shots.push({name,...details});console.log('CAPTURE',name,details.url,details.headings.slice(0,3).join(' | '));};
 delete fixtures.wl_platform_me;
 let industry="office",online=true,captured=true;
 const sc=()=>({site_id:site,site_type:industry,open_time:"08:00:00",close_time:"19:00:00",working_days:[1,2,3,4,5],captured,overnight:false,business_discovery:captured?{source:"customer_confirmed",approved_at:now,answers:{priorities:"Understand business activity",success:"Useful daily reports"}}:{}});
 const cams=[{id:"55555555-5555-4555-8555-555555555555",name:"Reception",purpose:"reception",online:true,is_configured:true,is_canonical:true}];
 const ctx=()=>({site_id:site,business_context:sc(),site:{id:site,name:"QA Main",online},cameras:cams,agents:[],recorders:[],monitoring:{online},connectivity:{agent_online:online,last_seen:now},recorder:{identified:true},faults:[],onboarding:{steps:[{key:"context_captured",done:captured}]},rules:[]});
 Object.assign(fixtures,{wl_my_account:{tenant_id:tenant,account_status:"active"},wl_my_tenant:tenant,wl_my_role:"owner",wl_analytics_studio:()=>({can_manage:["owner","admin"].includes(fixtures.wl_my_role),sites:[{id:site,site_type:industry,cameras:[]}]}),wl_sites:()=>[{id:site,name:"QA Main",site_type:industry,online,setup_state:captured?"ready":"new",timezone:"Asia/Karachi"}],wl_ai_conversations:[],wl_ai_context:ctx,wl_my_daily_intelligence:p=>({meta:{site_id:site,date:p.p_date||"2026-11-25"}}),wl_notifications:[],wl_analytics_overview:{},wl_restaurant_site_config:()=>({enabled:industry==="restaurant",camera_profiles:[],tables:[]}),wl_my_people_settings:{enabled:false},wl_my_people:[],wl_my_headcount:{},wl_my_attendance:[],wl_my_face_sightings:[],wl_my_people_recognition:{},wl_my_people_productivity:{},wl_my_people_period:{},wl_my_last_completed_business_date:"2026-11-25",wl_my_report_snapshot:null,wl_my_report_window:p=>({site_id:site,days:p.p_days,period:{start_service_date:new Date(Date.parse(p.p_end_date||"2026-11-25")-(p.p_days-1)*86400000).toISOString().slice(0,10),end_service_date:p.p_end_date||"2026-11-25"},saved_reports:[]}),wl_office_period:{},wl_site_period:{},wl_my_room_occupancy:{},wl_my_business_discovery:()=>({site_id:site,site_name:"QA Main",company:"Isolated QA Company",timezone:"Asia/Karachi",can_edit:true,context:sc(),approved:{},draft:{},revision:0}),wl_members:[{is_you:true,role:"owner",email:"fixture@example.invalid"}],wl_invitations:[],wl_ai_site_egress:{external_egress_allowed:false,external_text_egress_allowed:false},wl_trial_status:{status:"active",plan:"growth"},wl_billing_plans:[],wl_entitlement:{},wl_my_site_diagnosis:{},wl_portal_overview:{},wl_my_alert_counts:{},wl_my_sites:[],wl_my_report_recipients:[],wl_my_report_deliveries:[],wl_restaurant_day:{},wl_restaurant_business_day:{},wl_restaurant_business_period:{}});

 const purposes={office:"reception",school:"classroom",restaurant:"dining",retail:"sales_floor",factory:"production_zone",warehouse:"loading_dock"};
 const labels={office:"Reception peak",school:"Classroom peak",restaurant:"Dining-view peak",retail:"Sales-floor peak",factory:"Production-area peak",warehouse:"Loading-dock peak"};
 const hours=[{key:"2026-11-25T04:00:00Z",label:"9:00 AM",date:"2026-11-25"},{key:"2026-11-25T05:00:00Z",label:"10:00 AM",date:"2026-11-25"},{key:"2026-11-25T06:00:00Z",label:"11:00 AM",date:"2026-11-25"}];
 let empty=false;
 let warehouseRows=[],warehouseCalls=[],warehouseFailure=false;
 fixtures.wl_my_warehouse_health=p=>{warehouseCalls.push(p.p_site);if(p.p_site!==site)throw Error("Wrong warehouse scope");return warehouseRows;};
 let revision=0,draft={},approved={};
 const discovery=()=>({site_id:site,site_name:"QA Main",company:"Isolated QA Company",timezone:"Asia/Karachi",can_edit:true,context:sc(),approved,draft,revision});
 fixtures.wl_my_business_discovery=discovery;
 fixtures.wl_save_business_discovery=p=>{if(p.p_site_id!==site||p.p_expected_revision!==revision)throw Error("Invalid fixture save");revision++;if(p.p_approve){approved={answers:p.p_profile.answers,skipped:p.p_profile.skipped,approved_at:now};captured=true;draft={};}else draft=p.p_profile;return discovery();};
 fixtures.wl_restaurant_business_day=p=>({schema:"restaurant-business-day-v1",enabled:true,service_date:p.p_date||"2026-11-25",cover_scope:"represented_period",reconciliation:{ready:true},metrics:{estimated_covers:15,cover_sample_sessions:5,estimated_table_sessions:5,session_sample_size:5,average_party_size:3,party_size_sample_sessions:5,median_time_to_first_service_minutes:4,first_service_sample_sessions:3}});
 fixtures.wl_restaurant_business_period=p=>({schema:"restaurant-business-period-v1",enabled:true,days:p.p_days,summary:{reconciled_service_days:p.p_days===7?4:12,avg_estimated_covers_per_reconciled_day:15,party_size_sample_sessions:20,avg_table_sessions_per_reconciled_day:5,average_party_size:3,median_time_to_first_service_minutes:4,first_service_sample_sessions:8},daily:[]});
 fixtures.wl_restaurant_business_day_v2=p=>({...fixtures.wl_restaurant_business_day(p),schema:"restaurant-business-day-v2",calendar_contract:"business-day-v2",site_id:site,calendar_complete:true});
 fixtures.wl_restaurant_business_period_v2=p=>{
  const dates=Array.from({length:p.p_days},(_,i)=>new Date(Date.UTC(2026,10,25-p.p_days+1+i)).toISOString().slice(0,10));
  return {schema:"restaurant-business-period-v2",calendar_contract:"business-dates-v2",enabled:true,site_id:site,days:p.p_days,selected_service_days:dates.length,period:{start_service_date:dates[0],end_service_date:dates.at(-1)},daily:dates.map(service_date=>({service_date,calendar_complete:true,reconciliation_ready:true,table_sessions:5,session_sample_size:5,cover_sample_sessions:5,estimated_covers:15})),summary:{reconciled_service_days:dates.length,cover_service_days:dates.length,total_table_sessions:dates.length*5,total_estimated_covers:dates.length*15,party_size_sample_sessions:dates.length*5,avg_estimated_covers_per_qualified_day:15,avg_table_sessions_per_reconciled_day:5,average_party_size:3,median_time_to_first_service_minutes:4,first_service_sample_sessions:8}};
 };
 let share={revision:0,sharing:false,status:"disabled",contact_email:"fixture@example.invalid",previously_shared:false};
 fixtures.wl_my_crm_share_status=()=>share;
 fixtures.wl_set_my_crm_share=p=>{check(p.p_expected_revision===share.revision&&fixtures.wl_my_role==="owner","contact approval owner and revision");check(p.p_site_id===null&&p.p_approved_requirements===null,"no unapproved business context sent");share={...share,revision:share.revision+1,sharing:p.p_share,status:p.p_share?"pending":"disabled"};return share;};
 fixtures.wl_my_room_occupancy_v2=p=>({schema:"room-occupancy-v2",site_id:site,date:p.p_date||"2026-11-25",timezone:"Asia/Karachi",window:{schedule_configured:true,complete:true},hour_slots:hours,rooms:empty?[]:[{camera_id:cams[0].id,room:"Configured area",purpose:purposes[industry]||"general",hours:{[hours[0].key]:{max:0,avg:0},[hours[2].key]:{max:4,avg:2}}}],metrics:industry==="school"&&!empty?[{key:"people_entered",label:"Gate entries",total:7,confirmed_hours:2,hours:{[hours[0].key]:0,[hours[2].key]:7}},{key:"people_left",label:"Gate exits",total:3,confirmed_hours:1,hours:{[hours[2].key]:3}}]:[]});
 fixtures.wl_my_room_occupancy_period_v2=p=>({schema:"room-occupancy-period-v2",site_id:site,schedule_configured:true,days:Array.from({length:p.p_days},(_,i)=>({date:new Date(Date.UTC(2026,10,25-p.p_days+1+i)).toISOString().slice(0,10),views:empty||i%2===1?[]:[{camera_id:cams[0].id,room:"Configured area",purpose:purposes[industry]||"general",peak:i===0?0:4,confirmed_hours:2}]}))});
 fixtures.wl_my_camera_features={site_id:site,managed:false,features:[]};
 fixtures.wl_my_management_goals={schema:"management-goals-v1",site_id:site,goals:[]};
 fixtures.wl_my_goal_ticket_status={site_id:site,tickets:[]};
 fixtures.wl_my_goal_automation={site_id:site,policies:[]};
 fixtures.wl_my_site_quotes={site_id:site,quotes:[]};
 fixtures.wl_platform_site_quotes=p=>({tenant_id:p.p_tenant,site_id:p.p_site,quotes:[]});
 fixtures.wl_platform_rate_cards={cards:[]};
 fixtures.wl_platform_public_pricing={publication:null,pricing:{available:false}};
 fixtures.wl_my_saved_report_period=p=>({schema:"saved-report-period-v1",site_id:site,end_date:p.p_end||"2026-11-25",days_requested:p.p_days,saved_days:0,qualified_days:0,completed_scheduled_days:0,days:Array.from({length:p.p_days},(_,i)=>({date:new Date(Date.parse(p.p_end||"2026-11-25")-86400000*i).toISOString().slice(0,10),calendar_state:"unknown",status:"missing",report_id:null,revision:null,measurements:[]}))});
 const visitDate="2026-12-07",visitOld="2026-12-06";
 let visitRows=[],visitClosed=false;
 const visitFixture=p=>{const d=p.p_date||visitDate,isCurrent=d===visitDate;return {schema:"visit-day-v1",site_id:site,date:d,active_date:visitDate,timezone:"Asia/Karachi",calendar_state:"scheduled",calendar_phase:isCurrent?"partial":"completed",calendar_source:"approved_calendar",status:isCurrent?"provisional":visitClosed?"closed":"awaiting_close",can_register:isCurrent,can_close:!isCurrent&&!visitClosed,records:isCurrent?visitRows:[],recorded_visits:isCurrent?visitRows.length:0,open_visits:isCurrent?visitRows.filter(r=>!r.departed_at).length:0,attendance_status:"not_integrated",completeness:visitClosed?"reviewed":null,closed_at:visitClosed?now:null};};
 fixtures.wl_my_visit_day=visitFixture;
 if(process.env.WL_INTERVAL_VIEWS_ONLY==="1"){
  industry="office";let mode="missing";
  const date="2026-11-25";
  fixtures.wl_my_site_context=sc;
  fixtures.wl_my_room_occupancy_v2=p=>({schema:"room-occupancy-v2",site_id:site,date,timezone:"Asia/Karachi",window:{state:"scheduled",schedule_configured:true},hour_slots:hours,rooms:[],metrics:[],availability:{schema:"room-review-availability-v1",expected_hours:3,saved_hours:0,qualified_room_hours:0,eligible_cameras:5,generic_role_cameras:5,configured_metrics:[{key:"people_entered",label:"Entry movements"}]}});
  fixtures.wl_my_saved_interval_views=p=>{check(p.p_site===site&&p.p_date===date,"exact scoped interval read");return {schema:"saved-interval-views-v1",site_id:mode==="foreign"?"foreign":site,date,status:mode==="governed"?"governed_source_required":"available",expected_intervals:12,saved_intervals:mode==="missing"?0:2,complete_intervals:0,views:mode==="missing"||mode==="governed"?[]:[{camera_id:"77777777-7777-4777-8777-777777777777",label:"Fixture office area",peak:6,sample_average:3.5,sample_count:4,represented_intervals:2}]};};
  const url="/home/?site="+site;
  await nav(url,"No confirmed counts for this period.");await capture("interval-missing");
  mode="saved";await nav(url+"&qa=saved","Peak seen at once: 6");check(await until("Observed in 2 periods of 15 minutes."),"actual period denominator");check(await until("average in observed views: 3.5"),"sample average");check(await until("2 of 12 periods have a record. 0 were fully reviewed."),"partial coverage");check(await until("Entry movements: Not confirmed"),"directional metric remains unknown");await capture("interval-saved");
  mode="foreign";await nav(url+"&qa=foreign","Activity could not be confirmed. Refresh to try again.");check(!await ev('document.body.innerText.includes("Peak seen at once: 6")'),"foreign suppressed");await capture("interval-foreign");
  mode="governed";await nav(url+"&qa=governed","Open the approved daily report for this date.");await capture("interval-governed");
  mode="saved";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Observed in 2 periods of 15 minutes.");await capture("interval-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("INTERVAL VIEW ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_REPORT_PRIORITY_ONLY==="1"){
  industry="office";
  fixtures.wl_my_site_context=sc;
  fixtures.wl_notifications=[{id:1,kind:"health",severity:"critical",title:"Fixture urgent monitoring issue",body:"Check this location",created_at:now,read:false}];
  const date="2026-11-25",metric={key:"peak",label:"Reception peak",value:4,unit:"people in one view",denominator:2,denominator_unit:"confirmed hours"};
  let reviewed=false,strict=false;
  fixtures.wl_my_report_snapshot=p=>({report_id:report,revision:2,site_id:site,report_date:p.p_date,payload:{schema:"daily_intelligence.v4",meta:{site_id:site,date:p.p_date},review_completeness:{schema:"review-completeness-v1",status:reviewed?"reviewed":"provisional",expected_hours:11,saved_hours:strict?1:reviewed?11:0,qualified_hours:reviewed?11:0,expected_quarter_hours:44,complete_quarter_hours:reviewed?44:0,...(strict?{source_basis:"saved_interval_hours",source_available:true,saved_quarter_hours:4,other_saved_hours_excluded:1,configured_metrics:[{key:"people_entered",label:"Entry movements",status:"not_confirmed"},{key:"people_left",label:"Exit movements",status:"not_confirmed"}]}:{})},business_measurements:{schema:"business-measurements-v1",site_id:site,date:p.p_date,measurements:strict||reviewed?[metric]:[],coverage:{known:true,coverage_basis:"wall_time",coverage_ratio:1}},incidents:[],site_insights:[],coverage:{coverage_ratio:1},custom_metrics:[{label:"Unqualified count",value:999}]}});
  fixtures.wl_my_saved_report_period=p=>({schema:"saved-report-period-v1",site_id:site,end_date:date,days_requested:7,saved_days:reviewed?2:1,qualified_days:reviewed?2:0,completed_scheduled_days:7,days:Array.from({length:7},(_,i)=>({date:new Date(Date.parse(date)-86400000*i).toISOString().slice(0,10),calendar_state:"scheduled",status:i===0?(reviewed?"reviewed":"provisional"):reviewed&&i===1?"reviewed":"missing",report_id:i===0?report:reviewed&&i===1?"earlier":null,revision:i===0?2:reviewed&&i===1?1:null,measurements:reviewed&&i<2?[{...metric,value:i?2:4}]:[]}))});
  fixtures.wl_my_saved_interval_views=p=>({schema:"saved-interval-views-v1",site_id:site,date:p.p_date,status:"available",expected_intervals:12,saved_intervals:0,complete_intervals:0,views:[]});
  fixtures.wl_my_room_occupancy_v2=p=>({schema:"room-occupancy-v2",site_id:site,date:date,timezone:"Asia/Karachi",window:{state:"scheduled",schedule_configured:true},hour_slots:hours,rooms:[],metrics:[],availability:{schema:"room-review-availability-v1",expected_hours:3,saved_hours:0,qualified_room_hours:0,eligible_cameras:5,generic_role_cameras:5,configured_metrics:[{key:"people_entered",label:"People entered the office"},{key:"people_left",label:"People left the office"}]}});
  await nav("/home/?site="+site,"0 of 11 operating hours");
  check(await until("0 of 44 15-minute periods have complete reviews."),"saved quarter gap");
  check(await until("No confirmed activity for the 3 completed operating hours"),"room reason");
  check(await until("People entered the office: Not confirmed"),"configured metric not measured");
  check(await ev('(()=>{const a=document.querySelector("#management-attention"),b=document.querySelector(\'section[aria-label="What changed"]\');return !!(a&&b&&(a.compareDocumentPosition(b)&4))})()'),"urgent precedes saved brief");
  await capture("home-missing-interpretation");
  const url="/reports/?view=yesterday&date="+date+"&site="+site;
  await nav(url,"0 of 11 operating hours");
  check(await until("100% of scheduled operating time verified"),"monitoring not interpretation");
  check(await until("0 of 44 15-minute periods have complete reviews."),"report precise completeness");
  check(!await ev('document.body.innerText.includes("Unqualified count")'),"unqualified metric hidden");
  await capture("report-missing-interpretation");
  reviewed=true;
  await nav("/home/?site="+site+"&qa=reviewed","Reception peak — saved comparison");
  check(await until("4 people in one view on 2026-11-25; 2 people in one view on 2026-11-24"),"comparable saved pair");
  await capture("home-reviewed-comparison");
  reviewed=false;strict=true;
  await nav("/home/?site="+site+"&qa=strict","Results reflect the report date. Later changes are excluded.");
  check(await until("Still unconfirmed · Entry movements; Exit movements"),"Home configured gap");
  check(await until("4 of 44 15-minute periods are covered by this report."),"Home frozen quarter lineage");await capture("home-strict-hour-receipts");
  await nav(url+"&qa=strict","Results reflect the report date. Later changes are excluded.");
  check(await until("Hours excluded (1) to keep comparisons consistent."),"report mixed-source exclusion");await capture("report-strict-hour-receipts");
  strict=false;
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav("/home/?site="+site+"&qa=mobile","0 of 11 operating hours");await capture("home-mobile");
  await nav(url+"&qa=mobile","0 of 44 15-minute periods have complete reviews.");await capture("report-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("REPORT PRIORITY ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_GOAL_REPORT_ONLY==="1"){
  industry="office";let mode="below";
  fixtures.wl_my_site_context=sc;
  fixtures.wl_my_report_snapshot=p=>({report_id:report,site_id:site,report_date:p.p_date,payload:{schema:"daily_intelligence.v4",meta:{site_id:site,date:p.p_date},business_measurements:{schema:"business-measurements-v1",site_id:site,date:p.p_date,measurements:[],coverage:{known:false}},management_goals:{schema:"management-goal-report-v1",site_id:mode==="foreign"?"foreign":site,date:p.p_date,status:"saved",goals:[{metric:"register_closed_days",revision:1,target:7,period_days:7,actual:mode==="collecting"?null:mode==="met"?7:0,observed_days:mode==="collecting"?2:7,period_end:p.p_date,status:mode==="collecting"?"collecting":mode==="met"?"met":"below_target"}]}}});
  const url="/reports/?view=yesterday&date=2026-11-25&site="+site;
  await nav(url,"Register closure target: 0 of 7 target days");await capture("goal-report-below");
  mode="met";await nav(url+"&qa=met","Register closure target: 7 of 7 target days");await capture("goal-report-met");
  mode="collecting";await nav(url+"&qa=collecting","Collecting (2 of 7 scheduled days)");check(!await ev('document.body.innerText.includes("0 of 7 target days")'),"unmeasured goal not zero");await capture("goal-report-collecting");
  mode="foreign";await nav(url+"&qa=foreign","Management goal results are not confirmed");check(!await ev('document.body.innerText.includes("0 of 7 target days")'),"foreign scope denied");await capture("goal-report-foreign");
  mode="below";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Register closure target: 0 of 7 target days");await capture("goal-report-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("GOAL REPORT ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_VISIT_REPORT_ONLY==="1"){
  industry="office";let status="reviewed";
  fixtures.wl_my_site_context=sc;
  fixtures.wl_my_report_snapshot=p=>({report_id:report,site_id:site,report_date:p.p_date,payload:{schema:"daily_intelligence.v4",meta:{site_id:site,date:p.p_date},business_measurements:{schema:"business-measurements-v1",site_id:site,date:p.p_date,measurements:[],coverage:{known:false}},visit_register:{schema:"visit-register-report-v1",site_id:status==="foreign"?"foreign":site,date:p.p_date,status:status==="foreign"?"reviewed":status,recorded_visits:status==="incomplete"?1:0,open_visits:status==="incomplete"?1:0,categories:{visitor:0,temporary_worker:0,contractor:status==="incomplete"?1:0,recruitment:0,other:0}}}});
  const url="/reports/?view=yesterday&date=2026-11-25&site="+site;
  await nav(url,"Reception visit register");check(await until("Recorded visits: 0"),"reviewed zero retained");await capture("visit-report-reviewed");
  status="incomplete";await nav(url+"&qa=incomplete","Incomplete register; recorded entries only");check(await until("Contractor: 1"),"recorded category");await capture("visit-report-incomplete");
  status="not_confirmed";await nav(url+"&qa=unknown","Visit counts are unknown.");check(!await ev('document.body.innerText.includes("Recorded visits: 0")'),"unknown not zero");await capture("visit-report-unknown");
  status="foreign";await nav(url+"&qa=foreign","Visit counts are unknown.");check(!await ev('document.body.innerText.includes("Recorded visits: 0")'),"foreign summary rejected");await capture("visit-report-foreign");
  status="reviewed";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Recorded visits: 0");await capture("visit-report-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("VISIT REPORT ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_SAVED_PERIOD_ONLY==="1"){
  industry="office";let foreign=false;
  fixtures.wl_my_site_context=sc;
  fixtures.wl_my_saved_report_period=p=>{check(p.p_site===site&&[7,30].includes(p.p_days)&&p.p_end===null,"exact saved-period request");return {schema:"saved-report-period-v1",site_id:foreign?"foreign":site,end_date:"2026-11-25",days_requested:p.p_days,saved_days:1,qualified_days:1,completed_scheduled_days:5,days:Array.from({length:p.p_days},(_,i)=>({date:new Date(Date.UTC(2026,10,25-i)).toISOString().slice(0,10),calendar_state:"scheduled",status:i?"missing":"provisional",report_id:i?null:report,revision:i?null:1,measurements:i?[]:[{key:"peak",label:"Saved period peak",value:0,unit:"people in one view",denominator:2,denominator_unit:"qualified observations"}]}))};};
  const url="/reports/?view=week&site="+site;
  await nav(url,"Saved daily report comparison");await click("Compare saved reports");check(await until("1 of 7 dates have saved reports"),"weekly date count");check(await until("Saved period peak"),"exact daily value displayed");check(await until("0 people in one view"),"qualified zero");await capture("saved-week");
  await ev('(()=>{const s=[...document.querySelectorAll("select")].find(s=>s.textContent.includes("2026-11-24"));s.value="2026-11-24";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()');check(await until("No qualified measurements for this date."),"missing date remains unknown");await capture("saved-missing");
  await nav("/reports/?view=monthly&site="+site,"Saved daily report comparison");await click("Compare saved reports");check(await until("1 of 30 dates have saved reports"),"monthly exact date count");await capture("saved-month");
  const printUrl=await ev('Array.from(document.querySelectorAll("a")).find(x=>x.textContent.includes("Open printable report"))?.href');
  check(typeof printUrl==="string"&&printUrl.startsWith("blob:"),"printable report uses locally generated document");
  const printable=await ev('fetch('+JSON.stringify(printUrl)+').then(r=>r.text())');
  check(printable.includes("1 of 30 dates have saved reports")&&printable.includes("Saved period peak")&&printable.includes("0 people in one view")&&printable.includes("2 qualified observations")&&printable.split("No qualified measurements for this date.").length===30,"print export contains exact monthly values and every missing date");
  await writeFile(join(dir,"saved-period-month.html"),printable);
  foreign=true;await click("Refresh saved reports");check(await until("Saved report comparison is unavailable."),"foreign scope rejected");check(!await ev('document.body.innerText.includes("Saved period peak")'),"stale saved figures removed");await capture("saved-scope-denied");
  foreign=false;await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Saved daily report comparison");await click("Compare saved reports");check(await until("1 of 7 dates have saved reports"),"mobile comparison");await capture("saved-period-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await send("Emulation.clearDeviceMetricsOverride");
  const printHtml=await readFile(join(dir,"saved-period-month.html"),"utf8");
  await send("Page.navigate",{url:"data:text/html;base64,"+Buffer.from(printHtml).toString("base64")});
  check(await until("WatchLog | Saved daily report comparison"),"print document renders independently");
  const pdf=Buffer.from((await send("Page.printToPDF",{preferCSSPageSize:true,printBackground:true})).data,"base64");
  check(pdf.subarray(0,4).toString()==="%PDF"&&pdf.length>1000,"actual browser PDF bytes");
  await writeFile(join(dir,"saved-period-month.pdf"),pdf);
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests,pdfBytes:pdf.length},null,2));console.log("SAVED PERIOD ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_REPORT_TRUTH_ONLY==="1"){
  industry="office";let malformed=false,contradiction=false;
  fixtures.wl_my_site_context=sc;
  fixtures.wl_my_report_snapshot=p=>({report_id:report,site_id:site,report_date:p.p_date,payload:{schema:"daily_intelligence.v4",meta:{site_id:site,date:p.p_date},wl36_source:{status:"provisional"},review_completeness:{schema:"review-completeness-v1",status:"provisional"},business_measurements:{schema:"business-measurements-v1",site_id:malformed?"foreign":site,date:p.p_date,measurements:[{key:"peak",label:"Peak people seen at once - Reception",value:0,unit:"people in one view",denominator:2,denominator_unit:"qualified observations"}],coverage:{known:false,coverage_ratio:null}},coverage:{coverage_ratio:null},incidents:[{title:"Recorded concern",body:"Door obstruction observed",severity:"warning"}],site_insights:[{title:"Saved operating observation",body:"Reception activity observed"}],...(contradiction?{attention:{incidents_total:0}}:{})}});
  const url="/reports/?view=yesterday&date=2026-11-25&site="+site;
  await nav(url,"Incident total not verified.");
  check(await until("Door obstruction observed"),"saved concern text");
  check(await until("Reception activity observed"),"saved observation text");
  check(await until("0 people in one view"),"qualified zero retained");
  check(await until("Coverage not verified"),"unknown coverage retained");
  check(!await ev('document.body.innerText.includes("No concern recorded")'),"no false clear state");
  await capture("report-unknown-incidents");
  contradiction=true;await nav(url+"&qa=contradiction","Incident total and recorded concerns differ.");await capture("report-conflicting-count");
  malformed=true;await nav(url+"&qa=scope","Saved report measurements could not be verified.");
  check(!await ev('document.body.innerText.includes("Peak people seen at once - Reception")||document.body.innerText.includes("Door obstruction observed")'),"invalid report scope does not expose saved contents or substitute source");
  await capture("report-invalid-scope");
  malformed=false;contradiction=false;await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav(url+"&qa=mobile","Incident total not verified.");await capture("report-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("REPORT TRUTH ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_RATES_ONLY==="1"){
  let cards=[],proposals=[],writes=0;
  const id="77777777-7777-4777-8777-777777777777",qid="88888888-8888-4888-8888-888888888888",camera={...cams[0],channel:"1",configured:true,analytics_enabled:true};
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  fixtures.wl_platform_rate_cards=()=>({cards});
  fixtures.wl_platform_save_rate_card=p=>{check(p.p_card===null&&p.p_expected_revision===0&&p.p_name==="QA approved rates"&&p.p_base===123000&&p.p_rates.visitor_flow===25000&&p.p_active===true,"approved rate card payload");writes++;const c={id,revision:1,name:p.p_name,active:true,currency:"PKR",base_rate_minor:p.p_base,feature_rates:p.p_rates};cards=[c];return c;};
  fixtures.wl_platform_camera_features={tenant_id:tenant,site_id:site,managed:false,cameras:[camera],features:[],unreconciled:[]};
  fixtures.wl_platform_site_quotes=p=>({tenant_id:p.p_tenant,site_id:p.p_site,quotes:proposals});
  fixtures.wl_platform_offer_rate_card_quote=p=>{check(p.p_tenant===tenant&&p.p_site===site&&p.p_card===id&&p.p_revision===1&&p.p_cameras[0]===camera.id&&p.p_selection[0].feature_key==="visitor_flow"&&!Object.hasOwn(p,"p_base")&&!Object.hasOwn(p.p_selection[0],"rate_minor"),"server-priced quote contains no caller rates");writes++;const q={id:qid,site_id:site,camera_ids:[camera.id],camera_labels:{[camera.id]:"Reception"},features:[{...p.p_selection[0],rate_minor:25000}],base_rate_minor:123000,monthly_minor:148000,currency:"PKR",state:"offered",expires_at:p.p_expires,created_at:now,rate_card_id:id,rate_card_revision:1};proposals=[q];return q;};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  await nav("/admin/billing/#rate-cards","No approved rate cards yet.");
  await click("New rate card");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Create approved rate card"));const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;const name=f.querySelector("input:not([type])");setter.call(name,"QA approved rates");name.dispatchEvent(new Event("input",{bubbles:true}));const rate=f.querySelector("input[type=number]");setter.call(rate,"1230");rate.dispatchEvent(new Event("input",{bubbles:true}));[...f.querySelectorAll("label")].find(l=>l.textContent.trim()==="Visitor flow").querySelector("input").click();return true})()');
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Create approved rate card"));const rate=f.querySelectorAll("input[type=number]")[1];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(rate,"250");rate.dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA pricing approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Save approved revision");check(await until("Approved rate card revision saved."),"rate card save receipt");await capture("rate-card-created");
  let published=null;
  fixtures.wl_platform_public_pricing=()=>published||{publication:null,pricing:{available:false}};
  fixtures.wl_platform_publish_pricing=p=>{
   if(p.p_card===null){check(p.p_expected_card===id&&p.p_expected_revision===1,"withdrawal revision fence");published=null;}
   else{check(p.p_card===id&&p.p_revision===1&&p.p_expected_card===null&&p.p_expected_revision===null&&p.p_label==="Public QA rates","explicit public revision payload");published={publication:{card_id:id,card_revision:1},pricing:{available:true,label:p.p_label,revision:1}};}
   writes++;return published||{publication:null,pricing:{available:false}};
  };
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Approved active rate card"));const s=f.querySelector("select");s.value="'+id+'";s.dispatchEvent(new Event("change",{bubbles:true}));const i=f.querySelector("input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,"Public QA rates");i.dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA publication approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Publish approved revision");check(await until("Approved revision published."),"publication receipt");await capture("public-rate-published");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Approved active rate card"));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA withdrawal approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Withdraw public pricing");check(await until("Public pricing withdrawn."),"withdrawal receipt");await capture("public-rate-withdrawn");

  fixtures.wl_platform_me={role:"platform_support",email:"fixture@example.invalid"};
  await nav("/admin/billing/?qa=readonly#rate-cards","Only a Platform Owner can create or change approved pricing.");check(await until("QA approved rates"),"support sees approved rates");check(!await ev('document.body.innerText.includes("New rate card")||document.body.innerText.includes("Publish approved revision")'),"support cannot create or publish rate cards");await capture("rate-card-support");
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","Publish approved service scope");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Publish approved service scope"));const s=f.querySelector("select");s.value="'+id+'";s.dispatchEvent(new Event("change",{bubbles:true}));f.querySelector("input[type=checkbox]").click();return true})()');
  await click("Add camera feature");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Publish approved service scope"));const s=[...f.querySelectorAll("select")].find(s=>[...s.options].some(o=>o.value==="visitor_flow"));if([...s.options].some(o=>o.value==="occupancy"))throw Error("Unpriced feature shown");s.value="visitor_flow";s.dispatchEvent(new Event("change",{bubbles:true}));const d=f.querySelector("input[type=datetime-local]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(d,"2026-12-20T12:00");d.dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA commercial approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  check(await until("Monthly estimate: PKR 1,480.00"),"exact approved rate preview");await capture("rate-card-quote-draft");
  await click("Publish proposal");check(await until("Approved rate card revision 1."),"rate lineage receipt");check(writes===4,"only explicit rate, publication and proposal writes");await capture("rate-card-quote-published");
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav("/admin/billing/#rate-cards","QA approved rates");await capture("rate-card-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("RATE CARD ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_RENEWAL_ONLY==="1"||process.env.WL_ADVANCE_RENEWAL_ONLY==="1"||process.env.WL_CHANGED_SCOPE_ONLY==="1"){
  const advance=process.env.WL_ADVANCE_RENEWAL_ONLY==="1",changed=process.env.WL_CHANGED_SCOPE_ONLY==="1",formTitle=changed?"Authorize changed scope":advance?"Authorize advance renewal":"Authorize expired renewal",buttonLabel=changed?"Reconcile changed scope":advance?"Reconcile advance renewal":"Reconcile expired renewal";
  fixtures.wl_my_business_calendar={schema:"business-calendar-v1",site_id:site,timezone:"Asia/Karachi",local_date:"2026-12-08",can_edit:true,revision:0,weekly:{},exceptions:{}};
  const prior="77777777-7777-4777-8777-777777777777",id="88888888-8888-4888-8888-888888888888",camera={...cams[0],channel:"1",configured:true,analytics_enabled:true};
  const quote={id,site_id:site,camera_ids:[camera.id],camera_labels:{[camera.id]:"Reception"},features:[{camera_id:camera.id,feature_key:"visitor_flow",rate_minor:25000}],base_rate_minor:123000,monthly_minor:148000,currency:"PKR",state:"accepted",expires_at:"2026-12-20T00:00:00Z",created_at:now};
  let proposals=[quote,{...quote,id:prior,features:changed?[{camera_id:camera.id,feature_key:"vehicle_flow",rate_minor:25000}]:quote.features,fulfillment:{quote_id:prior,site_id:site,state:advance?"authorized":"expired",starts_at:advance?"2026-11-09T00:00:00Z":"2026-10-01T00:00:00Z",ends_at:advance?"2026-12-09T00:00:00Z":"2026-11-01T00:00:00Z",renewal_of:null,separate_period:false}}],writes=0;
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  fixtures.wl_platform_camera_features={tenant_id:tenant,site_id:site,managed:true,cameras:[camera],features:[],unreconciled:[]};
  fixtures.wl_platform_site_quotes=p=>({tenant_id:p.p_tenant,site_id:p.p_site,quotes:proposals});
  fixtures.wl_my_site_quotes=p=>({site_id:p.p_site,quotes:proposals});
  fixtures.wl_platform_commercial={billing_profile:{currency:"PKR"},contracts:[{id:101,contract_number:"WLC-QA",title:"QA agreement",status:"signed",currency:"PKR",signed_at:now,starts_on:"2026-12-01",ends_on:"2027-02-01",value_minor:148000}],invoices:[{id:102,invoice_number:"WL-QA",status:"paid",currency:"PKR",paid_at:now,subtotal_minor:148000,total_minor:148000}],payments:[{id:103,invoice_id:102,currency:"PKR",reference:"QA settlement",amount_minor:148000}],support_notes:[]};
  fixtures[changed?"wl_platform_reconcile_changed_quote":"wl_platform_renew_site_quote"]=p=>{check(p.p_tenant===tenant&&p.p_site===site&&p.p_quote===id&&p.p_previous===prior&&p.p_contract==="101"&&p.p_invoice==="102"&&p.p_payment==="103"&&p.p_start===(advance?"2026-12-09":"2026-12-08")&&p.p_ref==="QA approved agreement","exact explicit renewal request");writes++;const f={quote_id:id,site_id:site,state:advance?"scheduled":"authorized",renewal_of:prior,scope_changed:changed,starts_at:advance?"2026-12-09T00:00:00Z":now,ends_at:advance?"2027-01-09T00:00:00Z":"2027-01-08T00:00:00Z"};proposals=proposals.map(q=>q.id===id?{...q,fulfillment:f}:q);return f;};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  const url="/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features";
  await nav(url,buttonLabel);await click(buttonLabel);check(await until(formTitle),"explicit renewal form");await capture("renewal-owner-form");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes('+JSON.stringify(formTitle)+'));const sels=f.querySelectorAll("select");sels[1].value="101";sels[1].dispatchEvent(new Event("change",{bubbles:true}));sels[2].value="102";sels[2].dispatchEvent(new Event("change",{bubbles:true}));return true})()');
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes('+JSON.stringify(formTitle)+'));const s=f.querySelectorAll("select")[3];s.value="103";s.dispatchEvent(new Event("change",{bubbles:true}));const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;const d=f.querySelector("input[type=date]");setter.call(d,'+JSON.stringify(advance?'2026-12-09':'2026-12-08')+');d.dispatchEvent(new Event("input",{bubbles:true}));const r=f.querySelector("input:not([type=date])");setter.call(r,"QA approved agreement");r.dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA technical approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click(changed?"Authorize changed features":"Authorize renewed features");check(await until(changed?"Changed-scope authorization recorded.":"Renewed feature authorization recorded."),"renewal receipt");check(writes===1,"only explicit renewal write");await capture("renewal-authorized");
  fixtures.wl_platform_me={role:"platform_support",email:"fixture@example.invalid"};await nav(url+"&qa=support",changed?"Changed features authorized":advance?"Feature authorization scheduled":"Renewed features authorized");check(!await ev('document.body.innerText.includes("Reconcile expired renewal")||document.body.innerText.includes("Reconcile advance renewal")||document.body.innerText.includes("Reconcile changed scope")||document.body.innerText.includes("Authorize renewed features")'),"support cannot authorize");await capture("renewal-support");
  delete fixtures.wl_platform_me;fixtures.wl_my_role="owner";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav("/settings/?site="+site,changed?"Changed features authorized":advance?"Feature authorization scheduled":"Renewed features authorized");await capture("renewal-customer-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("RENEWAL ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_QUOTES_ONLY==="1"){
  let proposals=[],writes=0;
  const id="77777777-7777-4777-8777-777777777777",camera={...cams[0],channel:"1",configured:true,analytics_enabled:true};
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  fixtures.wl_platform_camera_features={tenant_id:tenant,site_id:site,managed:false,cameras:[camera],features:[],unreconciled:[]};
  fixtures.wl_platform_site_quotes=p=>({tenant_id:p.p_tenant,site_id:p.p_site,quotes:proposals});
  fixtures.wl_my_site_quotes=p=>({site_id:p.p_site,quotes:proposals});
  fixtures.wl_my_business_calendar={schema:"business-calendar-v1",site_id:site,timezone:"Asia/Karachi",local_date:"2026-12-07",can_edit:true,revision:0,weekly:{},exceptions:{}};
  fixtures.wl_platform_offer_site_quote=p=>{check(p.p_tenant===tenant&&p.p_site===site&&p.p_cameras.length===1&&p.p_cameras[0]===camera.id&&p.p_base===123000&&p.p_features.length===1&&p.p_features[0].rate_minor===25000&&p.p_features[0].feature_key==="visitor_flow","scoped exact quote publication");writes++;const q={id,site_id:site,camera_ids:[camera.id],camera_labels:{[camera.id]:"Reception"},features:p.p_features,base_rate_minor:p.p_base,monthly_minor:148000,currency:"PKR",state:"offered",expires_at:p.p_expires,created_at:now};proposals=[q];return q;};
  fixtures.wl_my_accept_site_quote=p=>{check(p.p_site===site&&p.p_quote===id&&fixtures.wl_my_role==="owner","scoped owner acknowledgment");writes++;proposals=[{...proposals[0],state:"accepted",resolved_at:now}];return proposals[0];};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","Publish approved service scope");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Publish approved service scope"));f.querySelector("input[type=checkbox]").click();const n=f.querySelector("input[type=number]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(n,"1230");n.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Add camera feature");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Publish approved service scope"));const sel=[...f.querySelectorAll("select")].find(s=>[...s.options].some(o=>o.value==="visitor_flow"));sel.value="visitor_flow";sel.dispatchEvent(new Event("change",{bubbles:true}));const fields=[...f.querySelectorAll("input[type=number]")];const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;setter.call(fields[1],"250");fields[1].dispatchEvent(new Event("input",{bubbles:true}));const d=f.querySelector("input[type=datetime-local]");setter.call(d,"2026-12-20T12:00");d.dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA approved price");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Publish proposal");check(await until("Proposal published for review."),"offer receipt");check(await until("PKR 1,480.00"),"exact monthly total");await capture("quote-admin-offered");
  fixtures.wl_platform_me={role:"platform_support",email:"fixture@example.invalid"};
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","PKR 1,480.00");
  check(!await ev('document.body.innerText.includes("Publish approved service scope")'),"support cannot publish");await capture("quote-support-readonly");
  delete fixtures.wl_platform_me;fixtures.wl_my_role="admin";
  await nav("/settings/?site="+site,"PKR 1,480.00");
  check(!await ev('document.body.innerText.includes("Acknowledge proposal")'),"customer administrator cannot acknowledge");await capture("quote-customer-admin");
  fixtures.wl_my_role="owner";
  await nav("/settings/?site="+site,"Acknowledge proposal");await click("Acknowledge proposal");check(await until("Proposal acknowledged. Payment and activation are separate."),"owner acknowledgment receipt");check(writes===2,"only explicit proposal writes");await capture("quote-owner-accepted");
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  fixtures.wl_platform_commercial={billing_profile:{currency:"PKR"},contracts:[{id:101,contract_number:"WLC-QA",title:"QA agreement",status:"signed",currency:"PKR",signed_at:now,starts_on:"2026-12-01",ends_on:"2027-02-01",value_minor:148000}],invoices:[{id:102,invoice_number:"WL-QA",status:"paid",currency:"PKR",paid_at:now,subtotal_minor:148000,total_minor:148000}],payments:[{id:103,invoice_id:102,currency:"PKR",reference:"QA settlement",amount_minor:148000}],support_notes:[]};
  fixtures.wl_platform_fulfill_site_quote=p=>{check(p.p_tenant===tenant&&p.p_site===site&&p.p_quote===id&&p.p_contract==="101"&&p.p_invoice==="102"&&p.p_payment==="103"&&p.p_start==="2026-12-07"&&p.p_ref==="QA approved agreement","scoped fulfillment evidence");writes++;const f={quote_id:id,site_id:site,state:"authorized",starts_at:now,ends_at:"2027-01-07T00:00:00Z"};proposals=[{...proposals[0],fulfillment:f}];return f;};
  fixtures.wl_platform_cancel_site_fulfillment=p=>{check(p.p_tenant===tenant&&p.p_site===site&&p.p_quote===id&&p.p_reason==="QA cancellation","scoped cancellation");writes++;const f={...proposals[0].fulfillment,state:"cancelled"};proposals=[{...proposals[0],fulfillment:f}];return f;};
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","Reconcile and authorize");
  await click("Reconcile and authorize");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Authorize first paid period"));const sels=f.querySelectorAll("select");sels[0].value="101";sels[0].dispatchEvent(new Event("change",{bubbles:true}));sels[1].value="102";sels[1].dispatchEvent(new Event("change",{bubbles:true}));return true})()');
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Authorize first paid period"));const s=f.querySelectorAll("select")[2];s.value="103";s.dispatchEvent(new Event("change",{bubbles:true}));const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;const d=f.querySelector("input[type=date]");setter.call(d,"2026-12-07");d.dispatchEvent(new Event("input",{bubbles:true}));const r=f.querySelector("input:not([type=date])");setter.call(r,"QA approved agreement");r.dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA technical approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Authorize quoted features");check(await until("First-period feature authorization recorded."),"fulfillment receipt");await capture("quote-authorized");
  delete fixtures.wl_platform_me;
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav("/settings/?site="+site,"First-period features authorized");await capture("quote-mobile");
  await send("Emulation.clearDeviceMetricsOverride");
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","Cancel feature authorization");
  await ev('window.prompt=()=>"QA cancellation"');
  await click("Cancel feature authorization");check(await until("Proposal feature authorization cancelled."),"cancellation receipt");check(writes===4,"only explicit commercial writes");await capture("quote-cancelled");
  check(runtimeErrors.length===0,"no runtime exceptions");
  check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));
  check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("QUOTE ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_GOALS_ONLY==="1"){
  let goals=[],writes=0;
  const baseGoal={id:"77777777-7777-4777-8777-777777777777",metric:"register_closed_days",period_days:7,target:7,responsibility:"owner",starts_on:"2026-12-08",active:true,revision:1,status:"collecting",actual:null,observed_days:0,source:"operator_visit_register"};
  fixtures.wl_my_management_goals=p=>({schema:"management-goals-v1",site_id:p.p_site,goals});
  fixtures.wl_save_management_goal=p=>{check(p.p_site===site&&p.p_metric==="register_closed_days"&&p.p_expected_revision===0&&p.p_period===7&&p.p_target===7&&p.p_reason==="QA approval","scoped goal save");writes++;goals=[baseGoal];return {schema:"management-goals-v1",site_id:site,goals};};
  await nav("/home/?site="+site,"Management goals");
  check(await until("No measurable goals configured yet."),"verified empty state");
  await capture("goals-empty");
  await click("Add management goal");
  await ev('(()=>{const t=[...document.querySelectorAll("textarea")].find(t=>t.closest("#management-goals"));const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;setter.call(t,"QA approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Save goal");
  check(await until("Goal saved."),"goal saved");
  check(writes===1,"single scoped save");
  check(await until("Not measured"),"incomplete period never shown as zero");
  fixtures.wl_my_goal_automation={site_id:site,policies:[{goal_id:baseGoal.id,revision:0,grace_minutes:60,enabled:false,current:false}]};
  await click("Refresh goals");
  check(await until("Automatic review off"),"default automation off");
  await ev("window.confirm=()=>true");
  let autoWrites=0;
  fixtures.wl_set_goal_automation=p=>{check(p.p_site===site&&p.p_goal===baseGoal.id&&p.p_goal_revision===1&&p.p_expected_revision===autoWrites&&p.p_enabled===(autoWrites===0)&&p.p_grace===60&&p.p_reason==="QA automation approval","scoped automation policy save");autoWrites++;const result={site_id:site,policies:[{goal_id:baseGoal.id,revision:autoWrites,grace_minutes:60,enabled:p.p_enabled,current:p.p_enabled}]};fixtures.wl_my_goal_automation=result;return result;};
  for(const enabled of [true,false]){
   await click("Automatic review settings");
   await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Automatic service review:"));f.querySelector("input[type=checkbox]").click();const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"QA automation approval");t.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
   await click("Save automatic review");
   check(await until(enabled?"Automatic review authorization saved.":"Automatic review disabled."),"automation policy receipt");
   check(await until(enabled?"Automatic review authorized":"Automatic review off"),"automation policy status");
  }
  check(autoWrites===2,"explicit approval and disable only");

  await capture("goals-collecting");
  goals=[{...baseGoal,status:"below_target",actual:3,observed_days:7,period_start:"2026-12-08",period_end:"2026-12-14"}];
  await click("Refresh goals");
  check(await until("Below target"),"verified exception visible");
  check(await until("3 of 7 completed business days"),"verified numerator and denominator");
  check(await until("Review register"),"exception has a review action");
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  await ev("window.confirm=()=>true");
  fixtures.wl_my_goal_ticket=p=>{check(p.p_site===site&&p.p_goal===baseGoal.id&&p.p_revision===1&&p.p_period_end==="2026-12-14","verified goal ticket request");return {site_id:site,goal_id:baseGoal.id,ticket_id:"12345",created:true,state:"created"};};
  await click("Request service review");
  check(await until("Service review requested. Ticket 12345."),"ticket receipt shown");
  check(!await ev('([...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Request service review"))'),"duplicate action suppressed");
  fixtures.wl_my_goal_ticket_status={site_id:site,tickets:[{goal_id:baseGoal.id,ticket_id:"12345",period_end:"2026-12-14",revision:1,state:"open"}]};
  await capture("goals-exception");
  check(await ev('(()=>{const a=document.querySelector("#management-attention"),g=document.querySelector("#management-goals");return !!(a&&g&&(a.compareDocumentPosition(g)&4))})()'),"attention precedes goals");
  fixtures.wl_my_management_goals=()=>({schema:"management-goals-v1",site_id:"foreign",goals});
  await click("Refresh goals");check(await until("Goal information could not be confirmed."),"foreign response rejected");
  check(!(await ev("document.body.innerText")).includes("3 of 7 completed business days"),"no stale results retained");
  await capture("goals-invalid-scope");
  fixtures.wl_my_role="viewer";await nav("/home/?site="+site,"Reception peak");
  await wait(400);check(!await ev('!!document.querySelector("#management-goals")'),"viewer cannot access register goals");
  await capture("goals-viewer");
  fixtures.wl_my_role="owner";fixtures.wl_my_management_goals={schema:"management-goals-v1",site_id:site,goals};
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav("/home/?site="+site,"Below target");await capture("goals-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");
  check(unexpectedRequests.length===0,"all RPCs configured");
  check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("GOALS ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_PERIOD_DELIVERY_ONLY==="1"){
  fixtures.wl_recipients=()=>[{id:"fixture-wa",site_id:site,name:"Management",channel:"whatsapp",enabled:true},{id:"fixture-email",site_id:null,name:"Account team",channel:"email",enabled:true}];
  fixtures.wl_my_delivery_history_v2=p=>({schema:"delivery-history-v2",site_id:p.p_site_id,timezone:"Asia/Karachi",items:[]});
  let preferences=[],writes=0;
  fixtures.wl_my_period_delivery=p=>({schema:"period-delivery-v1",site_id:p.p_site,can_edit:fixtures.wl_my_role==="owner",preferences,history:[]});
  fixtures.wl_set_period_delivery=p=>{check(p.p_site===site&&p.p_recipient==="fixture-wa"&&p.p_cadence==="weekly"&&p.p_expected===writes&&p.p_enabled===(writes===0),"exact scoped period preference");writes++;preferences=[{recipient_id:"fixture-wa",cadence:"weekly",enabled:p.p_enabled,revision:writes}];return fixtures.wl_my_period_delivery(p);};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  const url="/reports/delivery/?site="+site;
  fixtures.wl_my_role="owner";
  await nav(url,"Weekly and monthly saved-report delivery");
  check(await until("Weekly: Not enabled"),"default disabled");await capture("period-delivery-disabled");
  await click("Approve weekly delivery");check(await until("Period delivery preference recorded."),"approval receipt");check(await until("Weekly: Approved"),"approved setting");await capture("period-delivery-approved");
  await click("Disable weekly delivery");check(await until("Weekly: Not enabled"),"disabled setting");check(writes===2,"only explicit preference writes");
  fixtures.wl_my_role="admin";await nav(url+"&qa=admin","Weekly and monthly saved-report delivery");check(!await ev('document.body.innerText.includes("Approve weekly delivery")'),"admin read only");await capture("period-delivery-admin");
  fixtures.wl_my_role="owner";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Weekly and monthly saved-report delivery");await capture("period-delivery-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("PERIOD DELIVERY ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_WAREHOUSE_RECORD_ONLY==="1"){
  const date="2026-12-07",id="77777777-7777-4777-8777-777777777777";
  let mode="normal",reads=0;
  fixtures.wl_my_warehouse_record_day=p=>{check(p.p_site===site&&p.p_date===date,"exact warehouse date scope");reads++;return {schema:"warehouse-record-day-v1",site_id:site,date,status:mode==="limit"?"limit_exceeded":"stored_records_only",source_window_completeness:"unknown",window_start:date+"T08:00:00Z",window_end:date+"T18:00:00Z",sources:mode==="limit"?[]:[{id,enabled:true,state:"recorded",record_count:2,kinds:{stock_movement:0,goods_received:1,dispatch:1,loading_schedule:0,inventory_adjustment:0,transaction:0,order_status:0,exception:0}},{id:"88888888-8888-4888-8888-888888888888",enabled:false,state:"no_records",record_count:null,kinds:null}]};};
  fixtures.wl_my_business_calendar={schema:"business-calendar-v1",site_id:site,timezone:"Asia/Karachi",local_date:"2026-12-08",can_edit:true,revision:0,weekly:{},exceptions:{}};
  fixtures.wl_my_site_quotes={site_id:site,quotes:[]};
  const url="/settings/?site="+site;
  async function openWarehouse(){await click("Inspect warehouse records");await ev('(()=>{const e=[...document.querySelectorAll("input[type=date]")].find(x=>x.closest("label")?.textContent.includes("Warehouse business date"));Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"2026-12-07");e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');}
  fixtures.wl_my_role="owner";await nav(url,"Inspect warehouse records");await openWarehouse();check(await until("Latest stored record revisions in this window: 2"),"exact stored count");check(await until("No stored records for this window; business activity unknown."),"empty not zero");await capture("warehouse-record-owner");
  mode="limit";await click("Refresh warehouse records");check(await until("Record limit exceeded; no partial count shown."),"bounded fail closed");await capture("warehouse-record-limit");
  mode="normal";fixtures.wl_my_role="admin";await nav(url+"&qa=admin","Inspect warehouse records");await openWarehouse();check(await until("Goods received records: 1"),"admin scoped count");await capture("warehouse-record-admin");
  fixtures.wl_my_role="viewer";await nav(url+"&qa=viewer","Account and sites");check(!await ev('document.body.innerText.includes("Inspect warehouse records")'),"viewer denied");
  fixtures.wl_my_role="owner";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Inspect warehouse records");await openWarehouse();check(await until("Dispatch records: 1"),"mobile count");await capture("warehouse-record-mobile");check(reads===4,"only explicit scoped reads");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("WAREHOUSE RECORD ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_ASSOCIATION_PILOT_ONLY==="1"){
  const inventory=Array.from({length:8},(_,i)=>({id:"77777777-7777-4777-8777-77777777777"+i,name:"Pilot view "+(i+1),purpose:["common_area","waste_collection","access_road"][i%3],configured:true}));
  const ref="88888888-8888-4888-8888-888888888888";let revision=0,mapping={},checks={},writes=0,drift=false;
  const state=()=>({schema:"association-pilot-v1",site_id:site,applicable:true,can_edit:fixtures.wl_my_role==="owner",inventory:drift?inventory.slice(1):inventory,revision,mapping,checks,evidence_ref:revision?ref:null,status:drift?"mapping_changed":revision?"preparation_incomplete":"not_prepared",activation:"not_performed"});
  fixtures.wl_my_association_pilot=state;
  fixtures.wl_save_association_pilot=p=>{check(p.p_site===site&&p.p_expected===0&&Object.keys(p.p_mapping).length===8&&p.p_ref===ref&&Object.keys(p.p_checks).length===6&&p.p_checks.permission===true&&p.p_checks.field_acceptance===false,"exact scoped pilot preparation");revision++;writes++;mapping=p.p_mapping;checks=p.p_checks;return state();};
  fixtures.wl_my_business_calendar={schema:"business-calendar-v1",site_id:site,timezone:"Asia/Karachi",local_date:"2026-12-08",can_edit:true,revision:0,weekly:{},exceptions:{}};
  fixtures.wl_my_site_quotes={site_id:site,quotes:[]};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  const url="/settings/?site="+site;
  fixtures.wl_my_role="owner";await nav(url,"Prepare association pilot");await click("Prepare association pilot");check(await until("Not prepared"),"default unprepared");await capture("association-unprepared");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Eight-camera scope"));const cb=f.querySelectorAll("input[type=checkbox]");for(let i=0;i<8;i++)cb[i].click();cb[8].click();const r=f.querySelector("input:not([type=checkbox])");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(r,'+JSON.stringify(ref)+');r.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Save pilot preparation");check(await until("Pilot preparation revision recorded."),"saved revision");check(await until("Preparation incomplete"),"not falsely ready");await capture("association-saved");
  fixtures.wl_my_role="admin";await nav(url+"&qa=admin","Prepare association pilot");await click("Prepare association pilot");check(await until("Preparation incomplete"),"admin scoped read");check(!await ev('document.body.innerText.includes("Save pilot preparation")'),"admin read only");await capture("association-admin");
  fixtures.wl_my_role="viewer";await nav(url+"&qa=viewer","Account and sites");check(!await ev('document.body.innerText.includes("Prepare association pilot")'),"viewer cannot inspect");
  drift=true;fixtures.wl_my_role="owner";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Prepare association pilot");await click("Prepare association pilot");check(await until("Camera mapping changed"),"mobile drift warning");await capture("association-mobile-drift");check(writes===1,"only explicit preparation write");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("ASSOCIATION PILOT ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_POS_SOURCE_ONLY==="1"){
  const date="2026-12-07",source="77777777-7777-4777-8777-777777777777";
  let revision=0,enabled=false,writes=0;
  const receipt={state:"source_complete",source_revision:1,revision:1,currency:"PKR",pages:1,sale_records:2,refund_records:1,gross_sales_minor:12345,refund_minor:500,window_start:"2026-12-07T00:00:00Z",window_end:"2026-12-07T23:00:00Z"};
  const state=p=>({schema:"pos-source-v1",site_id:site,date:p.p_date,source_id:revision?source:null,source_revision:revision,currency:revision?"PKR":null,enabled,can_approve:fixtures.wl_my_role==="owner",receipt:revision?receipt:null});
  fixtures.wl_my_pos_source=state;
  fixtures.wl_my_pos_report_supplement=p=>({schema:"pos-report-supplement-v1",site_id:site,date:p.p_date,report_revision:revision?1:null,receipt:revision?receipt:null});
  fixtures.wl_approve_pos_source=p=>{check(p.p_site===site&&p.p_source===source&&p.p_currency==="PKR"&&p.p_expected===revision&&p.p_enabled===(revision===0),"exact source approval");writes++;revision++;enabled=p.p_enabled;return state({p_date:date});};
  fixtures.wl_my_business_calendar={schema:"business-calendar-v1",site_id:site,timezone:"Asia/Karachi",local_date:"2026-12-08",can_edit:true,revision:0,weekly:{},exceptions:{}};
  fixtures.wl_my_site_quotes={site_id:site,quotes:[]};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  const url="/settings/?site="+site;
  async function openPos(){await click("Manage POS source");await ev('(()=>{const e=[...document.querySelectorAll("input[type=date]")].find(x=>x.closest("label")?.textContent.includes("Business date"));Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"2026-12-07");e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');}
  fixtures.wl_my_role="owner";await nav(url,"Manage POS source");await openPos();check(await until("No POS source enabled"),"default unapproved");await capture("pos-unapproved");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Approve or revoke POS source"));const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;const ins=f.querySelectorAll("input:not([type=checkbox])");set.call(ins[0],'+JSON.stringify(source)+');ins[0].dispatchEvent(new Event("input",{bubbles:true}));set.call(ins[1],"PKR");ins[1].dispatchEvent(new Event("input",{bubbles:true}));const t=f.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"Fixture approval");t.dispatchEvent(new Event("input",{bubbles:true}));f.querySelector("input[type=checkbox]").click();return true})()');
  await click("Approve POS source");check(await until("POS source approval recorded."),"approval receipt");check(await until("Gross sales: 12,345 PKR minor units."),"exact source totals");check(await until("Frozen with saved report revision 1"),"private supplement");await capture("pos-approved");
  fixtures.wl_my_role="admin";await nav(url+"&qa=admin","Manage POS source");await openPos();check(await until("Frozen with saved report revision 1"),"admin read");check(!await ev('document.body.innerText.includes("Approve or revoke POS source")'),"admin cannot approve");await capture("pos-admin");
  fixtures.wl_my_role="viewer";await nav(url+"&qa=viewer","Account and sites");check(!await ev('document.body.innerText.includes("Manage POS source")'),"viewer cannot inspect");
  fixtures.wl_my_role="owner";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Manage POS source");await openPos();check(await until("Frozen with saved report revision 1"),"mobile private supplement");await capture("pos-mobile");check(writes===1,"only explicit approval write");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("POS SOURCE ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_ATTENDANCE_SOURCE_ONLY==="1"){
  let revision=0,enabled=false,writes=0,attendance=null;
  const ref="77777777-7777-4777-8777-777777777777",entryRef="88888888-8888-4888-8888-888888888888";
  const day=p=>({site_id:site,date:p.p_date,source_revision:revision,source_kind:revision?"attendance_system":null,source_enabled:enabled,valid_from:revision?visitOld:null,can_approve:fixtures.wl_my_role==="owner",can_record:enabled&&p.p_date===visitOld,attendance:attendance||{schema:"staff-attendance-report-v1",site_id:site,date:p.p_date,status:"not_confirmed"}});
  fixtures.wl_my_staff_attendance_day=day;
  fixtures.wl_approve_staff_attendance_source=p=>{check(p.p_site===site&&p.p_expected===0&&p.p_kind==="attendance_system"&&p.p_enabled&&p.p_from===visitOld&&p.p_ref===ref,"exact explicit source approval");revision=1;enabled=true;writes++;return day({p_date:visitOld});};
  fixtures.wl_record_staff_attendance_day=p=>{check(p.p_site===site&&p.p_date===visitOld&&p.p_expected===0&&p.p_source_revision===1&&p.p_ref===entryRef&&p.p_scheduled===10&&p.p_present===6&&p.p_absent===2&&p.p_unresolved===2,"exact source reconciliation");writes++;attendance={schema:"staff-attendance-report-v1",site_id:site,date:visitOld,status:"incomplete",source_kind:"attendance_system",source_revision:1,revision:1,scheduled:10,confirmed_present:6,confirmed_absent:2,unresolved:2};return attendance;};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  const url="/people/?site="+site+"&date="+visitOld;
  await nav(url,"Daily People register");await click("Manage attendance source");check(await until("No source enabled for new attendance records."),"default unapproved");await capture("attendance-not-approved");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Approve or revise attendance source"));const t=f.querySelector("input:not([type=date]):not([type=checkbox])");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(t,'+JSON.stringify(ref)+');t.dispatchEvent(new Event("input",{bubbles:true}));f.querySelector("input[type=checkbox]").click();return true})()');
  await click("Approve attendance source");check(await until("Attendance source approved."),"approval receipt");check(await until("Record source attendance for"),"source record form");await capture("attendance-approved");
  await ev('(()=>{const f=[...document.querySelectorAll("form")].find(f=>f.textContent.includes("Record source attendance for"));const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;const ns=f.querySelectorAll("input[type=number]");[10,6,2,2].forEach((n,i)=>{set.call(ns[i],String(n));ns[i].dispatchEvent(new Event("input",{bubbles:true}))});const r=f.querySelector("input:not([type=number])");set.call(r,'+JSON.stringify(entryRef)+');r.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await click("Record attendance revision");check(await until("Source-supplied attendance revision recorded."),"record receipt");check(await until("Unresolved staff records: 2"),"unresolved counts displayed");check(writes===2,"only two explicit writes");await capture("attendance-reconciled");
  fixtures.wl_my_role="admin";await nav(url+"&qa=admin","Daily People register");await click("Manage attendance source");check(await until("Source-confirmed present: 6"),"admin scoped read");check(!await ev('document.body.innerText.includes("Approve or revise attendance source")'),"admin cannot approve");await capture("attendance-admin");
  fixtures.wl_my_role="viewer";await nav(url+"&qa=viewer","Only an owner or administrator");check(!await ev('document.body.innerText.includes("Manage attendance source")'),"viewer denied");
  fixtures.wl_my_role="owner";await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav(url+"&qa=mobile","Daily People register");await click("Manage attendance source");check(await until("Source-confirmed present: 6"),"mobile attendance");await capture("attendance-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");check(unexpectedRequests.length===0,"all RPCs configured: "+JSON.stringify(unexpectedRequests));check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("ATTENDANCE SOURCE ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_VISITS_ONLY==="1"){
  const visits=[];
  fixtures.wl_register_visit=p=>{check(p.p_site===site&&p.p_category==="recruitment"&&p.p_expected_date===visitDate&&typeof p.p_request==="string","scoped non-biometric arrival");visits.push(p);const id="77777777-7777-4777-8777-777777777777";visitRows=[{id,category:p.p_category,arrived_at:now,departed_at:null}];return{id,date:visitDate};};
  fixtures.wl_depart_visit=p=>{check(p.p_site===site&&p.p_visit===visitRows[0].id,"scoped departure");visitRows=visitRows.map(r=>({...r,departed_at:now}));return{id:p.p_visit,changed:true};};
  fixtures.wl_close_visit_day=p=>{check(p.p_site===site&&p.p_date===visitOld&&p.p_completeness==="reviewed","scoped historical closure");visitClosed=true;return visitFixture(p);};
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true"});
  await nav("/people/?site="+site,"Daily People register");
  check(await until("No visit records for this date."),"empty record state is not zero actual activity");
  check(await until("Validated staff attendance requires an authorized attendance source"),"attendance is not inferred");
  await capture("daily-empty");
  await ev('(()=>{const s=[...document.querySelectorAll("select")].find(s=>[...s.options].some(o=>o.value==="recruitment"));s.value="recruitment";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
  await click("Record arrival");check(await until("Record departure"),"arrival visible after refresh");
  check(visits.length===1,"one arrival request");
  await capture("daily-recruitment");
  await click("Record departure");check(await until("Departure recorded."),"departure result");
  await capture("daily-departure");
  await nav("/people/?site="+site+"&date="+visitOld,"Awaiting day close");
  await click("Close reviewed register");check(await until("Closed register"),"historical close state");
  await capture("historical-closed");
  fixtures.wl_my_role="viewer";
  await nav("/people/?site="+site,"Only an owner or administrator can view and manage the visit register.");
  check(!await ev('([...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Record arrival"))'),"viewer cannot register");
  await capture("viewer-denied");
  fixtures.wl_my_role="owner";
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav("/people/?site="+site,"Daily People register");
  await capture("daily-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");
  check(unexpectedRequests.length===0,"all RPCs configured");
  check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("VISIT ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_FEATURES_ONLY==="1"){
  const a={...cams[0],channel:"1",analytics_enabled:true,rules:[{id:"rule-a",name:"Visitor flow configured",analytic_key:"visitor_flow",rule_type:"line_crossing",enabled:true,object_classes:["person"]}]};
  const b={...a,id:"66666666-6666-4666-8666-666666666666",name:"Second camera",channel:"2",rules:[]};
  const visitor={key:"visitor_flow",label:"Visitor flow",rule_type:"line_crossing",classes:["person"]}, vehicle={key:"vehicle_flow",label:"Vehicle flow",rule_type:"line_crossing",classes:["car"]};
  fixtures.wl_analytics_catalog={analytics:[visitor,vehicle],packs:{office:["visitor_flow","vehicle_flow"]}};
  fixtures.wl_analytics_studio={can_manage:true,sites:[{id:site,name:"QA Main",site_type:"office",timezone:"Asia/Karachi",cameras:[a,b],schedules:[],runtime_capabilities:[]}]};
  const grant={camera_id:a.id,feature_key:"visitor_flow",starts_at:"2020-01-01T00:00:00Z",ends_at:"2099-01-01T00:00:00Z",enabled:true,effective:true};
  let response={site_id:site,managed:true,features:[grant]};
  fixtures.wl_my_camera_features=()=>response;
  const buttons=()=>ev('([...document.querySelectorAll("button")].filter(b=>b.textContent.trim()==="Add").map(b=>b.disabled))');
  await nav("/analytics/studio/?site="+site,"Included in service");
  check(JSON.stringify(await buttons())==="[false,true]","only purchased feature can be added");
  await capture("customer-included");
  await ev('(()=>{const s=[...document.querySelectorAll("select")].find(s=>[...s.options].some(o=>o.textContent==="Second camera"));s.value="'+b.id+'";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
  check(await until("No activity rules have been set up"),"second camera selected");
  check(JSON.stringify(await buttons())==="[true,true]","grant cannot cross camera");
  await capture("customer-second-camera");
  response={...response,site_id:"foreign"};
  await click("Refresh availability");
  check(await until("Feature availability could not be confirmed"),"foreign-site response fails closed");
  check(JSON.stringify(await buttons())==="[true,true]","unverified scope cannot add rules");
  await capture("customer-unverified");
  fixtures.wl_platform_me={role:"platform_owner",email:"fixture@example.invalid"};
  fixtures.wl_platform_camera_features={tenant_id:tenant,site_id:site,managed:false,cameras:[a,b],features:[{...grant,source:"purchase",authorization_ref:"QA approval"}],unreconciled:[]};
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","QA approval");
  check(await until("Enroll reconciled site"),"platform owner enrollment control");
  await capture("admin-authorizations");
  fixtures.wl_platform_me={role:"platform_support",email:"fixture@example.invalid"};
  await nav("/admin/tenants/?tenant="+tenant+"&tab=billing&billing=features","Only the Platform Owner can change commercial authorizations.");
  check(!await ev('([...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Record authorization"))'),"support cannot change authorizations");
  await capture("admin-support");
  check(runtimeErrors.length===0,"no runtime exceptions");
  check(unexpectedRequests.length===0,"all RPCs configured");
  check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("FEATURE ACCEPTANCE",shots.length,dir);
 }else if(process.env.WL_PRIORITIES_ONLY==="1"){
  const order='(()=>{const a=document.querySelector("#management-attention"),p=[...document.querySelectorAll("section")].find(x=>x.getAttribute("aria-label")==="Management priorities"),c=[...document.querySelectorAll("[aria-label]")].find(x=>x.getAttribute("aria-label")==="Hourly activity heatmap");return !!(a&&p&&c&&(a.compareDocumentPosition(c)&4)&&(c.compareDocumentPosition(p)&4))})()';
  fixtures.wl_notifications=[{id:1,kind:"health",severity:"critical",title:"Fixture urgent monitoring issue",body:"Check this location",created_at:now,read:false}];
  for(industry of Object.keys(purposes)){
    cams[0].purpose=purposes[industry];
    await nav("/home/?site="+site,labels[industry]);
    check(await until("Fixture urgent monitoring issue"),industry+" urgent item visible");
    check(await until("Understand business activity"),industry+" confirmed priorities visible");
    check(await until("Useful daily reports"),industry+" confirmed success criteria visible");
    check(await ev(order),industry+" attention and observations precede supporting priorities");
    await capture("priority-"+industry+"-desktop");
  }
  industry="office";cams[0].purpose=purposes.office;
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await nav("/home/?site="+site,"Reception peak");
  check(await ev(order),"mobile priority and alert order");
  check(await ev("document.documentElement.scrollWidth<=innerWidth+1"),"mobile no horizontal overflow");
  await capture("priority-office-mobile");
  captured=false;await nav("/home/?site="+site,"Complete business profile");
  check(!(await ev("document.body.innerText")).includes("Understand business activity"),"unconfirmed profile does not display old priorities");
  await capture("priority-unconfirmed-mobile");
  captured=true;fixtures.wl_ai_context=()=>({...ctx(),business_context:{...sc(),site_id:"foreign-fixture"}});
  await nav("/home/?site="+site,"Reception peak");
  check(!(await ev("document.body.innerText")).includes("Understand business activity"),"mismatched scope does not display priorities");
  check(!(await ev("document.body.innerText")).includes("Complete business profile"),"mismatched scope does not show misleading setup prompt");
  await capture("priority-invalid-scope-mobile");
  check(runtimeErrors.length===0,"no runtime exceptions");
  check(unexpectedRequests.length===0,"all RPCs configured; platform authorization denied explicitly");
  check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow in captured views");
  await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("PRIORITIES ACCEPTANCE",shots.length,dir,"runtime errors",runtimeErrors.length);
 }else if(process.env.WL_WAREHOUSE_ONLY==="1"){
  industry="office";await nav("/home/?site="+site,"Reception peak");check(!await ev('document.body.innerText.includes("Warehouse business records")'),"office does not display warehouse status");check(warehouseCalls.length===0,"office does not request warehouse data");
  industry="warehouse";await nav("/home/?site="+site,"No business record source configured");check(await until("Completeness of stock, order and dispatch records is not verified"),"empty source is not zero records");
  warehouseRows=[{id:"55555555-5555-4555-8555-555555555555",enabled:true,state:"ok",last_success:now,source_window_completeness:"unknown",provider_ref:"PRIVATE_FIXTURE_VALUE"}];
  await click("Refresh source status");check(await until("Source contact recorded"),"successful source contact refresh");check(!await ev('document.body.innerText.includes("PRIVATE_FIXTURE_VALUE")'),"provider metadata not rendered");
  await nav("/analytics/?site="+site,"Source contact recorded");check(await until("independent of camera observations"),"insights separates current status from reporting period");
  warehouseRows=[{...warehouseRows[0],state:"retry"}];await click("Refresh source status");check(await until("Source contact needs retry"),"retry status visible");
  warehouseFailure=true;await click("Refresh source status");check(await until("Business record source status unavailable"),"source request failure distinct from empty");check(!await ev('document.body.innerText.includes("Source contact needs retry")'),"previous status cleared after error");
  warehouseFailure=false;warehouseRows=[{...warehouseRows[0],enabled:false}];industry="dark_store";await nav("/analytics/?site="+site,"Not enabled");
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await wait(500);check(await ev("document.documentElement.scrollWidth<=innerWidth+1"),"warehouse mobile no overflow");
  check(warehouseCalls.length>=4&&warehouseCalls.every(id=>id===site),"warehouse requests scoped to selected site");check(runtimeErrors.length===0,"no runtime exceptions");console.log("WAREHOUSE SOURCE BROWSER ACCEPTANCE");
 }else{
 let calendarRevision=0,calendarWritable=true,calendarWeekly={"1":[{"start":480,"end":720,"label":"Morning"}]},calendarExceptions={};
 const calendar=()=>({schema:"business-calendar-v1",site_id:site,timezone:"Asia/Karachi",local_date:"2026-11-27",can_edit:calendarWritable,revision:calendarRevision,effective_from:calendarRevision?"2026-11-28":null,weekly:calendarWeekly,exceptions:calendarExceptions});
 fixtures.wl_my_business_calendar=calendar;
 fixtures.wl_save_business_calendar=p=>{
  check(calendarWritable&&p.p_site_id===site&&p.p_expected_revision===calendarRevision,"calendar write scope and revision");
  check(p.p_effective_from==="2026-11-28","future calendar date");
  calendarRevision++;calendarWeekly=p.p_weekly;calendarExceptions=p.p_exceptions;return calendar();
 };
 await nav("/settings/?site="+site,"Operating calendar");
 check(await until("Approve operating calendar"),"owner can approve calendar");
 await click("Add closed or exceptional day");check(await until("2026-11-28 · Closed"),"holiday added");
 await click("Approve operating calendar");check(await until("Latest approved revision 1"),"calendar saved");
 await ev('(()=>{const x=[...document.querySelectorAll("h2,h3")].find(x=>x.innerText==="Operating calendar");x?.scrollIntoView({block:"start"});return !!x})()');await capture("calendar-owner");
 check(await until("Your account contact is not set to be shared"),"CRM sharing disabled by default");
 check(await ev('Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==="Save sharing preference")?.disabled===true'),"explicit approval required");
 check(await ev('(()=>{const l=[...document.querySelectorAll("label")].find(l=>l.innerText.includes("I approve sharing the details shown above"));const x=l?.querySelector("input");if(!x)return false;x.click();return true})()'),"approve contact sharing");
 await click("Save sharing preference");check(await until("Your permission is saved; sharing is not yet confirmed"),"pending is not delivery");await ev('(()=>{const x=[...document.querySelectorAll("h2,h3")].find(x=>x.innerText==="Account service contact");x?.scrollIntoView({block:"start"});return !!x})()');await capture("crm-owner-pending");
 await click("Stop future sharing");check(await until("Your account contact is not set to be shared"),"contact consent withdrawn");

 calendarWritable=false;fixtures.wl_my_role="viewer";
 await nav("/settings/?site="+site,"Only an owner or administrator can approve calendar changes");
 check(await ev('![...document.querySelectorAll("button")].some(b=>b.textContent.includes("Approve operating calendar"))'),"viewer calendar read only");
 check(!(await ev('document.body.innerText')).includes("Account service contact"),"viewer cannot change contact sharing");
 await capture("calendar-viewer");
 calendarWritable=true;fixtures.wl_my_role="owner";
 await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await nav("/settings/?site="+site,"Operating calendar");
 await capture("calendar-mobile");
 await send("Emulation.clearDeviceMetricsOverride");
 fixtures.wl_recipients=()=>[{id:"fixture-wa",site_id:site,name:"Management",channel:"whatsapp",enabled:true},{id:"fixture-email",site_id:null,name:"Account team",channel:"email",enabled:true},{id:"other-site",site_id:"66666666-6666-4666-8666-666666666666",name:"Other site recipient",channel:"whatsapp",enabled:true}];
 fixtures.wl_my_period_delivery=p=>({schema:"period-delivery-v1",site_id:p.p_site,can_edit:fixtures.wl_my_role==="owner",preferences:[],history:[]});
 fixtures.wl_my_delivery_history_v2=p=>{
  check(p.p_site_id===site&&p.p_days===90,"delivery history request is site scoped");
  return {schema:"delivery-history-v2",site_id:site,timezone:"Asia/Karachi",items:[
   {id:"outbox:a",date:"2026-11-25",channel:"whatsapp",status:"provider_accepted",recorded_at:now,attempts:1},
   {id:"outbox:b",date:"2026-11-25",channel:"email",status:"failed",recorded_at:now,attempts:2},
   {id:"outbox:c",date:"2026-11-24",channel:"email",status:"send_recorded",recorded_at:now,attempts:1},
   {id:"outbox:d",date:"2026-11-24",channel:"whatsapp",status:"paused",recorded_at:now,attempts:0}
  ]};
 };
 await nav("/reports/delivery/?site="+site,"Accepted by provider");
 check(await until("Receipt has not been confirmed"),"provider acceptance not receipt");
 check(await until("Send recorded"),"unconfirmed receipt state");
 check(!(await ev('document.body.innerText')).includes("Other site recipient"),"other site recipients excluded");
 await capture("delivery-owner");
 fixtures.wl_my_role="viewer";
 await nav("/reports/delivery/?site="+site,"Accepted by provider");
 check(await ev('![...document.querySelectorAll("button")].some(b=>["Add recipient","Remove","Pause","Resume"].includes(b.textContent.trim()))'),"restricted viewer cannot manage recipients");
 await capture("delivery-viewer");
 fixtures.wl_my_role="owner";
 await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await nav("/reports/delivery/?site="+site,"Accepted by provider");
 await capture("delivery-mobile");
 await send("Emulation.clearDeviceMetricsOverride");
 for(industry of Object.keys(purposes)){
   cams[0].purpose=purposes[industry];
   await nav("/home/?site="+site,labels[industry]);
   check(await until("Understand business activity"),industry+" confirmed management priorities visible");
   check(await ev('(()=>{const a=document.querySelector("#management-attention"),p=[...document.querySelectorAll("section")].find(x=>x.getAttribute("aria-label")==="Management priorities"),c=[...document.querySelectorAll("[aria-label]")].find(x=>x.getAttribute("aria-label")==="Hourly activity heatmap");return !!(a&&p&&c&&(a.compareDocumentPosition(c)&4)&&(c.compareDocumentPosition(p)&4))})()'),industry+" attention and observations precede supporting priorities");

   if(industry==="restaurant")check(await until("Estimated dining covers"),"restaurant qualified covers");
   if(industry==="school")check(await until("Gate movements during confirmed hours"),"school directional movements");
   await capture(industry+"-home");
   check(await ev(`document.querySelectorAll('section[aria-label="People seen by area"]').length===1`),industry+" single occupancy section");
   check(await ev(`document.querySelectorAll('select[aria-label="Activity chart camera"]').length===1`),industry+" single activity visual");
   check(await ev(`(()=>{const b=[...document.querySelectorAll('button[aria-pressed]')].find(x=>x.getAttribute('aria-label')?.includes('people'));if(!b)return false;b.click();return true})()`),industry+" select chart point");
   await wait(200);check(await ev(`!![...document.querySelectorAll('button[aria-pressed="true"]')].find(x=>x.getAttribute('aria-label')?.includes('people'))`),industry+" chart selection confirmed");
   console.log("CELLS",JSON.stringify(await ev('(()=>[...document.querySelectorAll("table.ow-table-grid td")].map(x=>({text:x.textContent.trim(),title:x.title})))()')));
   check(await ev('(()=>{const cells=[...document.querySelectorAll("table.ow-table-grid td")];return cells.some(x=>x.textContent.trim()==="0")&&cells.some(x=>x.title==="Count not confirmed"&&x.textContent.trim()!=="0")&&cells.some(x=>x.textContent.trim()==="4")})()'),industry+" preserves zero and unknown");
   await nav("/analytics/?site="+site,labels[industry]);
   await capture(industry+"-insights");
   if(industry==="restaurant"){
    check(await ev('(()=>{const x=[...document.querySelectorAll("select")].find(x=>x.getAttribute("aria-label")==="Choose insight period");if(!x)return false;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(x,"7");x.dispatchEvent(new Event("change",{bubbles:true}));return true})()'),"restaurant select completed week");
    check(await until("7 days with qualifying cover counts"),"restaurant cover-specific denominator");check(await until("No confirmed count for this area during these business days"),"unavailable areas shown compactly");await capture("restaurant-week");
   }

 }
 for(industry of ["clinic","other"]){
  await nav("/home/?site="+site,"Entrance-area peak");await capture(industry+"-general");
 }
 industry="office";
 fixtures.wl_my_report_snapshot=p=>({report_id:report,site_id:site,report_date:p.p_date,payload:{schema:"daily_intelligence.v4",meta:{date:p.p_date},business_measurements:{schema:"business-measurements-v1",site_id:site,date:p.p_date,measurements:[{key:"test_peak",label:"Peak people seen at once - Reception",value:0,unit:"people in one view",denominator:2,denominator_unit:"confirmed hours"},{key:"test_gate",label:"Confirmed entry movements",value:15,unit:"movements",denominator:5,denominator_unit:"confirmed hours"}],coverage:{known:true,coverage_basis:"wall_time",coverage_ratio:0.75}},coverage:{coverage_ratio:0.9},incidents:[],staff:{present:2,on_list:3,stayed_late_count:0},site_insights:[{title:"Saved operating observation",body:"Fixture observation"}],custom_metrics:[{key:"custom-1",label:"Saved custom count",value:4}]}});
 await nav("/reports/?view=yesterday&date=2026-11-25&site="+site,"Business measurements");
 check(await until("0 people in one view"),"saved report preserves confirmed zero");
 check(await until("15 movements"),"saved report preserves frozen value");
 check(await until("75% of scheduled operating time verified"),"calendar coverage shown separately from legacy report window");
 check(!await ev('document.body.innerText.includes("Staff observations")'),"legacy staff observations excluded");
 check(await until("Saved operating observation"),"saved observations retained");
 check(!await ev('document.body.innerText.includes("Saved custom count")'),"unqualified custom count excluded");
 check(await ev('Array.from(document.querySelectorAll("a")).some(a=>a.textContent.includes("Explain this report")&&new URL(a.href).searchParams.get("prompt").includes("2026-11-25")&&new URL(a.href).searchParams.get("site")==="'+site+'")'),"saved report link carries site and exact date");
 await capture("saved-business-measurements");
 fixtures.wl_my_report_snapshot=null;
 industry="office";captured=false;draft={};approved={};revision=0;
 await nav("/setup/?site="+site,"Confirm your business profile");await capture("setup-discovery-entry");
 await click("Meet your WatchLog guide");check(await until("When is this location normally open?"),"existing industry resumes at schedule");
 await ev('(()=>{const xs=[...document.querySelectorAll("input[type=time]")];const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;for(const [i,x] of xs.entries()){set.call(x,i?"19:00":"08:00");x.dispatchEvent(new Event("input",{bubbles:true}));x.dispatchEvent(new Event("change",{bubbles:true}));}return true})()');
 for(const day of ["Mon","Tue","Wed","Thu","Fri"])await click(day);
 await click("Confirm hours");check(await until("Skip for now"),"discovery begins");check(await ev('!![...document.querySelectorAll("textarea")].find(e=>e.getAttribute("aria-label")==="Your business")'),"first discovery topic");
 await click("Skip for now");check(await until("Management priorities"),"management priorities");
 await ev('(()=>{const x=document.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(x,"Understand business activity");x.dispatchEvent(new Event("input",{bubbles:true}));x.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
 await click("Save and continue");check(await until("Important areas"),"priority saved");
 await send("Page.reload");check(await until("Important areas"),"draft resumed");check(await until("What I know so far"),"previous answer summary visible");await capture("discovery-resumed");
 for(const label of ["Important areas","Staff operations","Customers and visitors","Safety and security","Reports","Business systems","Success criteria"]){for(let i=0;i<65;i++){if(await ev('!![...document.querySelectorAll("textarea")].find(e=>e.getAttribute("aria-label")==='+JSON.stringify(label)+')'))break;await wait(200)}check(await ev('!![...document.querySelectorAll("textarea")].find(e=>e.getAttribute("aria-label")==='+JSON.stringify(label)+')'),"topic "+label);await click("Skip for now");}
 check(await until("Review your business profile"),"discovery review");await capture("discovery-review");
 await click("Approve business profile");check(await until("Your business profile is confirmed"),"approved discovery");await capture("discovery-approved");
 await click("Continue camera setup");check(await until("Choose the cameras that matter"),"approved context skips duplicate form");await capture("setup-after-discovery");
 await nav("/home/?site="+site,"Reception peak");check(await until("My System"),"grouped navigation");
 await click("My System+");await capture("grouped-system");
 industry="office";empty=true;await nav("/home/?site="+site,"Room counts are not available");await capture("empty-home");
 empty=false;await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});await nav("/home/?site="+site,"Reception peak");check(await until("Camera status not confirmed"),"mobile unknown camera status");await capture("mobile-home");
 await nav("/analytics/?site="+site,"Reception peak");await capture("mobile-insights");
 await send("Emulation.clearDeviceMetricsOverride");
 // Shell and negative-state coverage of the remaining customer workspaces.
 // The mocked data plane deliberately records any unsupported requests: these
 // captures are not proof of live or full workflow acceptance.
 Object.assign(fixtures,{
  wl_my_site_recorders:[],wl_my_site_context:sc,wl_onboarding_status:{steps:[]},
  wl_operations_incidents_v2:[],wl_my_recent_people:[],wl_analytics_catalog:{analytics:[],primitives:[]},
  wl_analytics_studio:()=>({can_manage:fixtures.wl_my_role!=="viewer",sites:[{id:site,name:"QA Main",site_type:industry,timezone:"Asia/Karachi",cameras:[],schedules:[],runtime_capabilities:[]}]}),
  wl_billing_overview:{},wl_customer_documents:{},wl_site_health_details:{sites:[]},wl_control_room_layouts:[],
  wl_my_site_diagnosis:()=>({role:fixtures.wl_my_role,site_control_enabled:false,connectivity:{agent_online:online,last_seen:now},cameras:[],recorders:[],tiers:{approve:false,recommend:false}})
 });
 const routes=[
  ["ai","/ai/","Ask WatchLog about"], ["people","/people/","People at"],
  ["security","/incidents/","Security review for"], ["attention","/notifications/","What needs your attention"],
  ["camera-evidence","/control-room/","Cameras & evidence at"], ["saved-video","/archive/","Find earlier activity at"],
  ["system-health","/site-health/","Can WatchLog observe this site?"], ["camera-settings","/site-control/","Camera settings"],
  ["activity-rules","/analytics/studio/","Activity Rules"], ["schedules","/analytics/schedules/","Schedules"],
  ["team","/team/","Who has access"], ["account-plan","/settings/account/","Account and plan"]
 ];
 for(const [name,path,label] of routes){await nav(path+"?site="+site,label);await capture("route-"+name);}
 // Verify the capable archive case, including the server-enforced viewer role.
 const oldStudio=fixtures.wl_analytics_studio;
 fixtures.wl_analytics_studio=()=>({can_manage:fixtures.wl_my_role!=="viewer",sites:[{id:site,name:"QA Main",timezone:"Asia/Karachi",runtime_capabilities:["archive_processing"],cameras:[],schedules:[]}]});
 await nav("/archive/?site="+site,"Saved-video search available");
 check(await ev('!![...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Search saved video")'),"owner can create supported saved-video search");await capture("archive-capable-owner");
 fixtures.wl_my_role="viewer";fixtures.wl_members=[{is_you:true,role:"viewer",email:"fixture@example.invalid"}];
 await nav("/archive/?site="+site,"Search creation unavailable");
 check(await ev('![...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Search saved video")'),"viewer cannot start saved-video search");await capture("archive-capable-viewer");
 fixtures.wl_my_role="owner";fixtures.wl_members=[{is_you:true,role:"owner",email:"fixture@example.invalid"}];
 fixtures.wl_analytics_studio=()=>({sites:[]});
 await nav("/archive/?site="+site,"Availability not confirmed");await capture("archive-unknown-capability");
 fixtures.wl_analytics_studio=oldStudio;
 await nav("/notifications/?site="+site,"No unread items in this attention list.");
 check(await until("This is not confirmation of site safety or complete monitoring"),"empty attention is not an all-clear");
 delete fixtures.wl_notifications;
 await nav("/notifications/?site="+site,"Attention information is unavailable.");
 check(!(await ev("document.body.innerText")).includes("No unread items in this attention list."),"failed attention never shows all-clear");await capture("attention-error");
 // A verified historical report is not current attention or current monitoring.
 const oldReport=fixtures.wl_my_report_snapshot,oldDaily=fixtures.wl_my_daily_intelligence;
 fixtures.wl_my_report_snapshot=p=>({report_id:report,site_id:site,report_date:p.p_date,payload:{coverage:{coverage_ratio:1},incidents:[]}});
 fixtures.wl_my_daily_intelligence={};
 await nav("/home/?site="+site,"Attention information is unavailable");
 check(await until("verified · latest completed day"),"historical coverage is labelled with report scope");
 check(!(await ev("document.body.innerText")).includes("No items currently awaiting review"),"failed current attention is not replaced by historical all-clear");
 check(await until("Today’s monitoring not verified yet"),"historical report does not confirm today's coverage");
 await capture("overview-attention-error-with-historical-coverage");
 fixtures.wl_my_report_snapshot=oldReport;fixtures.wl_my_daily_intelligence=oldDaily;
 fixtures.wl_notifications=[];
 delete fixtures.wl_operations_incidents_v2;
 await nav("/incidents/?site="+site,"Security information is unavailable.");await capture("security-error");
 fixtures.wl_operations_incidents_v2=[];
 fixtures.wl_my_role="admin";fixtures.wl_members=[{is_you:true,role:"admin",email:"fixture@example.invalid"}];
 await send("Emulation.setDeviceMetricsOverride",{width:820,height:1180,deviceScaleFactor:1,mobile:true});
 fixtures.wl_members=[{user_id:"fixture-admin",is_you:true,role:"admin",email:"admin@example.invalid"},{user_id:"fixture-owner",is_you:false,role:"owner",email:"owner@example.invalid"},{user_id:"fixture-viewer",is_you:false,role:"viewer",email:"viewer@example.invalid"}];
 fixtures.wl_invitations=[{id:"owner-invite",email:"owner-invite@example.invalid",role:"owner",expired:false},{id:"viewer-invite",email:"viewer-invite@example.invalid",role:"viewer",expired:false}];
 await nav("/team/?site="+site,"owner@example.invalid");
 check(await ev('(()=>{const rows=[...document.querySelectorAll("tr")];return !rows.find(r=>r.textContent.includes("owner@example.invalid")).querySelector("button")&&!!rows.find(r=>r.textContent.includes("viewer@example.invalid")).querySelector("button")&&!rows.find(r=>r.textContent.includes("owner-invite@example.invalid")).querySelector("button")&&!!rows.find(r=>r.textContent.includes("viewer-invite@example.invalid")).querySelector("button")})()'),"admin can manage viewer but not owner or owner invite");await capture("admin-tablet-team");
 await nav("/settings/?site="+site,"Operating calendar");await capture("admin-tablet-settings");
 await nav("/home/?site="+site,"Reception peak");await capture("admin-tablet-home");
 await nav("/analytics/?site="+site,"Reception peak");await capture("admin-tablet-insights");
 fixtures.wl_my_role="viewer";fixtures.wl_members=[{is_you:true,role:"viewer",email:"fixture@example.invalid"}];
 calendarWritable=false;online=false;
 await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
 for(const [name,path,label] of routes.filter(x=>["attention","security","system-health","camera-settings","saved-video","team"].includes(x[0]))){await nav(path+"?site="+site,label);await capture("viewer-mobile-"+name);}
 check(await until("Read-only team access"),"viewer has explicit read-only team view");
 check(await ev('!Array.from(document.querySelectorAll("main button, main a")).some(x=>["Create invite","Remove","Revoke","Invite someone"].includes(x.textContent.trim()))'),"viewer has no team mutation controls");
 await send("Emulation.clearDeviceMetricsOverride");
 check(runtimeErrors.length===0,"no runtime exceptions");
 check(shots.every(s=>s.width<=s.viewport+1),"no horizontal overflow in captured views");
 await writeFile(join(dir,"audit.json"),JSON.stringify({shots,runtimeErrors,unexpectedRequests},null,2));console.log("AUDIT COMPLETE",shots.length,dir,"runtime errors",runtimeErrors.length);
 }
}finally{ws?.close();chrome.kill();server.close();await wait(500);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
