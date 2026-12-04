"use client";
import {useEffect,useRef,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import styles from "../admin.module.css";
import {localMinute as local,rosterRange,repeatWindows,batchShiftSelection,confirmedRosterWrite} from "./roster-write-model.mjs";

const fmt=v=>v?new Date(v).toLocaleString():"Not recorded";
const defaultWindow=()=>({from:local(Date.now()-12*3600000),to:local(Date.now()+36*3600000)});
const initialChecklist={camera_availability:"unknown",recorder_availability:"unknown",pending_work:"unknown"};
const checklistLabels={camera_availability:"Camera availability",recorder_availability:"Recorder availability",pending_work:"Pending work checked"};
const segmentStatus=a=>a.cancelled_at?"Cancelled":a.released_at?"Administratively released (no check-out)":a.checked_out_at?(a.accepted_at?"Handover accepted":"Handover awaiting acceptance"):a.checked_in_at?"Declared check-in (check-out pending)":"Planned";
const actionLabel={check_in:"Record check-in",check_out:"Submit handover and check-out",accept_handover:"Accept handover",release_unclosed:"Release unclosed segment",cancel:"Cancel segment"};

export default function MonitoringRoster({site,role,identity,assignees=[]}){
 const supervisor=["platform","supervisor"].includes(role);
 const [window,setWindow]=useState(defaultWindow),[data,setData]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [shift,setShift]=useState(null),[segment,setSegment]=useState(null),[action,setAction]=useState(""),[reason,setReason]=useState(""),[checklist,setChecklist]=useState(initialChecklist),[tickets,setTickets]=useState([]);
 const [create,setCreate]=useState({label:"",start:"",end:"",required:"1",escalation:"",reason:""});
 const [repeat,setRepeat]=useState({count:"1",days:"1"});
 let repeatPreview=null,repeatError="";
 if(Number(repeat.count)>1){try{repeatPreview=repeatWindows(create.start,create.end,Number(repeat.count),Number(repeat.days));}catch(e){repeatError=e.message;}}
 const [batch,setBatch]=useState({ids:[],operator:"",reason:""});
 const [assign,setAssign]=useState({operator:"",start:"",end:"",reason:""}),[cancelReason,setCancelReason]=useState("");
 const live=useRef(true),seq=useRef(0),writeLock=useRef(false);
 const selected=data?.shifts?.find(s=>String(s.id)===String(shift)),a=selected?.segments?.find(s=>String(s.id)===String(segment));
 async function load(range=window){
  const n=++seq.current;setLoading(true);setError("");setData(null);setBatch({ids:[],operator:"",reason:""});setShift(null);setSegment(null);setAction("");setReason("");setTickets([]);
  try{
   const {from,to}=rosterRange(range.from,range.to,168);
   const r=await supabase().rpc("wl_monitoring_workspace",{p_site:site,p_from:from,p_to:to});
   if(!live.current||n!==seq.current)return false;
   if(r.error||r.data?.site_id!==site||r.data?.role!==role||!Array.isArray(r.data?.shifts))throw Error(r.error?say(r.error):"Roster scope could not be verified.");
   setData(r.data);return true;
  }catch(e){if(live.current&&n===seq.current)setError(e.message||"Roster unavailable.");return false;}
  finally{if(live.current&&n===seq.current)setLoading(false);}
 }
 useEffect(()=>{live.current=true;load();return()=>{live.current=false;seq.current++;};},[site]);
 async function save(name,args,receiptContext=selected?.id){
  if(writeLock.current)return;writeLock.current=true;setBusy(true);setError("");setNotice("");
  try{
   const r=await supabase().rpc(name,args);
   if(!live.current)return;
   if(r.error){setData(null);setError(r.error.code==="40001"?"Roster changed. Refresh before trying again.":"Write not confirmed. Load roster before retrying. "+say(r.error));return;}
   if(!confirmedRosterWrite(name,args,r.data,receiptContext)){setData(null);setError("Write receipt not confirmed. Load roster before retrying.");return;}
   const refreshed=await load();if(live.current)setNotice(refreshed?"Change saved. Review the refreshed roster before continuing.":"Change saved; roster refresh failed. Load roster before further changes.");
  }catch(e){if(live.current){setData(null);setError("Write not confirmed. Load roster before retrying.");}}
  finally{writeLock.current=false;if(live.current)setBusy(false);}
 }
 function timedWrite(name,args,start,end){
  try{const {from,to}=rosterRange(start,end,24);return save(name,{...args,p_start:from,p_end:to});}
  catch(e){setNotice("");setError(e.message);}
 }
 function selectShift(s){setShift(String(s.id));setSegment(null);setAction("");setReason("");setTickets([]);setCancelReason("");setAssign({operator:"",start:local(s.starts_at),end:local(s.ends_at),reason:""});}
 function selectSegment(s){setSegment(String(s.id));setAction("");setReason("");setChecklist({...initialChecklist});setTickets([]);}
 const allowed=a&&!a.cancelled_at&&!selected.cancelled_at?[
 ...(supervisor&&!a.checked_in_at&&!a.cancelled_at?["cancel"]:[]),
 ...(a.operator_id===identity&&!a.checked_in_at?["check_in"]:[]),
 ...(a.operator_id===identity&&a.checked_in_at&&!a.checked_out_at&&!a.released_at?["check_out"]:[]),
 ...(supervisor&&a.operator_id!==identity&&a.checked_out_at&&!a.accepted_at?["accept_handover"]:[]),
 ...(supervisor&&a.operator_id!==identity&&a.checked_in_at&&!a.checked_out_at&&!a.released_at?["release_unclosed"]:[])
 ]:[];
 const who=id=>id===identity?"You":assignees.find(x=>x.user_id===id)?.email||"Assigned staff";
 return <section className={styles.card} aria-label="Monitoring shift workspace">
  <h2>Monitoring shifts & handovers</h2><p>Explicit roster records and staff-declared check-ins. These are not attendance or proof of continuous monitoring. Times are shown in your browser's local timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone||"local"}). Ambiguous or nonexistent local times are not accepted.</p>
  <form className={styles.form} onSubmit={e=>{e.preventDefault();setNotice("");load();}}><div className={styles.formGrid}>
   <label className={styles.field}>From<input type="datetime-local" required value={window.from} disabled={busy} onChange={e=>setWindow({...window,from:e.target.value})}/></label>
   <label className={styles.field}>To<input type="datetime-local" required value={window.to} disabled={busy} onChange={e=>setWindow({...window,to:e.target.value})}/></label>
  </div><button disabled={busy||loading}>Load roster</button></form>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{loading&&<p role="status">Loading monitoring roster...</p>}
  {data&&<>
   <p><b>{data.open_tickets}</b> open tickets · <b>{data.ack_overdue}</b> overdue acknowledgments. Roster gaps refer only to configured requirements, not all site hours.</p>
   {!data.shifts.length&&<p>No shift requirements configured in this window. Required staffing is unknown.</p>}
   <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Shift / window</th><th>Required</th><th>Planned gaps</th><th>Current declared check-ins</th><th>Action</th></tr></thead><tbody>{data.shifts.map(s=><tr key={s.id}><td>{s.label}<br/><small>{fmt(s.starts_at)} – {fmt(s.ends_at)}{s.cancelled_at?" · Cancelled":""}</small></td><td>{s.required_operators}</td><td>{s.cancelled_at?"Cancelled":s.coverage_gaps.length?String(s.coverage_gaps.length)+" gap intervals":"No planned gaps"}</td><td>{s.current_declared_checkins??"Not current"}</td><td><button type="button" className="ghost small" disabled={busy} onClick={()=>selectShift(s)}>View shift</button></td></tr>)}</tbody></table></div>
   {supervisor&&<details><summary>Assign operator to multiple future shifts</summary><p>Select 2 to 14 visible future shift requirements. Full-shift assignments save together or none save. Existing overlap and authorization checks apply.</p><form className={styles.form} onSubmit={e=>{e.preventDefault();try{const windows=batchShiftSelection(data.shifts,batch.ids);save("wl_monitoring_assign_batch",{p_site:site,p_operator:batch.operator,p_shift_ids:windows.map(w=>w.id),p_reason:batch.reason},windows);}catch(e){setError(e.message);}}}>
    {data.shifts.filter(s=>!s.cancelled_at&&Date.parse(s.starts_at)>Date.now()).map(s=><label key={s.id}><input type="checkbox" disabled={busy} checked={batch.ids.includes(String(s.id))} onChange={e=>setBatch({...batch,ids:e.target.checked?[...batch.ids,String(s.id)]:batch.ids.filter(x=>x!==String(s.id))})}/> {s.label} ? {fmt(s.starts_at)} to {fmt(s.ends_at)}</label>)}
    <label className={styles.field}>Batch operator<select required value={batch.operator} onChange={e=>setBatch({...batch,operator:e.target.value})}><option value="">Choose authorized staff</option>{assignees.map(x=><option key={x.user_id} value={x.user_id}>{x.email||x.user_id}</option>)}</select></label>
    <label className={styles.field}>Batch assignment reason<input required minLength={4} maxLength={2000} value={batch.reason} onChange={e=>setBatch({...batch,reason:e.target.value})}/></label><button disabled={busy||batch.ids.length<2||batch.ids.length>14}>Assign selected shifts</button>
   </form></details>}
   {selected&&<div style={{marginTop:16}}>
    <h3>{selected.label}</h3><p>Escalation: {selected.escalation_note}</p>
    {selected.coverage_gaps.map((g,i)=><p key={i}>{fmt(g.from)} – {fmt(g.to)}: {g.planned} planned / {g.required} required.</p>)}
    {selected.segments.map(s=><div className={styles.row} key={s.id}><div><strong>{who(s.operator_id)}</strong><small>{fmt(s.starts_at)} – {fmt(s.ends_at)} | {segmentStatus(s)}{!s.currently_authorized?" | Access revoked":""}</small></div><button type="button" className="ghost small" disabled={busy} onClick={()=>selectSegment(s)}>View segment</button></div>)}
    {!selected.segments.length&&<p>No visible assignments.</p>}
    {a&&<div style={{marginTop:12}}><h3>Coverage segment #{a.id}</h3><p>{segmentStatus(a)} | Check-in: {fmt(a.checked_in_at)} | Check-out: {fmt(a.checked_out_at)}</p>
     {a.checklist&&<p>{Object.entries(a.checklist).map(([k,v])=>(checklistLabels[k]||k)+": "+v).join(" · ")}</p>}
     {a.handover_note&&<p>Handover: {a.handover_note} | Unresolved ticket references: {(a.handover_ticket_ids||[]).join(", ")||"None selected"}</p>}
     {a.acceptance_note&&<p>Supervisor review: {a.acceptance_note}</p>}{a.release_reason&&<p>Administrative release: {a.release_reason}</p>}
     {allowed.length>0&&<form className={styles.form} onSubmit={e=>{e.preventDefault();save("wl_monitoring_segment_action",{p_segment:String(a.id),p_revision:a.revision,p_action:action,p_reason:reason,p_checklist:action==="check_in"?checklist:null,p_ticket_ids:action==="check_out"?tickets:null});}}>
       <label className={styles.field}>Segment action<select required value={action} onChange={e=>{setAction(e.target.value);setReason("");setTickets([]);}}><option value="">Choose action</option>{allowed.map(k=><option key={k} value={k}>{actionLabel[k]}</option>)}</select></label>
       {action==="check_in"&&Object.entries(checklistLabels).map(([k,l])=><label className={styles.field} key={k}>{l}<select value={checklist[k]} onChange={e=>setChecklist({...checklist,[k]:e.target.value})}><option value="unknown">Unknown</option><option value="checked">Checked</option><option value="issue">Issue found</option></select></label>)}
       {action==="check_out"&&<><p>Link relevant unresolved tickets. The list shows up to 100; document additional work in the handover note.</p>{data.unresolved_tickets.map(t=><label key={t.id}><input type="checkbox" checked={tickets.includes(t.id)} onChange={e=>setTickets(e.target.checked?[...tickets,t.id]:tickets.filter(x=>x!==t.id))}/> #{t.id} · {t.severity} · {t.state}</label>)}</>}
       <label className={styles.field}>{action==="check_out"?"Handover note (unresolved work, coverage, escalation)":"Reason / review note"}<textarea required minLength={4} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||!action}>Save segment action</button>
     </form>}</div>}
    {supervisor&&!selected.cancelled_at&&<><h3>Assign coverage or relief</h3><p>Use non-overlapping segments to plan break and replacement coverage. Existing segment times cannot be silently overwritten.</p>
     <form className={styles.form} onSubmit={e=>{e.preventDefault();timedWrite("wl_monitoring_shift_assign",{p_shift:String(selected.id),p_operator:assign.operator,p_reason:assign.reason},assign.start,assign.end);}}>
      <label className={styles.field}>Assigned operator<select required value={assign.operator} onChange={e=>setAssign({...assign,operator:e.target.value})}><option value="">Choose authorized staff</option>{assignees.map(x=><option key={x.user_id} value={x.user_id}>{x.email||x.user_id}</option>)}</select></label>
      <div className={styles.formGrid}><label className={styles.field}>Coverage starts<input type="datetime-local" required value={assign.start} onChange={e=>setAssign({...assign,start:e.target.value})}/></label><label className={styles.field}>Coverage ends<input type="datetime-local" required value={assign.end} onChange={e=>setAssign({...assign,end:e.target.value})}/></label></div>
      <label className={styles.field}>Assignment reason<input required minLength={4} maxLength={2000} value={assign.reason} onChange={e=>setAssign({...assign,reason:e.target.value})}/></label><button disabled={busy}>Assign segment</button>
     </form>
     {new Date(selected.starts_at)>new Date()&&<form className={styles.form} onSubmit={e=>{e.preventDefault();save("wl_monitoring_shift_cancel",{p_shift:String(selected.id),p_reason:cancelReason});}}><label className={styles.field}>Cancel future shift reason<input required minLength={4} maxLength={2000} value={cancelReason} onChange={e=>setCancelReason(e.target.value)}/></label><button disabled={busy}>Cancel future shift</button></form>}
    </>}
   </div>}
   {supervisor&&<div style={{marginTop:16}}><h3>New shift requirement</h3><form className={styles.form} onSubmit={e=>{e.preventDefault();const args={p_site:site,p_label:create.label,p_required:Number(create.required),p_escalation:create.escalation,p_reason:create.reason};if(Number(repeat.count)===1)timedWrite("wl_monitoring_shift_create",args,create.start,create.end);else if(repeatPreview)save("wl_monitoring_shift_repeat",{...args,p_windows:repeatPreview});else setError(repeatError||"Invalid repeat plan.");}}>
    <label className={styles.field}>Shift label<input required minLength={2} maxLength={80} value={create.label} onChange={e=>setCreate({...create,label:e.target.value})}/></label>
    <div className={styles.formGrid}><label className={styles.field}>Shift starts<input type="datetime-local" required value={create.start} onChange={e=>setCreate({...create,start:e.target.value})}/></label><label className={styles.field}>Shift ends<input type="datetime-local" required value={create.end} onChange={e=>setCreate({...create,end:e.target.value})}/></label><label className={styles.field}>Required operators<input required type="number" min="1" max="20" value={create.required} onChange={e=>setCreate({...create,required:e.target.value})}/></label></div>
    <label className={styles.field}>Escalation contact / procedure<input required minLength={4} maxLength={240} value={create.escalation} onChange={e=>setCreate({...create,escalation:e.target.value})}/></label><label className={styles.field}>Plan approval reason<input required minLength={4} maxLength={2000} value={create.reason} onChange={e=>setCreate({...create,reason:e.target.value})}/></label><div className={styles.formGrid}><label className={styles.field}>Occurrences (including first)<input type="number" min="1" max="14" required value={repeat.count} onChange={e=>setRepeat({...repeat,count:e.target.value})}/></label><label className={styles.field}>Repeat cadence<select value={repeat.days} onChange={e=>setRepeat({...repeat,days:e.target.value})}><option value="1">Daily</option><option value="7">Weekly</option></select></label></div>
    {Number(repeat.count)>1&&<><p>All listed requirements are saved together or none are saved. Dates must be within 90 days; overlapping requirements are rejected. Assign operators separately. Load each relevant roster window after saving.</p>{repeatError?<p role="alert">{repeatError}</p>:<div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Start</th><th>End</th></tr></thead><tbody>{repeatPreview?.map(w=><tr key={w.from}><td>{fmt(w.from)}</td><td>{fmt(w.to)}</td></tr>)}</tbody></table></div>}</>}
    <button disabled={busy||(Number(repeat.count)!==1&&!repeatPreview)}>{Number(repeat.count)>1?"Create repeated shift requirements":"Create shift requirement"}</button>
   </form></div>}
  </>}
 </section>;
}
