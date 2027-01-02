"use client";
import {useState,useEffect} from "react";
import {Nav} from "../shell";
import {PortalIcon as Icon} from "../icons";
import {supabase} from "../../lib/supabase";
import {scopedReport} from "../reports/report-readiness.mjs";
import {savedHomeBrief} from "./saved-home-brief.mjs";
import {buildPlan} from "../analytics/cameras/plan.mjs";
import {dateKey} from "../owner/industry-measurements.mjs";
import {alertDestination} from "../owner/site-response.mjs";


import {recorderCoverage} from "./factory-model.mjs";
import s from "./factory.module.css";

function SymbolIcon({name}){
 const paths={Refresh:"M21 5v6h-6M3 19v-6h6M20 10a8 8 0 0 0-15-2M4 14a8 8 0 0 0 15 2",Factory:"M3 21V9l6-3v5l6-3v4l2-10h3l1 19z M7 16h1m3 0h1m3 0h1",
 Truck:"M2 17V5h12v12H8m6-9h4l4 5v4h-2m-6 0h2M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
 Box:"M12 2l10 5v10l-10 5-10-5V7zM2 7l10 5 10-5M12 12v10",
 Shield:"M12 2l9 4v5q0 7-9 11-9-4-9-11V6z",
 Badge:"M3 6h18v15H3zM9 6V3h6v3m-9 12q6-7 12 0m-4-7a2 2 0 1 1-4 0 2 2 0 1 1 4 0"};
 return paths[name]?<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinejoin="round"/></svg>:<Icon name={name} size={22}/>;
}
function Panel({icon,title,action,children,wide}){
 return <section className={s.panel+" "+(wide?s.wide:"")}><header><SymbolIcon name={icon}/><h2>{title}</h2>{action}</header>{children}</section>
}
const goals=[
 ["attendance","Attendance","%",100],["review_coverage","Completed reviews","%",100],["reviewed_days","Reviewed days per week","days",7],
 ["shift_compliance","Shift compliance","%",100],["active_departments","Active departments","areas"],["dispatches","Daily dispatches","loads"],
 ["vehicle_entries","Vehicle entries","vehicles"],["unresolved","Open issues at close","maximum"],["security_response_minutes","Security response","minutes or less"],["monitoring","Monitoring coverage","%",100]
];
function Targets({options,id}){
 const [index,select]=useState(5),[target,change]=useState(""),[rows,set]=useState(null),[busy,lock]=useState(false),[notice,say]=useState(""),[attempt,retry]=useState(0);
 const [metric,label,unit,cap]=goals[index];
 const value=index<3?options[index]?.[1]:null;
 const actual=rows?.find(r=>r.metric===metric);
 function checked(data){
  if(data?.site_id!==id||!Array.isArray(data.targets)||new Set(data.targets.map(r=>r.metric)).size!==data.targets.length)throw Error();
  for(const r of data.targets){
   const g=goals.find(x=>x[0]===r.metric);
   if(!g||!Number.isInteger(r.revision)||r.revision<1||!Number.isInteger(r.target)||r.target<(g[0]==="unresolved"?0:1)||r.target>(g[3]||100000))throw Error();
  }
  return data.targets;
 }
 useEffect(()=>{
  let live=true;
  say("");set(null);
  (async()=>{try{
   const r=await supabase().rpc("wl_factory_home_targets",{p_site:id});
   if(live)set(checked(r.data));
  }catch{if(live)say("Could not load goals.")}})();
  return ()=>{live=false};
 },[id,attempt]);
 async function save(e){
  e.preventDefault();if(busy||!rows)return;
  lock(true);say("");
  const version=actual?.revision||0;
  try{
   const r=await supabase().rpc("wl_factory_home_targets",{p_site:id,p_metric:metric,p_target:Number(target),p_expected:version});
   if(r.error)throw r.error;
   const fresh=checked(r.data);
   if(!fresh.some(g=>g.metric===metric&&g.revision===version+1&&g.target===Number(target)))throw Error();
   set(fresh);say("Team goal saved.");change("");
  }catch(e){set(null);say(e?.code==="40001"?"Goal changed. Reload before editing.":"Save unconfirmed. Reload to check.")}
  finally{lock(false)}
 }
 return <form className={s.targets} onSubmit={save}>
 {rows&&<>
 <select disabled={busy} aria-label="Daily goal metric" value={index} onChange={e=>{select(Number(e.target.value));change("");say("")}}>
 {goals.map(([k,name],i)=>i>=5&&<option key={k} value={i}>{name}</option>)}</select>
 {actual?<strong>Team goal · {actual.target} {unit}</strong>:<small>No goal set for {label.toLowerCase()}</small>}
 {value!=null?<><strong>{+value.toFixed(1)} {unit} recorded</strong>{actual&&<progress max={actual.target} value={Math.min(actual.target,value)}/>}</>:<small>Waiting for verified results</small>}
 <label>Target <input type="number" required min={metric==="unresolved"?0:1} max={cap||100000} disabled={busy} value={target} onChange={e=>change(e.target.value)}/> {unit}</label>
 <button disabled={busy||!target||Number(target)===actual?.target}>{busy?"Saving…":"Save team goal"}</button></>}
 <span role="status">{notice||(!rows?"Checking goals…":"")}</span>
 {!rows&&notice&&<button type="button" onClick={()=>{change("");retry(x=>x+1)}}>Reload goals</button>}
 </form>
}

export default function FactoryHome({site,sites,studio,email,choose,alerts,brief,busy,profileMissing,error,reportState}){
 const id=site.id,tz=site.timezone;
 const [data,set]=useState(null);

 const params=new URLSearchParams(location.search);
 const requested=params.get("date"),shift=params.get("shift")||"";
 const today=tz?new Intl.DateTimeFormat("sv-SE",{timeZone:tz}).format(new Date()):null;
 const [businessDate,setDate]=useState(null);
 useEffect(()=>{
  let live=true;
  if(!requested)(async()=>{
   try{
    const {data:d,error}=await supabase().rpc("wl_my_business_day_v2",{p_site_id:id,p_date:null});
    const valid=!error&&d?.schema==="business-day-v2"&&d.site_id===id&&dateKey(d.date)&&[0,86400000].includes(Date.parse(today)-Date.parse(d.date));
    if(live)setDate(valid?d.date:today);
   }catch{if(live)setDate(today)}
  })();
  return()=>{live=false};
 },[id,today,requested]);
 const date=requested||businessDate;

 useEffect(()=>{if(data&&location.hash==="#goals")document.getElementById("goals")?.scrollIntoView({block:"center"})},[data]);
 const invalid=!dateKey(date)||date>today||params.getAll("date").length>1||params.getAll("shift").length>1;
 useEffect(()=>{
  if(invalid)return;
  let live=true;
  async function read(name,args){
   try{const r=await supabase().rpc(name,args);return r.error?(name==="wl_my_report_snapshot"?false:null):r.data}catch{return name==="wl_my_report_snapshot"?false:null}
  }
  const args={p_site_id:id,p_date:date};
  Promise.all([read("wl_recorder_board",{p_site:id}),read("wl_my_business_day_v2",args),read("wl_my_report_snapshot",args)]).then(([b,day,snapshot])=>{
    if(!live)return;
    let plan=null;
    try{plan=buildPlan(b,studio,id)}catch{}
    const saved=snapshot?.site_id===id&&scopedReport(snapshot,id,date)?savedHomeBrief(snapshot,id,date,null):null;
    const windows=day?.schema==="business-day-v2"&&day.site_id===id&&day.date===date&&Array.isArray(day.windows)?day.windows:[];
    set({saved,reportFailed:snapshot===false||!!snapshot&&!saved,plan,shifts:[...new Set(windows.map(w=>w.label).filter(Boolean))]});
   });
  return()=>{live=false};
 },[date,id,tz,studio,invalid]);
 const {plan,shifts=[]}=data||{};
 const link=(path,extra={},period=true)=>path+"?"+new URLSearchParams({site:id,...(period&&date&&!invalid?{date,...(shift?{shift}:{})}:{}),...extra});
 const home=link("/home/",{},false),reports=link("/reports/",{view:"yesterday"});
 const settings=link("/settings/"),cameras=link("/analytics/cameras/");
 const company=plan?.site.customer||site.name;
 const rows=plan?.rows;
 const runtime=plan?.runtime;
 const [clock,setClock]=useState(null);
 useEffect(()=>{setClock(Date.now());const timer=setInterval(()=>setClock(Date.now()),60000);return()=>clearInterval(timer)},[]);
 const coverage=recorderCoverage(plan,clock);
 const coverageLink=link("/site-health/");
 const settingsById=new Map((studio.sites.find(site=>site.id===id)?.cameras||[]).map(c=>[c.id,c]));
 return <div className={"ow "+s.shell}>
 <Nav active="Home" email={email} currentSiteId={id} discovery={{sites}} factory={{id,company,date,shift}}/>
 <main className={"ow-main "+s.page} id="main">
 <header className={s.top}><SymbolIcon name="Factory"/><div><h1>{company}</h1>Factory overview · {site.name}</div>
 <a href={link("/notifications/")} aria-label="Notifications"><Icon name="Notifications" size={24}/>{!!alerts?.length&&<b>{alerts.length}</b>}</a>
 <a href={link("/setup/",{help:"1"})} aria-label="Help"><Icon name="Setup" size={24}/></a></header>
 <div className={s.controls}>
 <input type="date" aria-label="Business date" max={today} value={invalid?"":date||""} onChange={e=>{if(dateKey(e.target.value)&&e.target.value<=today)location.assign(link("/home/",{date:e.target.value,...(shift?{shift}:{})},false))}}/>
 <select aria-label="Factory site" value={id} onChange={e=>choose(e.target.value)}>{sites.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
 <select aria-label="Activity shift" disabled={!shifts.length&&!shift} value={shift} onChange={e=>location.assign(home+"&date="+date+"&shift="+encodeURIComponent(e.target.value))}>
 <option value="">{shifts.length?"All shifts":"Full day"}</option>{shifts.map(v=><option key={v}>{v}</option>)}
 </select>
 <span>{tz} · {runtime===false?"Live activity tracking paused":runtime===true?"Activity tracking enabled":"Tracking status unknown"}</span>
 <button aria-label="Refresh overview" onClick={()=>location.reload()}><SymbolIcon name="Refresh"/></button></div>
 {!date&&!requested?<p role="status">Checking business date…</p>:invalid?<p role="alert">Date or shift unavailable. <a href={home}>Return to today</a></p>:!data?<p role="status">Checking factory records…</p>:<>
 {shift&&!shifts.includes(shift)&&<p role="status">Shift unavailable. Reports cover the full day. <a href={link("/home/",{date},false)}>Clear shift</a></p>}
 {error&&<p role="alert">Some details are unavailable. <button onClick={()=>location.reload()}>Retry</button></p>}
 <div className={s.grid}>
 {[
 ["dispatch","Truck","Loading & dispatch","Choose loading bays and staging areas"],
 ["vehicles","Box","Vehicles & parking","Choose gates and parking areas"]
 ].map(([area,icon,label,action])=><Panel key={area} icon={icon} title={label}>
 <p>{action}</p><a className="ow-btn quiet" href={link("/factory/",{area})}>Plan camera coverage</a></Panel>)}
 <Panel icon="Insights" title="Camera inventory"><p>{plan?rows.length+" cameras · "+plan.site.recorders.length+" recorders":"Inventory unconfirmed"}</p><a href={link("/control-room/")}>View all cameras</a></Panel>
 <Panel icon="Notifications" title={date===today?"Attention now":"Current alerts · live"} action={<a href={link("/notifications/")}>All alerts</a>}>
 <div className={s.list}>{alerts?.slice(0,5).map(a=><a key={a.kind+a.id} href={alertDestination(a,id,location.origin)?.href||link("/notifications/")}><strong>{a.title||a.kind}</strong>
 <small>{a.severity==="critical"?"Urgent":a.kind==="health"?"Check coverage":"Review"} · {Number.isFinite(Date.parse(a.created_at))?new Date(a.created_at).toLocaleString("en-GB",{timeZone:tz}):""}</small></a>)}
 {!alerts?.length&&<p>{!alerts?busy?"Checking alerts…":"Alerts unavailable":"No unread alerts requiring review"}</p>}
 </div></Panel>
 <Panel icon="Site health" title="Monitoring coverage" action={<a href={cameras}>Camera plan</a>}>
 <div className={s.stats}>{[
 ["Mapped",rows?.length],["Selected views",rows?.filter(r=>r.monitored).length],["Recorders offline",coverage?.offline],
 ["Views with active rules",plan?.hasSettings&&runtime!=null&&rows.every(r=>r.restricted||!r.monitored||r.rules&&typeof settingsById.get(r.id)?.analytics_enabled==="boolean")?rows.filter(r=>r.activity).length:null],
 ["Check inventory",rows?.some(r=>r.staleSync)?"Refresh due":rows?.length?"Up to date":null]
 ].map(([k,v])=><div key={k}><b data-empty={v==null}>{v??"Unknown"}</b><small>{k}</small></div>)}</div>
 <small>{coverage?.latest!=null?"Latest recorder check · "+new Date(coverage.latest).toLocaleString("en-GB",{timeZone:tz,day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):"Recorder check unavailable"}</small>
 <small>Current recorder status</small></Panel>
 <Panel icon="Reports" title="Daily report"><p>{date} · {data?.reportFailed?"Report unavailable":data?.saved?"Saved site report":"No confirmed report yet"}</p><a href={reports}>Review site coverage</a></Panel>
 <Panel icon="Insights" title="Management goals"><div id="goals" tabIndex={-1}/><Targets id={id} options={[]}/></Panel>
 <Panel icon="Settings" title="Site setup"><p>Confirm opening hours and camera locations.</p><a href={settings}>Review settings</a></Panel>
 </div></>}
 </main></div>
}
