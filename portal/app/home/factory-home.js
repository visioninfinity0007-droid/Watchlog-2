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
import ManagementGoals from "../owner/management-goals";
import {operationAreas} from "../people/operation-areas.mjs";
import {recorderCoverage,completedWeekEnd,dailyTargets,historySources,categories,projection,plot,registers} from "./factory-model.mjs";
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
 const [index,select]=useState(0),[target,change]=useState(""),[rows,set]=useState(null),[busy,lock]=useState(false),[notice,say]=useState(""),[attempt,retry]=useState(0);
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
 {goals.map(([k,name],i)=><option key={k} value={i}>{name}</option>)}</select>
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
 const [data,set]=useState(null),[group,filter]=useState("All areas"),[camera,focus]=useState("");
 const [hour,pick]=useState("");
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
 const weekEnd=completedWeekEnd(date,today);
 useEffect(()=>{if(data&&location.hash==="#goals")document.getElementById("goals")?.scrollIntoView({block:"center"})},[data]);
 const invalid=!dateKey(date)||date>today||params.getAll("date").length>1||params.getAll("shift").length>1;
 useEffect(()=>{
  if(invalid)return;
  let live=true;
  async function read(name,args){
   try{const r=await supabase().rpc(name,args);return r.error?(name==="wl_my_report_snapshot"?false:null):r.data}catch{return name==="wl_my_report_snapshot"?false:null}
  }
  const args={p_site:id,p_date:date};
  Promise.all([read("wl_recorder_board",{p_site:id}),read("wl_my_staff_attendance_day",args),read("wl_my_visit_day",args),
   read("wl_my_room_occupancy_v2",{p_site_id:id,p_date:date}),
   read("wl_my_report_snapshot",{p_site_id:id,p_date:date}),
   read("wl_my_saved_interval_views",args),
   read("wl_my_saved_report_period",{p_site:id,p_end:weekEnd,p_days:7})]).then(([b,a,v,x,snapshot,intervals,week])=>{
    if(!live)return;
    let plan=null;
    try{plan=buildPlan(b,studio,id)}catch{}
    const sources=historySources(intervals,week,id,date,weekEnd);
    const saved=snapshot?.site_id===id&&scopedReport(snapshot,id,date)?savedHomeBrief(snapshot,id,date,sources.period):null;
    set({...sources,saved,reportFailed:snapshot===false||!!snapshot&&!saved,plan,room:projection(x,id,date,tz),...registers(a,v,id,date,tz)});
   });
  return()=>{live=false};
 },[date,id,tz,studio,invalid,weekEnd]);
 const {history,period,plan,room,present,arrivals,left,visits,staff}=data||{};
 const shifts=[...new Set(room?.hour_slots.map(h=>h.shift).filter(Boolean))];
 const link=(path,extra={},period=true)=>path+"?"+new URLSearchParams({site:id,...(period&&date&&!invalid?{date,...(shift?{shift}:{})}:{}),...extra});
 const home=link("/home/",{},false),people=link("/people/"),operations=link("/people/",{overview:"factory"})+"#operations",reports=link("/reports/",{view:"yesterday"});
 const settings=link("/settings/"),cameras=link("/analytics/cameras/");
 const company=plan?.site.customer||site.name;
 const slots=plot(room,group,shift,camera,Date.now());
 const active=slots.find(h=>h.key===hour)||slots.filter(h=>h.peak!=null).at(-1);
 const max=Math.max(1,...slots.map(h=>h.peak||0));
 const areas=(room?.rooms||[]).filter(r=>!categories[group]||categories[group].includes(r.purpose));
 const activeAreas=areas.map(r=>plot(room,group,shift,r.camera_id,Date.now()).filter(h=>h.phase==="Completed"));
 const selected=areas.filter(r=>!camera||camera===r.camera_id);
 const rows=plan?.rows;
 const runtime=plan?.runtime;
 const [clock,setClock]=useState(null);
 useEffect(()=>{setClock(Date.now());const timer=setInterval(()=>setClock(Date.now()),60000);return()=>clearInterval(timer)},[]);
 const coverage=recorderCoverage(plan,clock);
 const coverageLink=link("/site-health/");
 const settingsById=new Map((studio.sites.find(site=>site.id===id)?.cameras||[]).map(c=>[c.id,c]));
 const setup=[];
 if(!room?.window?.schedule_configured)setup.push(["Confirm operating hours",settings+"#operating-calendar"]);
 if(!areas.length&&!room?.rooms.length)setup.push(["Choose departments",cameras]);
 if(rows?.some(r=>!r.restricted&&r.monitored&&(!r.purpose||r.purpose==="general")))setup.push(["Confirm what each area covers",cameras]);
 if(runtime!==true)setup.push(["Review activity tracking",link("/analytics/studio/")]);
 if(!staff?.source_enabled)setup.push(["Confirm attendance register",people+"#staff-source"]);
 if(history?.status!=="available"||history.complete_intervals<history.expected_intervals)setup.push(["Check gaps in coverage","#review-history"]);
 const sources=operationAreas(plan);
 const cards=[
 ["Team","Staff present",shift?null:present,shift?"Daily register":present!=null?"Of "+staff.attendance.scheduled+" scheduled":staff?.attendance.unresolved?"Review "+staff.attendance.unresolved+" outstanding":"Open attendance",people+"#staff-source",shift?"Daily only":!staff?"Unavailable":staff.source_enabled?"Incomplete":"HR needed"],
 ["Badge","Visitor arrivals",shift?null:arrivals,shift?"Daily register":arrivals!=null?left+" departed · "+(arrivals-left)+" open":"Open gate log",people+"#recorded-visits",shift?"Daily only":!visits?"Unavailable":"Unconfirmed"],
 ["Factory","Views with activity",activeAreas.length&&activeAreas.every(a=>a.length&&a.every(h=>h.peak!=null))?activeAreas.filter(a=>a.some(h=>h.peak>0)).length:null,"Completed hours · "+group.toLowerCase(),"#areas","Unconfirmed"],
 ["Truck","Vehicle entries",null,"Check gate activity",link("/factory/",{area:"vehicles"}),"Log needed"],
 ["Box","Dispatches",null,"Check loading activity",link("/factory/",{area:"dispatch"}),"Log needed"],
 ["Shield","Open incidents",Number.isSafeInteger(plan?.site.open)&&plan.site.open>=0?plan.site.open:null,"Review current queue",link("/incidents/"),"Unavailable"]
 ];
 const av=room?.availability?.schema==="room-review-availability-v1"&&["expected_hours","saved_hours","qualified_room_hours"].every(k=>Number.isSafeInteger(room.availability[k])&&room.availability[k]>=0)&&room.availability.qualified_room_hours<=room.availability.saved_hours&&room.availability.saved_hours<=room.availability.expected_hours?room.availability:null;
 const measured=slots.filter(h=>h.peak!=null);
 const best=measured.reduce((a,b)=>!a||b.peak>a.peak?b:a,null);
 const summary=data?.saved;
 const current=slots.filter(h=>h.phase==="Completed").length;
 const missing=slots.filter(h=>h.phase==="Completed"&&h.peak==null).length;
 const gaps=data?[profileMissing&&"site profile",reportState==="failed"&&"earlier report",!plan&&"camera coverage",!staff&&"staff register",!visits&&"visit register",!room&&"area counts",!period&&"weekly results",!history&&"daily coverage",!busy&&!alerts&&"alerts",data.reportFailed&&"selected report"].filter(Boolean):[];
 const issue=error||gaps.length>0;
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
 {!date&&!requested?<p role="status">Checking business date…</p>:invalid||data&&shift&&!shifts.includes(shift)?<p role="alert">Date or shift unavailable. <a href={home}>Return to today</a></p>:!data?<p role="status">Checking factory records…</p>:<>
 {issue&&<p role="alert">{gaps.length?"Unavailable · "+gaps.join(", ")+".":"Some site details could not be confirmed."} <button onClick={()=>location.reload()}>Retry overview</button></p>}
 {coverage?.unknown>0&&<p role="status" className={s.gapNotice}>Current coverage unconfirmed for {coverage.unknown} of {coverage.total} recorders. <a href={coverageLink}>Check site connection</a></p>}
 {!!setup.length&&<details className={s.setup}><summary>{setup[0][0]} <span>View {setup.length} steps</span></summary>
 {setup.map(([name,url])=><a key={name} href={url}>{name} ›</a>)}</details>}
 {shift&&<small>Activity and departments · {shift}. Registers and reports cover the full day.</small>}
 <div className={s.cards}>{cards.map(([icon,label,value,note,url,state])=><a href={url} key={label}>
 <SymbolIcon name={icon}/><strong>{label}</strong><b data-empty={value==null}>{value??state}</b><small>{note} ›</small></a>)}</div>
 <div className={s.grid}>
 <Panel wide icon="Insights" title="Factory activity" action={<select aria-label="Department view" value={camera} onChange={e=>{focus(e.target.value);pick("")}}>
 <option value="">All views</option>{areas.map(r=><option key={r.camera_id} value={r.camera_id}>{r.room}</option>)}</select>}>
 <div id="activity" className={s.tabs}>{Object.keys(categories).map(k=><button key={k} aria-pressed={group===k} onClick={()=>{filter(k);focus("");pick("")}}>{k}</button>)}</div>
 {slots.length&&selected.length?<><div className={s.graph}>
 {slots.map((h,i)=><button key={h.key} title={h.label+" · "+(h.phase==="Completed"?"Hour ended":h.phase)} aria-label={h.label+" · "+(h.phase==="Completed"?"Hour ended":h.phase)+" · "+(h.peak??"No count")} aria-pressed={active===h} onClick={()=>pick(h.key)}>
 <small>{h.peak??""}</small><i data-phase={h.phase} style={h.peak!=null?{height:Math.max(2,h.peak/max*98),background:"currentColor"}:undefined}/>
 <small>{slots.length<=8||i%Math.ceil(slots.length/6)===0?h.label.replace(/:00\s*(AM|PM)$/i,"$1"):""}</small></button>)}</div>
 <div className={s.key}>Peak people in one view · Hatched bars mark missing counts</div>
 {active&&<details><summary>{active.label} · View observations</summary>
 {selected.map(r=><p key={r.camera_id}>{r.room} · {plot(room,group,shift,r.camera_id,Date.now()).find(h=>h.key===active.key)?.peak??"No count"}</p>)}</details>}
 <p>{active?active.label+" · "+(active.phase==="Completed"?"Hour ended":active.phase)+" · "+(active.peak==null?"No count":active.peak+" people at peak in one view"):"No activity confirmed"} · <a href={reports}>Review day</a></p></>:
 <div className={s.empty}>
 {sources&&<div className={s.readiness}>{sources.slice(0,4).map(a=><a key={a.key} href={operations}>
 <span>{a.label}</span><progress aria-label={a.label+" monitored views with recent coverage"} max={a.selected||1} value={a.recent}/>
 <small>{a.selected?a.recent+" of "+a.selected+" recent":"Needs a view"}</small></a>)}</div>}
 <strong>{room?.window?.schedule_configured?"No confirmed activity counts":"Operating hours unconfirmed"}</strong>
 <a href={room?.window?.schedule_configured?cameras:settings+"#operating-calendar"}>{room?.window?.schedule_configured?"Confirm what each area covers":"Review schedule"}</a></div>}
 </Panel>
 <Panel icon="Reports" title="Management summary">
 <div className={s.summary}>
 {!best&&<strong>{room?.window?.schedule_configured?"No confirmed activity for this period":"Confirm shifts to compare factory activity"}</strong>}
 {!best&&rows?.some(r=>r.monitored)&&<a href={operations}><SymbolIcon name="Site health"/>{rows.filter(r=>r.monitored&&r.recent).length} of {rows.filter(r=>r.monitored).length} monitored views had coverage in the last 24 hours</a>}
 {best&&<a href="#areas"><SymbolIcon name="Insights"/>{best.label} · Peak of {best.peak} in one view</a>}
 {!!missing&&<a href={reports}><SymbolIcon name="Reports"/>{missing} of {current} past hours without a count</a>}
 {plan?.site.open>0&&<a href={link("/incidents/")}><SymbolIcon name="Shield"/>{plan.site.open} open incidents now</a>}
 </div>
 <p>{present!=null&&!shift?present+" confirmed present in the staff register.":"Attendance unconfirmed for this period."}</p>
 {arrivals!=null&&!shift&&<p>{arrivals} visitor arrivals recorded.</p>}
 <p>{runtime===false?"Factory activity tracking is paused.":!av?.qualified_room_hours?measured.length?"Daily coverage unconfirmed.":"No verified observed activity.":av.qualified_room_hours+" hours with observed activity."}</p>
 <a href={setup[0]?.[1]||reports}>{setup[0]?.[0]||"Review report"} →</a></Panel>
 <Panel icon="Factory" title="Department views" action={<a href={operations}>Compare departments</a>}>
 <div id="areas" className={s.list}>
 {selected.map(r=>{
 const peaks=plot(room,group,shift,r.camera_id,Date.now()).filter(h=>h.peak!=null);
 return <a href="#activity" onClick={()=>{focus(r.camera_id);pick("")}} key={r.camera_id}><strong>{r.room}</strong>
 <small>{peaks.length?peaks.at(-1).label+" · "+peaks.at(-1).peak+" seen":"No count · Check hours"}</small>
 {!!slots.length&&<progress aria-label="Hours with observations" value={peaks.length} max={slots.length}/>}</a>})}
 {!selected.length&&sources?.filter(a=>group==="All areas"||({floor:"Production",stock:"Warehouse",loading:"Logistics",vehicles:"Logistics",flow:"Security"})[a.key]===group).map(a=><a key={a.key} href={cameras}><strong>{a.label}</strong><small>{a.status} · {a.selected} selected</small>{a.selected>0&&<progress aria-label="Recent coverage" max={a.selected} value={a.recent}/>}</a>)}
 {!selected.length&&<a href={cameras}>Check {group==="All areas"?"department":group.toLowerCase()} assignments ›</a>}
 </div></Panel>
 <Panel icon="Notifications" title={date===today?"Attention now":"Current alerts · live"} action={<a href={link("/notifications/")}>All alerts</a>}>
 <div className={s.list}>{alerts?.slice(0,5).map(a=><a key={a.kind+a.id} href={alertDestination(a,id,location.origin)?.href||link("/notifications/")}><strong>{a.title||a.kind}</strong>
 <small>{a.severity==="critical"?"Urgent":a.kind==="health"?"Check coverage":"Review"} · {Number.isFinite(Date.parse(a.created_at))?new Date(a.created_at).toLocaleString("en-GB",{timeZone:tz}):""}</small></a>)}
 {!alerts?.length&&<p>{!alerts?busy?"Checking alerts…":"Alerts unavailable":"No unread alerts requiring review"}</p>}
 {!!staff?.attendance.unresolved&&!shift&&<a href={people+"#staff-source"}>{staff.attendance.unresolved} {staff.attendance.unresolved===1?"attendance entry needs review":"attendance entries need review"}</a>}</div></Panel>
 <Panel icon="Site health" title="Monitoring coverage" action={<a href={cameras}>Camera plan</a>}>
 <div className={s.stats}>{[
 ["Mapped",rows?.length],["Selected views",rows?.filter(r=>r.monitored).length],["Recorders offline",coverage?.offline],
 ["Views with tracking",plan?.hasSettings&&runtime!=null&&rows.every(r=>r.restricted||!r.monitored||r.rules&&typeof settingsById.get(r.id)?.analytics_enabled==="boolean")?rows.filter(r=>r.activity).length:null],
 ["Hours expected",av?.expected_hours],["Hours with counts",av?.qualified_room_hours]
 ].map(([k,v])=><div key={k}><b data-empty={v==null}>{v??"Unknown"}</b><small>{k}</small></div>)}</div>
 <small>{coverage?.latest!=null?"Latest recorder check · "+new Date(coverage.latest).toLocaleString("en-GB",{timeZone:tz,day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):"Recorder check unavailable"}</small>
 <small>Activity hours · {date}</small></Panel>
 <Panel wide icon="Reports" title="Reports" action={<a href={reports}>Open selected day</a>}>
 <div id="review-history" className={s.history}>
 <strong>Site-wide coverage by 15-minute period</strong>
 {history?.status==="available"&&history.expected_intervals>0?<><progress aria-label="Complete site-wide periods" value={history.complete_intervals} max={history.expected_intervals}/>
 <small>{history.complete_intervals} complete · {history.saved_intervals-history.complete_intervals} incomplete · {history.expected_intervals-history.saved_intervals} missing</small>
 {!!history.views.length&&<details><summary>People observed by area · {history.views.length} {history.views.length===1?"view":"views"}</summary>
 <small>Each area shows its own peak. A partial period can still have observations.</small>{history.views.map(v=><p key={v.camera_id}>{v.label} · peak {v.peak} across {v.represented_intervals} intervals</p>)}</details>}</>:
 <small>{history?.status==="calendar_unconfirmed"?"Confirm operating hours":history?.status==="governed_source_required"?"Review the approved report":history?"No completed periods yet":"Coverage unavailable · refresh overview"}</small>}
 <strong>Week ending {weekEnd}</strong>
 {period?<><div className={s.week}>{period.days.slice().reverse().map(d=><a key={d.date} href={link("/reports/",{date:d.date,view:"yesterday"})} data-state={d.status} aria-label={d.date+" · "+d.status} title={d.status}>{d.date.slice(-2)}</a>)}</div>
 <small>{data.reviewed} reviewed · {period.saved_days-data.reviewed} without final results · {7-period.saved_days} missing{data.latest?" · Latest reviewed "+data.latest:""}</small></>:<small>Weekly review unavailable</small>}
 </div>
 <strong>{date} · {summary?.rows.length?summary.limited?"Limited observations · full day unknown":"Saved measurements":summary?"Business results unavailable":data.reportFailed?"Report unavailable":date===today?"Today · awaiting the daily report":"No saved report"}</strong>
 {!!summary?.rows.length&&<details><summary>Measurements for {date}</summary>
 {summary?.rows.map((r,i)=><p key={i}>{r.label} · {r.value} {r.unit} across {r.denominator} {/(images?|frames?|snapshots?)$/i.test(r.denominator_unit)?"observations":r.denominator_unit}</p>)}
 </details>}
 {av&&av.expected_hours>0&&<p>{av.qualified_room_hours} of {av.expected_hours} hours with observed activity · {av.expected_hours-av.saved_hours} without confirmed coverage</p>}
 {summary?.pairs.map((r,i)=><p key={i}>{r.label} · {r.current} vs {r.previous} {r.unit} on {summary.previousDate}</p>)}
 {brief.date&&brief.date!==date?<><strong><a href={link("/reports/",{date:brief.date,view:"yesterday"})}>Latest saved · {brief.date}</a></strong>
 {brief.limited&&<p>Limited observations · full day unknown</p>}
 {brief.rows.length?<details><summary>Earlier measurements</summary>{brief.rows.map((r,i)=><p key={i}>{r.label} · {r.value} {r.unit}</p>)}</details>:<p>Business results unavailable</p>}
 {brief.pairs.map((r,i)=><p key={i}>{r.label} · {r.current} vs {r.previous} {r.unit} on {brief.previousDate}</p>)}</>:<p>{busy?"Checking reports…":reportState==="failed"?"Earlier report unavailable.":reportState==="first-day"?"No scheduled business day has ended yet.":""}</p>}
 <p><a href={link("/people/",{overview:"factory"})}>Seven-day register review</a></p></Panel>
 <Panel icon="Insights" title="Management goals"><div id="goals" tabIndex={-1}/>
 <Targets id={id} options={dailyTargets(staff,history,period,summary)}/>
 <details><summary>Visit register goals</summary><ManagementGoals siteId={id}/></details>
 <p><a href={link("/business-profile/")}>Review factory priorities</a></p></Panel>
 </div></>}
 </main></div>
}
