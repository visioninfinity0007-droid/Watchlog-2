"use client";
import s from "./daily-brief.module.css";
import {attendanceBalance} from "./attendance-balance.mjs";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "../owner/ui";
import {attendanceKinds,attendanceReference,validAttendanceCounts,validAttendanceDay} from "../reports/attendance-report-model.mjs";
function AttendanceSummary({data}){
 const a=data.attendance;
 if(a.status==="not_confirmed")return <p role="status">No confirmed attendance for this date.</p>;
 const amounts=[["Present",a.confirmed_present],["Absent",a.confirmed_absent],["Unresolved",a.unresolved]];
 return <figure className={s.staffFigure} aria-label="Attendance from the register">
   <figcaption><strong>{a.scheduled} scheduled</strong> · {a.date}</figcaption>
   {a.scheduled>0&&<div aria-hidden="true" className={s.staffBar}>
    {amounts.map(([label,n])=><span key={label} style={{width:100*n/a.scheduled+"%"}}/>)}
   </div>}
   <dl>{amounts.map(([label,n])=><div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>
   <small>{attendanceKinds[a.source_kind]} · Revision {a.revision}</small>
   {a.source_revision!==data.source_revision&&<p>Recorded under an earlier source.</p>}
 </figure>
}
const fresh=()=>({scheduled:"",present:"",absent:"",unresolved:"",ref:""});
const num=s=>/^\d{1,6}$/.test(s)?Number(s):NaN;
export default function StaffAttendanceRegister({siteId,date,role,onChange}){
 const [data,setData]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState(""),[refresh,setRefresh]=useState(0);
 const [kind,setKind]=useState("attendance_system"),[from,setFrom]=useState(date),[sourceRef,setSourceRef]=useState(""),[attest,setAttest]=useState(false),[entry,setEntry]=useState(fresh);
 useEffect(()=>{let active=true;setData(null);setError("");setEntry(fresh());setAttest(false);setSourceRef("");
  supabase().rpc("wl_my_staff_attendance_day",{p_site:siteId,p_date:date}).then(r=>{
   if(!active)return;if(r.error||!validAttendanceDay(r.data,siteId,date)){setError("Attendance source could not be verified.");return;}
   setData(r.data);setKind(r.data.source_kind||"attendance_system");setFrom(r.data.valid_from||date);
  }).catch(()=>{if(active)setError("Attendance source could not be loaded.");});return()=>{active=false};
 },[siteId,date,refresh]);
 const d=validAttendanceDay(data,siteId,date)?data:null;
 const counts=[entry.scheduled,entry.present,entry.absent,entry.unresolved].map(num);
 const balance=attendanceBalance(counts);
 async function approve(e,enabled){
  e.preventDefault();if(busy||!d?.can_approve||role!=="owner"||!attendanceReference(sourceRef)||!attest||!Object.hasOwn(attendanceKinds,kind)||!from)return;
  if(!confirm(enabled?"Approve this non-camera source for aggregate staff attendance processing from the selected date? Confirm your authority, privacy permissions and applicable retention arrangements.":"Disable further attendance entries from this approved source? Previously recorded reports are retained."))return;
  setBusy(true);setError("");setMessage("");
  try{const r=await supabase().rpc("wl_approve_staff_attendance_source",{p_site:siteId,p_expected:d.source_revision,p_kind:kind,p_enabled:enabled,p_from:from,p_ref:sourceRef});
   if(r.error||r.data?.site_id!==siteId||r.data?.source_revision!==d.source_revision+1||r.data?.source_enabled!==enabled)throw Error();
   setMessage(enabled?"Attendance source approved.":"Attendance source disabled for new entries.");onChange?.();setRefresh(n=>n+1);
  }catch{setError("Approval could not be confirmed. Refresh before retrying.");setData(null);}finally{setBusy(false);}
 }
 async function save(e){
  e.preventDefault();if(busy||!d?.can_record||!validAttendanceCounts(...counts)||!attendanceReference(entry.ref))return;
  if(!confirm("Record these reconciled counts from the approved attendance source for "+date+"? Do not use camera sightings or estimates. Unresolved records remain separate."))return;
  setBusy(true);setError("");setMessage("");
  const expected=d.attendance.revision||0;
  try{const r=await supabase().rpc("wl_record_staff_attendance_day",{p_site:siteId,p_date:date,p_source_revision:d.source_revision,p_expected:expected,p_ref:entry.ref,p_scheduled:counts[0],p_present:counts[1],p_absent:counts[2],p_unresolved:counts[3]});
   const b=r.data;if(r.error||b?.site_id!==siteId||b?.date!==date||b?.source_revision!==d.source_revision||b?.revision!==expected+1||[b.scheduled,b.confirmed_present,b.confirmed_absent,b.unresolved].some((v,i)=>v!==counts[i])||!validAttendanceDay({...d,attendance:b},siteId,date))throw Error();
   setMessage("Source-supplied attendance revision recorded.");onChange?.();setRefresh(n=>n+1);
  }catch{setError("Attendance write could not be confirmed. Refresh before retrying.");setData(null);}finally{setBusy(false);}
 }
 return <Section title="Approved staff attendance source" note="Use register totals only. Never enter camera estimates.">
  <button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh attendance source</button>
  {error&&<Notice tone="bad">{error}</Notice>}{message&&<Notice>{message}</Notice>}
  {!d?(error?null:<p role="status">Checking attendance…</p>):<>
   <AttendanceSummary data={d}/>
   <p>{d.source_enabled?attendanceKinds[d.source_kind]+" · From "+d.valid_from:d.can_approve&&role==="owner"?"Choose an approved source to start.":"Ask the account owner to approve an attendance source."}</p>
   {d.can_approve&&role==="owner"&&<details><summary>Approve or revise attendance source</summary><form className="ow-form" onSubmit={e=>approve(e,true)}>
    <label className="ow-field">Source type<select value={kind} disabled={busy} onChange={e=>setKind(e.target.value)}>{Object.entries(attendanceKinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    <label className="ow-field">Earliest authorized date<input type="date" required value={from} disabled={busy} onChange={e=>setFrom(e.target.value)}/></label>
    <label className="ow-field">Approval reference (UUID)<input required value={sourceRef} disabled={busy} onChange={e=>setSourceRef(e.target.value.trim())} autoComplete="off"/></label>
    <label><input type="checkbox" checked={attest} disabled={busy} onChange={e=>setAttest(e.target.checked)}/> I confirm authorization, privacy permissions, and retention arrangements for this aggregate source and date range.</label>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button className="ow-btn" type="submit" disabled={busy||!attest||!attendanceReference(sourceRef)}>Approve attendance source</button>{d.source_enabled&&<button className="ow-btn quiet" type="button" disabled={busy||!attest||!attendanceReference(sourceRef)} onClick={e=>approve(e,false)}>Disable attendance source</button>}</div>
   </form></details>}
   {d.can_record?<form className="ow-form" onSubmit={save}><h3>Record source attendance for {date}</h3><p>Enter all four counts, including zeros. Corrections leave saved reports unchanged.</p><div className={s.entryGrid}>
    {Object.entries({scheduled:"Scheduled staff records",present:"Source-confirmed present",absent:"Source-confirmed absent",unresolved:"Unresolved staff records"}).map(([k,label])=><label className="ow-field" key={k}>{label}<input type="number" required min="0" max="100000" step="1" value={entry[k]} disabled={busy} onChange={e=>setEntry(v=>({...v,[k]:e.target.value}))}/></label>)}
    </div>
    <p role="status">{balance?balance.label:"Enter all four counts to check the total."}</p>
    <label className="ow-field">Source reconciliation reference (UUID)<input required value={entry.ref} disabled={busy} onChange={e=>setEntry(v=>({...v,ref:e.target.value.trim()}))} autoComplete="off"/></label>
    <button type="submit" className="ow-btn" disabled={busy||!validAttendanceCounts(...counts)||!attendanceReference(entry.ref)}>Record attendance revision</button>
   </form>:d.source_enabled?<p>{date<d.valid_from?"Choose a date within the approved period.":"Entries require a completed, scheduled day."} <a href={"/settings/?site="+encodeURIComponent(siteId)}>Check calendar</a></p>:null}
  </>}
 </Section>;
}
