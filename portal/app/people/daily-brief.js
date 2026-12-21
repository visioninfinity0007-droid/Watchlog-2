"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {Notice,Loading} from "../owner/ui";
import {validAttendanceDay,attendanceKinds} from "../reports/attendance-report-model.mjs";
import {buildPlan,uses} from "../analytics/cameras/plan.mjs";
import FactoryWeek from "./factory-week";
import s from "./daily-brief.module.css";

const count=x=>Number.isSafeInteger(x)&&x>=0;
function observations(data,site,date){
 if(!data||data.from!==date||data.to!==date||("site_id" in data&&data.site_id!==site)||
  ![data.views,data.faces_clear,data.named,data.unsure,data.visitors].every(count)||
  data.named+data.unsure+data.visitors>data.faces_clear||(!data.views&&data.faces_clear))return null;
 return data;
}
const tasks=["attendance","flow","visitors","vehicles","loading","floor"];
export default function DailyBrief({day,categories,revision,factory=false,validate,siteName}){
 const {date,site_id:site}=day;
 const [data,set]=useState(null),[attempt,retry]=useState(0);
 useEffect(()=>{
  let live=true;set(null);
  async function read(name,args,parse){
   try{const r=await supabase().rpc(name,args);return r.error?null:parse(r.data)}catch{return null}
  }
  Promise.all([
   read("wl_my_staff_attendance_day",{p_site:site,p_date:date},d=>validAttendanceDay(d,site,date)?d:null),
   read("wl_my_people_recognition",{p_site_id:site,p_from:date,p_to:date},d=>observations(d,site,date)),
   read("wl_recorder_board",{p_site:site},b=>buildPlan(b,null,site))
  ]).then(([staff,rec,board])=>{if(live)set({staff,rec,rows:board?.rows,board})});
  return()=>{live=false};
 },[site,date,attempt,revision]);
 useEffect(()=>{if(factory&&data&&location.hash==="#operations")document.getElementById("operations")?.scrollIntoView()},[factory,data]);
 if(!data)return <Loading label="Checking attendance, observations and camera locations"/>;
 const {staff,rec,rows}=data;
 const a=staff?.attendance.status==="not_confirmed"?null:staff?.attendance;
 const groups=Object.entries(categories).map(([key,label])=>{
  const visits=day.records.filter(r=>r.category===key);
  return {label,n:visits.length,pending:visits.filter(r=>!r.departed_at).length};
 }).filter(x=>x.n);
 const plan=k=>"/analytics/cameras/?"+new URLSearchParams({site,use:k});
 const next=day.open_visits?["Reception",day.status==="closed"?"Review missing departures with the register owner. The day is closed.":"Check missing departures against the gate log.","#recorded-visits"]:
 !staff?["Attendance","Retry the attendance check before drawing conclusions.","#brief-check"]:
 !a?["HR",staff.source_enabled?"Check whether a register is available for this date.":"Ask the site owner to confirm the official attendance source.","#staff-source"]:
 a.unresolved?["HR","Reconcile unresolved entries with the approved register.","#staff-source"]:
 day.calendar_state!=="scheduled"?["Site owner","Confirm working hours and shifts before comparing activity.","/business-profile/?site="+encodeURIComponent(site)]:
 day.status!=="closed"?["Reception","Check register completeness before closing.","#register-closing"]:
 day.completeness!=="reviewed"?["Reception","Review the incomplete register with the site owner.","#register-closing"]:
 ["Site lead","Confirm the gate direction and check for overlapping views.",plan("flow")];
 return <article className={s.brief} aria-label="Daily People brief">
  <header><h2>{factory?"Workforce and operations":"Daily People brief"} · {date}</h2>
   <button id="brief-check" type="button" className="ow-btn small quiet" onClick={()=>{set(null);retry(x=>x+1)}}>Recheck sources</button></header>
  <p>Working summary for {day.timezone||"site time"}. Register dates and camera calendar days can differ across midnight.</p>
  {factory&&<div>
    <p>{day.calendar_state==="scheduled"?"Operating calendar scheduled. Confirm shift records separately.":"Operating hours unconfirmed. Shift exceptions and comparisons are unavailable."}</p>
    <nav className="ow-next" aria-label="Factory review">
     <a href="#operations">Operations</a>
     <a href={"/incidents/?site="+encodeURIComponent(site)}>Security today</a>
     <a href={"/reports/?"+new URLSearchParams({site,date,view:"yesterday"})}>Report for {date}</a>
     <a href={"/business-profile/?site="+encodeURIComponent(site)}>Hours and shifts</a>
    </nav>
   </div>}
  <div className={s.next}><strong>First action · {next[0]}</strong><a href={next[2]}>{next[1]}</a></div>
  <div className={s.columns}>
   <section><h3>Visits by category</h3>
    {groups.length?groups.map(g=><div key={g.label}><strong>{g.label} · {g.n}</strong><p>{g.n-g.pending} recorded departures · {g.pending} still unconfirmed</p></div>):<p>No visits recorded. Actual footfall is unknown.</p>}
    <a href="#recorded-visits">Inspect the register</a>
   </section>
   <section><h3>Staff attendance</h3>
    {!staff?<Notice tone="warn">Attendance could not be verified. Recheck sources.</Notice>:!a?<p>{staff.source_enabled?"No confirmed attendance for this date.":"No approved attendance source is enabled."}</p>:<>
     <strong>{a.confirmed_present} present of {a.scheduled} scheduled</strong>
     <p>{a.confirmed_absent} confirmed absent · {a.unresolved} unresolved</p>
     <p>{attendanceKinds[a.source_kind]} · Revision {a.revision}</p>
     {a.source_revision!==staff.source_revision&&<p>Recorded under an earlier source revision.</p>}
    </>}
    <a href="#staff-source">Check attendance source</a>
   </section>
   <section><h3>Camera observations</h3>
    {!rec?<Notice tone="warn">Observations unavailable for this date. Recheck sources.</Notice>:!rec.views?<p>No saved views confirmed. Activity is unknown.</p>:<>
      <strong>{rec.visitors} unidentified sightings</strong>
      <p>{rec.unsure} uncertain · {rec.named} suggested matches</p>
      <p>Repeated sightings can include the same person. They cannot confirm visits, headcount or hours worked.</p>
    </>}
    <a href={"/people/?"+new URLSearchParams({site,date,tab:"today"})}>Inspect this calendar day</a>
   </section>
  </div>
  {factory&&<FactoryWeek day={day} validate={validate} siteName={siteName} staff={staff} board={data.board}/>}
  {factory&&<Operations board={data.board} site={site} plan={plan}/>}
  <h3>Where to check now</h3>
  <p>Current location suggestions only. Confirm each view on site. The selected date’s results are separate.</p>
  {!rows?<Notice>Camera locations unavailable. Recheck sources.</Notice>:<div className={s.tasks}>{tasks.map(k=>{
    const list=rows.filter(c=>!c.restricted&&c.labels.includes(k));
    if(k==="attendance")list.sort((a,b)=>Number(b.clock)-Number(a.clock));
    return <a key={k} href={plan(k)}><strong>{uses[k][0]}</strong>
     {list.slice(0,2).map(c=><span key={c.id}>R{c.number} · Ch {c.channel} · {c.name} · {c.monitored?"Selected":"Not selected"}</span>)}
     {!list.length?<span>Confirm a location</span>:list.length>2?<span>See all {list.length} candidates</span>:null}</a>
  })}</div>}
 </article>
}

function Operations({board,site,plan}){
 const rows=board?.rows?.filter(c=>!c.restricted);
 const open=board?.site?.open;
 return <section id="operations">
  <h2>Factory operations</h2>
  <p>Use these checks to investigate the selected day. Current camera settings cannot establish past activity.</p>
  <div className={s.columns}>{[
   ["floor","Production areas","Confirm department boundaries and compare activity with the shift log. Output requires production records."],
   ["loading","Warehouse and dispatch","Match loading times to dispatch slips before confirming goods movement."],
   ["vehicles","Vehicles and parking","Confirm gate directions and parking boundaries before comparing arrivals or dwell time."]
  ].map(([key,title,body])=>{
    const candidates=rows?.filter(c=>c.labels.includes(key));
    return <section key={key}><h3>{title}</h3>
     <strong>{!candidates?"Locations unavailable":!candidates.length?"Location unconfirmed":candidates.filter(c=>c.monitored).length+" of "+candidates.length+" possible views selected"}</strong>
     <p>{body}</p><a href={plan(key)}>Review {title.toLowerCase()}</a>
    </section>
  })}</div>
  <h3>Security and reliability now</h3>
  <p>{count(open)?open+" open or acknowledged incidents.":"Incident count unconfirmed."} {rows?.length?rows.filter(c=>c.recent).length+" of "+rows.length+" eligible views have recent evidence. This does not confirm full coverage.":"Recent coverage unavailable."}</p>
  <nav className="ow-next" aria-label="Investigate factory operations"><a href={"/incidents/?site="+encodeURIComponent(site)}>Review incidents</a><a href={"/site-health/?site="+encodeURIComponent(site)}>Check connections</a></nav>
 </section>
}
