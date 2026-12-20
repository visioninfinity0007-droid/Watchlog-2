"use client";
import {useEffect,useState,useRef} from "react";
import {supabase,say} from "../../../lib/supabase";
import {ticketLinkFromSearch,ticketLoginPath,ticketMatchesId} from "../../../lib/ticket-link.mjs";
import {AdminNav} from "../admin-shell";
import styles from "../admin.module.css";
import MonitoringRoster from "./monitoring-roster";
import RosterWorkload from "./roster-workload";
import DeliveryPreferences from "./delivery-preferences";
const label=s=>String(s||"").replaceAll("_"," ");
const active=["created","assigned","acknowledged","in_progress","escalated","deferred","reopened"];
const fmt=v=>v?new Date(v).toLocaleString():"Not recorded";
function actions(t,user,role,platformRole){
 const sup=role==="platform"||role==="supervisor", mine=t.assignee===user;
 const a=[];
 if(sup&&active.includes(t.state)){
   a.push("assign");
   if(t.state!=="escalated")a.push("escalate");
   if(t.state!=="deferred")a.push("defer");
 }
 if(t.state==="assigned"&&mine)a.push("acknowledge");
 if(t.state==="acknowledged"&&mine)a.push("start");
 if(t.state==="in_progress"&&mine)a.push("submit");
 if(sup&&t.state==="resolution_submitted"&&t.submitted_by&&t.submitted_by!==user)a.push("verify","reject");
 if(sup&&t.state==="verified"&&t.verified_by===user&&t.submitted_by&&t.submitted_by!==user)a.push("close");
 if(sup&&t.state==="closed")a.push("reopen");
 if(platformRole==="platform_owner"&&active.includes(t.state))a.push("cancel");
 return a;
}
function distinct(rows,key){
 return Array.isArray(rows)&&rows.every(x=>x&&x[key]!=null&&String(x[key]).trim())&&new Set(rows.map(x=>String(x[key]))).size===rows.length;
}
function ticketRows(rows,key,t){
 return distinct(rows,key)&&rows.every(x=>(x.site_id===undefined||x.site_id===t.site_id)&&
   (x.ticket_id===undefined||String(x.ticket_id)===String(t.id))&&
   (x.tenant_id===undefined||x.tenant_id===t.tenant_id));
}
export default function TicketOperations(){
 const [identity,setIdentity]=useState(null),[admin,setAdmin]=useState(null),[sites,setSites]=useState([]),[site,setSite]=useState(""),[data,setData]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[filter,setFilter]=useState("all"),[selected,setSelected]=useState(null),[history,setHistory]=useState(null),[action,setAction]=useState(""),[reason,setReason]=useState(""),[assignee,setAssignee]=useState(""),[incident,setIncident]=useState(""),[createReason,setCreateReason]=useState(""),[ack,setAck]=useState("15"),[resolution,setResolution]=useState("120"),[staffId,setStaffId]=useState(""),[staffRole,setStaffRole]=useState("operator"),[staffReason,setStaffReason]=useState("");
 const [alerts,setAlerts]=useState(null),[alertError,setAlertError]=useState("");
 const [linkedDetail,setLinkedDetail]=useState(null);
 const [policies,setPolicies]=useState([]),[manualKind,setManualKind]=useState("service_fault"),[manualKey,setManualKey]=useState(""),[manualTitle,setManualTitle]=useState(""),[manualSeverity,setManualSeverity]=useState("attention"),[manualReason,setManualReason]=useState(""),[policySeverity,setPolicySeverity]=useState("attention"),[policyAck,setPolicyAck]=useState("15"),[policyResolution,setPolicyResolution]=useState("120"),[policyReason,setPolicyReason]=useState(""),[evidence,setEvidence]=useState(null),[eventId,setEventId]=useState(""),[eventNote,setEventNote]=useState(""),[customerSummary,setCustomerSummary]=useState(""),[publishReason,setPublishReason]=useState("");

 const seq=useRef(0),hs=useRef(0);
 const [issue,setIssue]=useState(""),[rules,setRules]=useState(false);
 function address(id,ticket){
   const q=new URLSearchParams({site:id});
   if(ticket)q.set("ticket",String(ticket));
   window.history.replaceState(window.history.state,"","/admin/tickets/?"+q);
 }
 function safe(r){return Promise.resolve(r).catch(()=>({error:true}))}
 async function load(id,requestedTicket=null,receipt=null,proof=null){
  const n=++seq.current;hs.current++;
  setNotice("");setIssue("");setRules(false);setEventId("");setEventNote("");setCustomerSummary("");setPublishReason("");setManualKind("service_fault");setManualSeverity("attention");setStaffRole("operator");
  setAck("15");setResolution("120");setPolicyAck("15");setPolicyResolution("120");
  setLoading(true);setData(null);setLinkedDetail(null);setAlerts(null);setAlertError("");setError("");setSelected(null);setHistory(null);setAction("");setReason("");setAssignee("");setIncident("");setStaffId("");setStaffReason("");setCreateReason("");setManualKey("");setManualTitle("");setManualReason("");setPolicyReason("");setPolicies([]);setEvidence(null);
  const [r,a,p]=await Promise.all([supabase().rpc("wl_ticket_workspace",{p_site:id}),supabase().rpc("wl_my_ticket_alerts"),supabase().rpc("wl_ticket_sla_get",{p_site:id})].map(safe));
  if(n!==seq.current)return;
  const d=r.data;
  if(r.error||!["platform","supervisor","operator"].includes(d?.role)||!distinct(d.tickets,"id")||d.tickets.some(t=>!t?.id||t.site_id!==id||!Number.isSafeInteger(t.revision)||t.revision<1)||!distinct(d.staff,"user_id")||!distinct(d.assignees,"user_id")||!distinct(d.candidates,"id")){
    setError("Tickets could not be verified for this site. Refresh to try again.");setLoading(false);return false
  }else {
    if(receipt){
      const latest=d.tickets.find(t=>String(t.id)===String(receipt.id));
      if(!latest||latest.state!==receipt.state||latest.revision!==receipt.revision||latest.assignee!==receipt.assignee||["submitted_by","verified_by","customer_resolution","source_incident_id","tenant_id"].some(k=>(latest[k]??null)!==(receipt[k]??null))){
        setError("The ticket changed or left this queue. Refresh and check its history before repeating the action.");setLoading(false);return false;
      }
    }
    if(proof&&!d.tickets.some(t=>ticketMatchesId(t.id,requestedTicket))){
      setError("The ticket is outside this queue. Check the saved history before repeating the action.");setLoading(false);return false;
    }
    setData(d);if(requestedTicket){const match=(r.data?.tickets||[]).find(t=>ticketMatchesId(t.id,requestedTicket));if(match){
      const confirmed=await choose(match,proof);
      if(n!==seq.current)return false;
      if(proof&&!confirmed){setLoading(false);setData(null);setError("The latest details did not confirm this change. Refresh and check the ticket before repeating it.");return false}
    }else {const detail=await safe(supabase().rpc("wl_ticket_link_detail",{p_site:id,p_ticket:requestedTicket}));if(n!==seq.current)return;if(detail.error||!detail.data||detail.data.site_id!==id||!ticketMatchesId(detail.data.id,requestedTicket))setNotice("Requested ticket is not available to this account.");else setLinkedDetail(detail.data);}}}if(a.error||!Array.isArray(a.data))setAlertError("Internal alerts are unavailable.");else setAlerts(a.data||[]);if(!p.error&&Array.isArray(p.data)){setRules(true);setPolicies(p.data||[]);const current=(p.data||[]).find(x=>x.severity==="attention");if(current){setPolicyAck(String(current.ack_minutes));setPolicyResolution(String(current.resolution_minutes));setAck(String(current.ack_minutes));setResolution(String(current.resolution_minutes));}setPolicySeverity("attention");}else setError("Site SLA policy is unavailable.");setLoading(false);return true;
 }
 useEffect(()=>{let cancelled=false;(async()=>{
  const sb=supabase(),{data:{session}}=await sb.auth.getSession();
  if(cancelled)return;if(!session){location.replace(ticketLoginPath(location.search));return;}
  const [me,list]=await Promise.all([sb.rpc("wl_platform_me"),sb.rpc("wl_ticket_workspace")]);
  if(cancelled)return;
  setIdentity(session.user.id);if(me.data?.role)setAdmin(me.data);
  if(list.error){setError(say(list.error));setLoading(false);return;}
  const rows=list.data?.sites;
  if(!Array.isArray(rows)||rows.some(s=>!s?.site_id)||new Set(rows.map(s=>s.site_id)).size!==rows.length)throw Error();
  setSites(rows);
  const q=new URLSearchParams(location.search),link=ticketLinkFromSearch(location.search);
  const requested=link?.site||q.get("site");
  const id=q.has("site")?rows.find(s=>s.site_id===requested)?.site_id:rows.length===1?rows[0].site_id:null;
  if(q.getAll("site").length>1||q.getAll("ticket").length>1||q.has("ticket")&&!link||!id){
    setLoading(false);
    if(q.has("site")||q.has("ticket"))setNotice("Requested site or ticket is not available to this account. Choose an authorized site.");
    return;
  }
  setSite(id);await load(id,link?.ticket);
 })().catch(()=>{if(!cancelled){setError("Unable to open tickets. Check your access and try again.");setLoading(false)}});return()=>{cancelled=true;seq.current++;hs.current++;};},[]);
 async function choose(t,proof=null){setNotice("");address(t.site_id,t.id);setIssue("");const n=++hs.current;setSelected(t.id);setHistory(null);setAction("");setReason("");setAssignee("");setEvidence(null);setEventId("");setEventNote("");setCustomerSummary("");setPublishReason("");const [r,e]=await Promise.all([supabase().rpc("wl_ticket_history",{p_ticket:String(t.id)}),supabase().rpc("wl_ticket_evidence_list",{p_ticket:String(t.id)})].map(safe));if(n!==hs.current)return;if(r.error||e.error||!ticketRows(r.data,"id",t)||!ticketRows(e.data,"source_event_id",t)||e.data.some(x=>typeof x.available!=="boolean")){
    setIssue("Ticket history or evidence could not be checked.");return false;
  }
  const last=r.data.at(-1);
  if(proof?.action&&(!last||last.action!==proof.action||last.actor!==identity||last.state!==t.state||last.reason!==proof.reason))return false;
  if(proof?.event&&!e.data.some(x=>String(x.source_event_id)===proof.event&&x.available&&x.note===proof.note))return false;
  setHistory(r.data);setEvidence(e.data);return true;}
 async function write(name,args){
  if(busy)return;
  if(args.p_ticket&&(!t||String(t.id)!==args.p_ticket||issue||!history||!evidence))return;
  if(name==="wl_platform_ticket_transition"&&(!actions(t,identity,data.role,admin?.role).includes(args.p_action)||
    args.p_reason.trim().length<4||args.p_action==="assign"&&!data.assignees.some(x=>x.user_id===args.p_assignee&&!(t.state==="assigned"&&t.assignee===x.user_id))))return;
  setBusy(true);setError("");setNotice("");
  try{const r=await supabase().rpc(name,args);if(r.error){if(r.error.code==="40001"){setAction("");setReason("");setData(null)}setError(r.error.code==="40001"?"Ticket changed. Refresh and try again.":say(r.error));return;}if(r.data===false){setError("No change was saved. The reference may already exist.");return;}
   const returnsTicket=["wl_platform_ticket_transition","wl_ticket_publish_resolution","wl_platform_ticket_create","wl_ticket_create_manual"].includes(name);
   const row=r.data;
   if(returnsTicket&&(!row?.id||row.site_id!==site||(args.p_ticket&&String(row.id)!==args.p_ticket)||(args.p_incident&&String(row.source_incident_id)!==String(args.p_incident))||(args.p_revision!=null&&Number(row.revision)!==Number(args.p_revision)+1))||name==="wl_ticket_evidence_add"&&row!==true)throw Error();
   if(name==="wl_platform_ticket_transition"){
     const target={assign:"assigned",acknowledge:"acknowledged",start:"in_progress",submit:"resolution_submitted",verify:"verified",reject:"in_progress",close:"closed",reopen:"reopened",defer:"deferred",escalate:"escalated",cancel:"cancelled"}[args.p_action];
     if(!target||row.state!==target||(args.p_action==="assign"&&row.assignee!==args.p_assignee)||
       (args.p_action==="submit"&&row.submitted_by!==identity)||(args.p_action==="verify"&&row.verified_by!==identity))throw Error();
   }
   if(name==="wl_ticket_publish_resolution"&&(row.state!=="closed"||row.verified_by!==identity||row.customer_resolution!==args.p_summary.trim()))throw Error();
   if(args.p_action==="reopen"&&(row.assignee||row.verified_by||row.submitted_by||row.customer_resolution))throw Error();
   const proof=name==="wl_ticket_evidence_add"?{event:String(args.p_event),note:args.p_note.trim()}:
     name==="wl_platform_ticket_transition"||name==="wl_ticket_publish_resolution"?{action:args.p_action||"publish_resolution",reason:args.p_reason.trim()}:null;
   const next=returnsTicket?row.id:args.p_ticket;
   address(site,next);setFilter("all");
   if(await load(site,next?String(next):null,returnsTicket?row:null,proof))setNotice(returnsTicket?"Change saved.":proof?.event?"Evidence reference confirmed.":"Request processed. Check the updated details.");
   else setNotice("Refresh and check history before repeating this action.");
  }catch{setData(null);setError("Change could not be confirmed. Refresh and check history before retrying.")}finally{setBusy(false);}
 }
 async function readAlert(id){
  if(busy)return;setBusy(true);setAlertError("");
  try{const r=await supabase().rpc("wl_my_ticket_alert_read",{p_alert:String(id)});if(r.error||r.data!==true){setAlertError("Alert could not be marked read.");return;}const a=await supabase().rpc("wl_my_ticket_alerts");if(a.error)setAlertError("Internal alerts are unavailable.");else setAlerts(a.data||[]);}
  catch{setAlertError("Refresh to check the latest alert status.")}finally{setBusy(false);}
 }
 const rows=data?.tickets||[],t=rows.find(x=>x.id===selected),sup=["platform","supervisor"].includes(data?.role);
 const late=x=>!["closed","cancelled"].includes(x.state)&&((!x.acknowledged_at&&new Date(x.ack_due_at)<new Date())||new Date(x.resolution_due_at)<new Date());
 const visible=rows.filter(x=>filter==="all"||(filter==="overdue"?late(x):x.state===filter));
 return <div className={admin?"ow ow-admin":"ow"}>{admin&&<AdminNav active="Tickets" admin={admin}/>}<main id="main" className={admin?"ow-main":styles.staffMain}>
  <div className={styles.head}><div><div className={styles.role}>Monitoring operations</div><h1>Ticket management</h1><p>Assign and resolve validated incidents and service work. Ticket closure requires independent verification.</p></div><div className={styles.actions}><button disabled={busy||loading||!site} onClick={()=>load(site,selected||linkedDetail?.id)}>Refresh</button>{!admin&&identity&&<button onClick={async()=>{await supabase().auth.signOut();location.replace("/login/");}}>Sign out</button>}</div></div>
  {error&&<div className="notice bad" role="alert">{error}</div>}{notice&&<p role="status">{notice}</p>}
  <div className={styles.toolbar}><label>Site <select value={site} disabled={busy||loading} onChange={e=>{const id=e.target.value;if(!sites.some(s=>s.site_id===id))return;address(id);setFilter("all");setSite(id);setNotice("");load(id);}}><option value="" disabled>Choose site</option>{sites.map(s=><option key={s.site_id} value={s.site_id}>{s.tenant} / {s.site}</option>)}</select></label><label>Filter <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All states</option><option value="overdue">Overdue</option>{[...active,"resolution_submitted","verified","closed","cancelled"].map(s=><option key={s} value={s}>{label(s)}</option>)}</select></label></div>
  {loading&&<p role="status">Loading tickets...</p>}
  {linkedDetail&&<section className={styles.card}><h2>Ticket #{linkedDetail.id}</h2><p>Linked ticket outside the recent queue (read-only).</p><p>{linkedDetail.title|| (linkedDetail.source_incident_id?"Incident #"+linkedDetail.source_incident_id:label(linkedDetail.source_kind))}</p><p>{label(linkedDetail.state)} | {label(linkedDetail.severity)}</p><p>Acknowledgment due {fmt(linkedDetail.ack_due_at)} | Resolution due {fmt(linkedDetail.resolution_due_at)}</p><p>Last updated {fmt(linkedDetail.updated_at)}</p><button className="ghost small" disabled={busy||loading} onClick={()=>load(site,linkedDetail.id)}>Refresh linked ticket</button></section>}{!loading&&!sites.length&&!error&&<p>No site assignments are available for this account.</p>}
  {!loading&&!site&&(error?<button onClick={()=>location.reload()}>Retry ticket access</button>:sites.length>0&&<p>Choose a site to see its queue.</p>)}{data&&<><RosterWorkload key={site} sites={sites}/><MonitoringRoster key={site} site={site} role={data.role} identity={identity} assignees={data.assignees||[]}/><section className={styles.card}><h2>Internal ticket alerts</h2><p>Assignment, escalation and deadline alerts for your account and this site. Reading an alert is not ticket acknowledgment or device delivery.</p>{alertError&&<p role="alert">{alertError}</p>}{alerts===null&&!alertError?<p role="status">Loading alerts...</p>:alerts&&<>{alerts.filter(a=>a.site_id===site).map(a=><div className={styles.row} key={a.id}><div><strong>#{a.ticket_id} · {label(a.kind)}</strong><small>{fmt(a.created_at)} | {a.read_at?"Read":"Unread"}</small></div><div className={styles.actions}>{rows.some(t=>String(t.id)===String(a.ticket_id))&&<button className="ghost small" disabled={busy} onClick={()=>choose(rows.find(t=>String(t.id)===String(a.ticket_id)))}>View ticket</button>}{!a.read_at&&<button className="ghost small" disabled={busy} onClick={()=>readAlert(a.id)}>Mark read</button>}</div></div>)}{!alerts.some(a=>a.site_id===site)&&<p>No active alerts for this site in the returned queue.</p>}</>}</section><DeliveryPreferences/><section className={styles.card}><h2>Ticket queue</h2><p>Showing {visible.length} of {rows.length} returned tickets (up to 200).</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Ticket</th><th>Severity</th><th>Status</th><th>Resolution due</th><th>Action</th></tr></thead><tbody>{visible.map(x=><tr key={x.id}><td>#{x.id}<div className="muted">{x.source_incident_id?"Incident #"+x.source_incident_id:label(x.source_kind)+" · "+(x.title||"Service work")}</div></td><td>{label(x.severity)}</td><td>{label(x.state)}{late(x)&&<div className={styles.bad}>Overdue</div>}</td><td>{fmt(x.resolution_due_at)}</td><td><button className="ghost small" disabled={busy} onClick={()=>choose(x)}>Open</button></td></tr>)}</tbody></table>{!visible.length&&<p>No matching tickets in the returned queue.</p>}</div></section>
  {t&&<section className={styles.card}><h2>Ticket #{t.id}</h2><p>{label(t.state)} | Acknowledgment due {fmt(t.ack_due_at)} | Revision {t.revision}</p><p>Assigned to: {t.assignee===identity?"You":data.assignees?.find(x=>x.user_id===t.assignee)?.email||(t.assignee?"Assigned operator":"Unassigned")}</p>
   <form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_platform_ticket_transition",{p_ticket:String(t.id),p_revision:t.revision,p_action:action,p_reason:reason,p_assignee:action==="assign"?assignee:null});}}><label className={styles.field}>Action<select required value={action} onChange={e=>{setAction(e.target.value);setReason("");setAssignee("")}}><option value="">Select action</option>{!issue&&history&&actions(t,identity,data.role,admin?.role).map(a=><option key={a} value={a}>{label(a)}</option>)}</select></label>{action==="assign"&&<label className={styles.field}>Assignee<select required value={assignee} onChange={e=>setAssignee(e.target.value)}><option value="">Select operator</option>{data.assignees.filter(a=>t.state!=="assigned"||t.assignee!==a.user_id).map(a=><option key={a.user_id} value={a.user_id}>{a.email||a.user_id}</option>)}</select></label>}<label className={styles.field}>Reason or resolution details<textarea required minLength={4} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||!action||reason.trim().length<4||!!issue||!history||!evidence}>Save action</button></form>
   <h3>Evidence references</h3>{issue?<p role="alert">{issue} <button disabled={busy} onClick={()=>choose(t)}>Retry ticket details</button></p>:evidence===null?<p>Loading references...</p>:evidence.length?evidence.map(e=><div className={styles.row} key={e.source_event_id}><div><strong>Event #{e.source_event_id}</strong><small>{e.note} | {e.available?"Reference retained":"Original event expired"}</small></div></div>):<p>No evidence references recorded.</p>}
   {(sup||t.assignee===identity)&&!["closed","cancelled","verified"].includes(t.state)&&<form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_ticket_evidence_add",{p_ticket:String(t.id),p_event:eventId,p_note:eventNote});}}><label className={styles.field}>Existing event ID<input required pattern="[0-9]+" value={eventId} onChange={e=>setEventId(e.target.value)}/></label><label className={styles.field}>Evidence note<input required minLength={4} maxLength={1000} value={eventNote} onChange={e=>setEventNote(e.target.value)}/></label><button disabled={busy||!!issue||!history||!evidence||eventNote.trim().length<4||!/^([1-9]\d*)$/.test(eventId)||evidence.some(x=>String(x.source_event_id)===eventId)}>Attach evidence reference</button></form>}
   {sup&&t.state==="closed"&&t.verified_by===identity&&<form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_ticket_publish_resolution",{p_ticket:String(t.id),p_revision:t.revision,p_summary:customerSummary,p_reason:publishReason});}}><h3>Publish customer resolution</h3><p>Use a customer-safe description of the verified outcome. Do not include staff identities, credentials, raw evidence or internal notes.</p>{t.customer_resolution&&<p>Current published note: {t.customer_resolution}</p>}<label className={styles.field}>Customer resolution<textarea required minLength={4} maxLength={500} value={customerSummary} onChange={e=>setCustomerSummary(e.target.value)}/></label><label className={styles.field}>Internal publishing reason<input required minLength={4} maxLength={2000} value={publishReason} onChange={e=>setPublishReason(e.target.value)}/></label><button disabled={busy||!!issue||!history||!evidence||publishReason.trim().length<4||customerSummary.trim().length<4}>Publish resolution</button></form>}
   <h3>Action history</h3>{issue?null:history===null?<p>Loading history...</p>:history.map(h=><div className={styles.row} key={h.id}><div><strong>{label(h.action)} — {label(h.state)}</strong><small>{h.reason}</small></div><small>{fmt(h.created_at)}</small></div>)}</section>}
  {rules&&sup&&<section className={styles.card}><h2>Create from validated incident</h2><p>Only open or acknowledged incidents without an existing ticket are offered. Verify the incident before creating work.</p><form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_platform_ticket_create",{p_incident:incident,p_reason:createReason,p_ack_minutes:Number(ack),p_resolution_minutes:Number(resolution)});}}><label className={styles.field}>Incident<select required value={incident} onChange={e=>{setIncident(e.target.value);const candidate=data.candidates.find(x=>String(x.id)===e.target.value);const p=policies.find(x=>x.severity===candidate?.severity);if(p){setAck(String(p.ack_minutes));setResolution(String(p.resolution_minutes));}}}><option value="">Select incident</option>{data.candidates.map(i=><option key={i.id} value={i.id}>#{i.id} — {label(i.incident_type)} — {fmt(i.occurred_at)}</option>)}</select></label><label className={styles.field}>Acknowledgment SLA (minutes)<input type="number" min="1" max="1440" required value={ack} onChange={e=>setAck(e.target.value)}/></label><label className={styles.field}>Resolution SLA (minutes)<input type="number" min={ack} max="43200" required value={resolution} onChange={e=>setResolution(e.target.value)}/></label><label className={styles.field}>Reason<textarea required minLength={4} maxLength={2000} value={createReason} onChange={e=>setCreateReason(e.target.value)}/></label><button disabled={busy||!incident}>Create ticket</button></form></section>}
  {rules&&sup&&<section className={styles.card}><h2>Create service ticket</h2><p>Record a verified service fault, customer request or operational exception. Use a stable reference to prevent duplicate tickets.</p><form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_ticket_create_manual",{p_site:site,p_kind:manualKind,p_key:manualKey,p_title:manualTitle,p_severity:manualSeverity,p_reason:manualReason});}}><label className={styles.field}>Source<select value={manualKind} onChange={e=>setManualKind(e.target.value)}>{["service_fault","customer_request","operational_exception"].map(x=><option key={x} value={x}>{label(x)}</option>)}</select></label><label className={styles.field}>Source reference<input required maxLength={120} value={manualKey} onChange={e=>setManualKey(e.target.value)}/></label><label className={styles.field}>Ticket title<input required minLength={4} maxLength={160} value={manualTitle} onChange={e=>setManualTitle(e.target.value)}/></label><label className={styles.field}>Ticket severity<select value={manualSeverity} onChange={e=>setManualSeverity(e.target.value)}>{["info","attention","critical"].map(x=><option key={x} value={x}>{x}</option>)}</select></label><p>{policies.find(x=>x.severity===manualSeverity)?("SLA: "+policies.find(x=>x.severity===manualSeverity).ack_minutes+" min acknowledgment / "+policies.find(x=>x.severity===manualSeverity).resolution_minutes+" min resolution"):"SLA policy unavailable"}</p><label className={styles.field}>Service ticket reason<textarea required minLength={4} maxLength={2000} value={manualReason} onChange={e=>setManualReason(e.target.value)}/></label><button disabled={busy||!policies.length}>Create service ticket</button></form></section>}
  {rules&&data.role==="platform"&&<section className={styles.card}><h2>Site SLA policy</h2><p>Applies to new service tickets and supplies defaults for new incident tickets. Existing deadlines are unchanged.</p><form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_ticket_sla_set",{p_site:site,p_severity:policySeverity,p_ack:Number(policyAck),p_resolution:Number(policyResolution),p_reason:policyReason});}}><label className={styles.field}>Policy severity<select value={policySeverity} onChange={e=>{const key=e.target.value;setPolicySeverity(key);const p=policies.find(x=>x.severity===key);if(p){setPolicyAck(String(p.ack_minutes));setPolicyResolution(String(p.resolution_minutes));}}}>{["info","attention","critical"].map(x=><option key={x} value={x}>{x}</option>)}</select></label><label className={styles.field}>Policy acknowledgment minutes<input type="number" required min="1" max="1440" value={policyAck} onChange={e=>setPolicyAck(e.target.value)}/></label><label className={styles.field}>Policy resolution minutes<input type="number" required min={policyAck} max="43200" value={policyResolution} onChange={e=>setPolicyResolution(e.target.value)}/></label><label className={styles.field}>Policy change reason<input required minLength={4} maxLength={2000} value={policyReason} onChange={e=>setPolicyReason(e.target.value)}/></label><button disabled={busy||!policies.length}>Save SLA policy</button></form></section>}
  {data.role==="platform"&&<section className={styles.card}><h2>Site staff access</h2><p>Existing account IDs only. This grants ticket access for the selected site, not platform administration.</p>{data.staff.map(s=><div className={styles.row} key={s.user_id}><div><strong>{s.email}</strong><small>{s.user_id} | {s.role}</small></div><button disabled={busy} onClick={()=>{setStaffId(s.user_id);setStaffRole("revoke");}}>Select for revocation</button></div>)}<form className={styles.form} onSubmit={e=>{e.preventDefault();write("wl_platform_ticket_staff_set",{p_site:site,p_user:staffId,p_role:staffRole==="revoke"?null:staffRole,p_reason:staffReason});}}><label className={styles.field}>Existing user UUID<input required value={staffId} onChange={e=>setStaffId(e.target.value)}/></label><label className={styles.field}>Role<select value={staffRole} onChange={e=>setStaffRole(e.target.value)}><option value="operator">Operator</option><option value="supervisor">Supervisor</option><option value="revoke">Revoke access</option></select></label><label className={styles.field}>Reason<input required minLength={4} maxLength={2000} value={staffReason} onChange={e=>setStaffReason(e.target.value)}/></label><button disabled={busy}>Save site access</button></form></section>}</>}
 </main></div>;
}
