"use client";
import {useEffect,useState,useRef} from "react";
import {supabase,say} from "../../../lib/supabase";
import {AdminNav} from "../admin-shell";
import styles from "../admin.module.css";
const label=s=>String(s||"").replaceAll("_"," ");
const active=["created","assigned","acknowledged","in_progress","escalated","deferred","reopened"];
const fmt=v=>v?new Date(v).toLocaleString():"Not recorded";
function actions(t,user,role,platformRole){
 const sup=role==="platform"||role==="supervisor", mine=t.assignee===user;
 const a=[];
 if(sup&&active.includes(t.state)) a.push("assign","escalate","defer");
 if(t.state==="assigned"&&mine)a.push("acknowledge");
 if(t.state==="acknowledged"&&mine)a.push("start");
 if(t.state==="in_progress"&&mine)a.push("submit");
 if(sup&&t.state==="resolution_submitted"&&t.submitted_by!==user)a.push("verify","reject");
 if(sup&&t.state==="verified"&&t.verified_by===user)a.push("close");
 if(sup&&t.state==="closed")a.push("reopen");
 if(platformRole==="platform_owner"&&active.includes(t.state))a.push("cancel");
 return a;
}
export default function TicketOperations(){
 const [identity,setIdentity]=useState(null),[admin,setAdmin]=useState(null),[sites,setSites]=useState([]),[site,setSite]=useState(""),[data,setData]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[filter,setFilter]=useState("all"),[selected,setSelected]=useState(null),[history,setHistory]=useState(null),[action,setAction]=useState(""),[reason,setReason]=useState(""),[assignee,setAssignee]=useState(""),[incident,setIncident]=useState(""),[createReason,setCreateReason]=useState(""),[ack,setAck]=useState("15"),[resolution,setResolution]=useState("120"),[staffId,setStaffId]=useState(""),[staffRole,setStaffRole]=useState("operator"),[staffReason,setStaffReason]=useState("");
 const [alerts,setAlerts]=useState(null),[alertError,setAlertError]=useState("");
 const seq=useRef(0),hs=useRef(0);
 async function load(id){
  const n=++seq.current;hs.current++;
  setLoading(true);setData(null);setAlerts(null);setAlertError("");setError("");setSelected(null);setHistory(null);setAction("");setReason("");setAssignee("");setIncident("");setStaffId("");setStaffReason("");setCreateReason("");
  const [r,a]=await Promise.all([supabase().rpc("wl_ticket_workspace",{p_site:id}),supabase().rpc("wl_my_ticket_alerts")]);
  if(n!==seq.current)return;
  if(r.error)setError(say(r.error));else setData(r.data);if(a.error)setAlertError("Internal alerts are unavailable.");else setAlerts(a.data||[]);setLoading(false);
 }
 useEffect(()=>{let cancelled=false;(async()=>{
  const sb=supabase(),{data:{session}}=await sb.auth.getSession();
  if(cancelled)return;if(!session){location.replace("/login/");return;}
  const [me,list]=await Promise.all([sb.rpc("wl_platform_me"),sb.rpc("wl_ticket_workspace")]);
  if(cancelled)return;
  setIdentity(session.user.id);if(me.data?.role)setAdmin(me.data);
  if(list.error){setError(say(list.error));setLoading(false);return;}
  const rows=list.data?.sites||[];setSites(rows);
  if(rows.length){setSite(rows[0].site_id);await load(rows[0].site_id);}else setLoading(false);
 })();return()=>{cancelled=true;seq.current++;hs.current++;};},[]);
 async function choose(t){const n=++hs.current;setSelected(t.id);setHistory(null);setAction("");setReason("");setAssignee("");const r=await supabase().rpc("wl_ticket_history",{p_ticket:t.id});if(n!==hs.current)return;if(r.error)setError(say(r.error));else setHistory(r.data);}
 async function write(name,args){
  if(busy)return;
  setBusy(true);setError("");setNotice("");
  try{const r=await supabase().rpc(name,args);if(r.error){setError(r.error.code==="40001"?"Ticket changed. Refresh and try again.":say(r.error));return;}
   await load(site);setNotice("Change saved.");
  }finally{setBusy(false);}
 }
 async function readAlert(id){
  if(busy)return;setBusy(true);setAlertError("");
  try{const r=await supabase().rpc("wl_my_ticket_alert_read",{p_alert:String(id)});if(r.error||r.data!==true){setAlertError("Alert could not be marked read.");return;}const a=await supabase().rpc("wl_my_ticket_alerts");if(a.error)setAlertError("Internal alerts are unavailable.");else setAlerts(a.data||[]);}
  finally{setBusy(false);}
 }
 const rows=data?.tickets||[],t=rows.find(x=>x.id===selected),sup=["platform","supervisor"].includes(data?.role);
 const late=x=>!["closed","cancelled"].includes(x.state)&&((!x.acknowledged_at&&new Date(x.ack_due_at)<new Date())||new Date(x.resolution_due_at)<new Date());
 const visible=rows.filter(x=>filter==="all"||(filter==="overdue"?late(x):x.state===filter));
 return <div className={admin?"ow ow-admin":"ow"}>{admin&&<AdminNav active="Tickets" admin={admin}/>}<main id="main" className={admin?"ow-main":styles.staffMain}>
  <div className={styles.head}><div><div className={styles.role}>Monitoring operations</div><h1>Ticket management</h1><p>Assign and resolve validated incidents. Ticket closure requires independent verification.</p></div><div className={styles.actions}><button disabled={busy||loading||!site} onClick={()=>load(site)}>Refresh</button>{!admin&&identity&&<button onClick={async()=>{await supabase().auth.signOut();location.replace("/login/");}}>Sign out</button>}</div></div>
  {error&&<div className="notice bad" role="alert">{error}</div>}{notice&&<p role="status">{notice}</p>}
  <div className={styles.toolbar}><label>Site <select value={site} disabled={busy||loading} onChange={e=>{setSite(e.target.value);setNotice("");load(e.target.value);}}>{sites.map(s=><option key={s.site_id} value={s.site_id}>{s.tenant} / {s.site}</option>)}</select></label><label>Filter <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All states</option><option value="overdue">Overdue</option>{[...active,"resolution_submitted","verified","closed","cancelled"].map(s=><option key={s} value={s}>{label(s)}</option>)}</select></label></div>
  {loading&&<p role="status">Loading tickets...</p>}{!loading&&!sites.length&&!error&&<p>No site assignments are available for this account.</p>}
  {data&&<><section className={styles.card}><h2>Internal ticket alerts</h2><p>Assignment, escalation and deadline alerts for your account and this site. Reading an alert is not ticket acknowledgment or device delivery.</p>{alertError&&<p role="alert">{alertError}</p>}{alerts===null&&!alertError?<p role="status">Loading alerts...</p>:alerts&&<>{alerts.filter(a=>a.site_id===site).map(a=><div className={styles.row} key={a.id}><div><strong>#{a.ticket_id} ? {label(a.kind)}</strong><small>{fmt(a.created_at)} | {a.read_at?"Read":"Unread"}</small></div><div className={styles.actions}>{rows.some(t=>String(t.id)===String(a.ticket_id))&&<button className="ghost small" disabled={busy} onClick={()=>choose(rows.find(t=>String(t.id)===String(a.ticket_id)))}>View ticket</button>}{!a.read_at&&<button className="ghost small" disabled={busy} onClick={()=>readAlert(a.id)}>Mark read</button>}</div></div>)}{!alerts.some(a=>a.site_id===site)&&<p>No active alerts for this site in the returned queue.</p>}</>}</section><section className={styles.card}><h2>Ticket queue</h2><p>Showing {visible.length} of {rows.length} returned tickets (up to 200).</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Ticket</th><th>Severity</th><th>Status</th><th>Resolution due</th><th>Action</th></tr></thead><tbody>{visible.map(x=><tr key={x.id}><td>#{x.id}<div className="muted">Incident #{x.source_incident_id}</div></td><td>{label(x.severity)}</td><td>{label(x.state)}{late(x)&&<div className={styles.bad}>Overdue</div>}</td><td>{fmt(x.resolution_due_at)}</td><td><button className="ghost small" disabled={busy} onClick={()=>choose(x)}>Open</button></td></tr>)}</tbody></table>{!visible.length&&<p>No matching tickets in the returned queue.</p>}</div></section>
  {t&&<section className={styles.card}><h2>Ticket #{t.id}</h2><p>{label(t.state)} | Acknowledgment due {fmt(t.ack_due_at)} | Revision {t.revision}</p><p>Assigned to: {t.assignee===identity?"You":data.assignees?.find(x=>x.user_id===t.assignee)?.email||(t.assignee?"Assigned operator":"Unassigned")}</p>
   <form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_platform_ticket_transition",{p_ticket:String(t.id),p_revision:t.revision,p_action:action,p_reason:reason,p_assignee:action==="assign"?assignee:null});}}><label className={styles.field}>Action<select required value={action} onChange={e=>setAction(e.target.value)}><option value="">Select action</option>{actions(t,identity,data.role,admin?.role).map(a=><option key={a} value={a}>{label(a)}</option>)}</select></label>{action==="assign"&&<label className={styles.field}>Assignee<select required value={assignee} onChange={e=>setAssignee(e.target.value)}><option value="">Select operator</option>{data.assignees.map(a=><option key={a.user_id} value={a.user_id}>{a.email||a.user_id}</option>)}</select></label>}<label className={styles.field}>Reason or resolution details<textarea required minLength={4} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||!action}>Save action</button></form>
   <h3>Action history</h3>{history===null?<p>Loading history...</p>:history.map(h=><div className={styles.row} key={h.id}><div><strong>{label(h.action)} — {label(h.state)}</strong><small>{h.reason}</small></div><small>{fmt(h.created_at)}</small></div>)}</section>}
  {sup&&<section className={styles.card}><h2>Create from validated incident</h2><p>Only open or acknowledged incidents without an existing ticket are offered. Verify the incident before creating work.</p><form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_platform_ticket_create",{p_incident:incident,p_reason:createReason,p_ack_minutes:Number(ack),p_resolution_minutes:Number(resolution)});}}><label className={styles.field}>Incident<select required value={incident} onChange={e=>setIncident(e.target.value)}><option value="">Select incident</option>{data.candidates.map(i=><option key={i.id} value={i.id}>#{i.id} — {label(i.incident_type)} — {fmt(i.occurred_at)}</option>)}</select></label><label className={styles.field}>Acknowledgment SLA (minutes)<input type="number" min="1" max="1440" required value={ack} onChange={e=>setAck(e.target.value)}/></label><label className={styles.field}>Resolution SLA (minutes)<input type="number" min={ack} max="43200" required value={resolution} onChange={e=>setResolution(e.target.value)}/></label><label className={styles.field}>Reason<textarea required minLength={4} maxLength={2000} value={createReason} onChange={e=>setCreateReason(e.target.value)}/></label><button disabled={busy||!incident}>Create ticket</button></form></section>}
  {data.role==="platform"&&<section className={styles.card}><h2>Site staff access</h2><p>Existing account IDs only. This grants ticket access for the selected site, not platform administration.</p>{data.staff.map(s=><div className={styles.row} key={s.user_id}><div><strong>{s.email}</strong><small>{s.user_id} | {s.role}</small></div><button disabled={busy} onClick={()=>{setStaffId(s.user_id);setStaffRole("revoke");}}>Select for revocation</button></div>)}<form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_platform_ticket_staff_set",{p_site:site,p_user:staffId,p_role:staffRole==="revoke"?null:staffRole,p_reason:staffReason});}}><label className={styles.field}>Existing user UUID<input required value={staffId} onChange={e=>setStaffId(e.target.value)}/></label><label className={styles.field}>Role<select value={staffRole} onChange={e=>setStaffRole(e.target.value)}><option value="operator">Operator</option><option value="supervisor">Supervisor</option><option value="revoke">Revoke access</option></select></label><label className={styles.field}>Reason<input required minLength={4} maxLength={2000} value={staffReason} onChange={e=>setStaffReason(e.target.value)}/></label><button disabled={busy}>Save site access</button></form></section>}</>}
 </main></div>;
}
