"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Loading,Notice,Empty} from "../owner/ui";
import {validCalendar,validWindows,weekPreview} from "./calendar-model.mjs";
import FactorySetup from "./factory-setup";
import styles from "./settings.module.css";
const nextDate=s=>{const d=new Date(s+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)};
const time=n=>String(Math.floor((n%1440)/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
const minutes=s=>{const [h,m]=s.split(":").map(Number);return h*60+m};
const newWindow=()=>({start:540,end:1020,label:"Operating hours"});
function Windows({value,onChange,disabled,unconfirmed=false}){
 const update=(i,p)=>onChange(value.map((w,n)=>n===i?{...w,...p}:w));
 return <div style={{display:"grid",gap:8}}>
 {!value.length&&<p className="ow-muted" style={{margin:0}}>{unconfirmed?"No hours entered":"Closed"}</p>}
 {value.map((w,i)=><fieldset key={i} disabled={disabled} style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"end",border:"1px solid var(--ow-line,#ddd)",padding:10,minWidth:0}}>
 <legend>Interval {i+1}</legend>
 <label>Label <input maxLength={60} value={w.label||""} onChange={e=>update(i,{label:e.target.value})}/></label>
 <label>Opens <input type="time" value={time(w.start)} onChange={e=>{if(e.target.value)update(i,{start:minutes(e.target.value)})}}/></label>
 <label>Closes <input type="time" value={time(w.end)} onChange={e=>{if(e.target.value)update(i,{end:minutes(e.target.value)+(w.end>=1440?1440:0)})}}/></label>
 <label><input type="checkbox" checked={w.end>=1440} onChange={e=>update(i,{end:(w.end%1440)+(e.target.checked?1440:0)})}/> Next day</label>
 <button type="button" className="ow-btn quiet" onClick={()=>onChange(value.filter((_,n)=>i!==n))}>Remove interval</button>
 </fieldset>)}
 {!disabled&&value.length<12&&<button type="button" className="ow-btn quiet" onClick={()=>onChange([...value,newWindow()])}>Add operating interval</button>}
 </div>;
}
function CalendarEditor({siteId,data,onSaved}){
 const minimum=nextDate(data.local_date);
 const firstDate=data.effective_from&&data.effective_from>minimum?data.effective_from:minimum;
 const [date,setDate]=useState(firstDate),[weekly,setWeekly]=useState(data.weekly||{}),[exceptions,setExceptions]=useState(data.exceptions||{}),[exception,setException]=useState(firstDate),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const locked=busy||!data.can_edit;
 const entries=Object.entries(exceptions).filter(([day])=>day>=date).sort(([a],[b])=>a.localeCompare(b));
 const days=weekPreview(weekly);
 const changed=weekly!==data.weekly||exceptions!==data.exceptions;
 const unconfirmed=!data.revision;
 const invalid=days.some(d=>d.error)||entries.some(([,xs])=>!validWindows([...xs].sort((a,b)=>a.start-b.start)));
 async function save(){
  if(locked||invalid||!date||date<firstDate)return;
  setBusy(true);setError("");
  const sort=xs=>[...xs].sort((a,b)=>a.start-b.start);
  try{
   const r=await supabase().rpc("wl_save_business_calendar",{p_site_id:siteId,p_expected_revision:data.revision,p_effective_from:date,p_weekly:Object.fromEntries(Object.entries(weekly).map(([k,v])=>[k,sort(v)])),p_exceptions:Object.fromEntries(entries.map(([k,v])=>[k,sort(v)]))});
   if(r.error||!validCalendar(r.data,siteId)||r.data.revision!==data.revision+1||r.data.effective_from!==date)throw r.error||Error("Unexpected site response");
   onSaved(r.data);
  }catch(e){setError(e?.code==="40001"?"This calendar was changed elsewhere. Reload Settings before saving.":e?.code==="22023"?"Check for overlapping or invalid intervals, and confirm all dates are within the allowed future range.":"Save unconfirmed. Reload Settings to check before trying again.")}
  finally{setBusy(false)}
 }
 return <>
 <p role="status"><strong>{changed?"Unsaved schedule":data.revision?"Approved from "+data.effective_from:"Hours unconfirmed"}</strong> · {data.timezone}</p>
 <p className="ow-muted">{unconfirmed?"Confirm working days. Empty days will close on approval.":"Gaps are breaks. +1 means next day."}</p>
 {!data.can_edit&&<Notice>Only an owner or administrator can approve calendar changes.</Notice>}
 <label>Effective from <input type="date" value={date} min={firstDate} disabled={locked} onChange={e=>setDate(e.target.value)}/></label>
 <div className={styles.week} role="group" aria-label="Weekly shift preview">
 {days.map(({name,items,error},i)=><details key={name}>
  <summary>
   <span>{name}</span>
   <span className={styles.timeline} aria-hidden="true">{!error&&items.map(w=><i key={w.start} style={{left:w.start/14.4+"%",width:(Math.min(1440,w.end)-w.start)/14.4+"%"}}/>)}</span>
   <span>{error||(items.length?items.map(w=>time(w.start)+"–"+time(w.end)+(w.end>=1440?" +1":"")).join(" · "):unconfirmed?"Not set":"Closed")}</span>
  </summary>
  <Windows value={weekly[i+1]||[]} disabled={locked} unconfirmed={unconfirmed} onChange={v=>setWeekly({...weekly,[i+1]:v})}/>
 </details>)}
 </div>
 <h3>Holidays and exceptional hours</h3>
 <p className="ow-muted">A date-specific schedule replaces that weekday. No intervals means closed. Earlier exceptions remain in their historical calendar version.</p>
 {!locked&&<div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"end"}}><label>Exception date <input type="date" value={exception} min={date} onChange={e=>setException(e.target.value)}/></label><button type="button" className="ow-btn quiet" disabled={!exception||exception<date||Object.hasOwn(exceptions,exception)} onClick={()=>setExceptions({...exceptions,[exception]:[]})}>Add closed or exceptional day</button></div>}
 {entries.map(([day,v])=><details key={day} style={{padding:"10px 0"}}><summary>{day} · {v.length?v.length+" interval(s)":"Closed"}</summary><Windows value={v} disabled={locked} onChange={xs=>setExceptions({...exceptions,[day]:xs})}/>{!locked&&<button type="button" className="ow-btn quiet" onClick={()=>setExceptions(Object.fromEntries(Object.entries(exceptions).filter(([k])=>k!==day)))}>Use ordinary weekday instead</button>}</details>)}
 {invalid&&<Notice tone="warn">Check overlapping or invalid shifts, including holiday hours.</Notice>}
 {error&&<Notice tone="bad">{error}</Notice>}
 {data.can_edit&&<button className="ow-btn" type="button" disabled={invalid||!date||date<firstDate||busy} onClick={save}>{busy?"Saving…":"Approve operating calendar"}</button>}
 </>;
}
export default function BusinessCalendar({siteId}){
 const [attempt,retry]=useState(0);
 const [state,setState]=useState({site:null,data:null,error:false});
 useEffect(()=>{let live=true;if(!siteId)return;setState({site:null,data:null,error:false});
 supabase().rpc("wl_my_business_calendar",{p_site_id:siteId}).then(r=>{if(live)setState({site:siteId,data:r.data,error:!!r.error||!validCalendar(r.data,siteId)})}).catch(()=>{if(live)setState({site:siteId,data:null,error:true})});
 return()=>{live=false};},[siteId,attempt]);
 useEffect(()=>{
  if(state.site===siteId&&location.hash==="#operating-calendar")document.getElementById("operating-calendar")?.scrollIntoView({block:"center"});
 },[siteId,state.site]);
 if(!siteId)return null;
 return <><FactorySetup key={siteId} site={siteId} calendar={state}/><Section id="operating-calendar" title="Operating calendar" note="Working days, shifts, breaks and exceptions for this site.">
 {state.saved&&state.site===siteId&&<Notice tone="ok">Calendar saved. Existing reports are unchanged.</Notice>}
 {state.site!==siteId?<Loading label="Loading the operating calendar"/>:state.error?<Empty title="Operating calendar unavailable"><button type="button" className="ow-btn quiet" onClick={()=>retry(x=>x+1)}>Retry calendar</button></Empty>:<CalendarEditor key={siteId+":"+state.data.revision} siteId={siteId} data={state.data} onSaved={data=>setState({site:siteId,data,error:false,saved:true})}/>}
 </Section></>;
}
