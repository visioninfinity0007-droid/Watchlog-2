"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {withSite} from "../site-context";
import {Section,Notice,Row,Status} from "./ui";

const METRICS={register_closed_days:"Visit registers closed",register_reviewed_days:"Visit registers reviewed"};
const STATES={unconfirmed:"Result unconfirmed. Refresh goals to check again.",paused:"Paused",calendar_unconfirmed:"Operating calendar unconfirmed",collecting:"Measurement period not complete",met:"Target met",below_target:"Below target"};
const scoped=(r,id)=>r?.site_id===id&&r.schema==="management-goals-v1"&&Array.isArray(r.goals)?r:null;
function ticketRows(data,siteId){
 const rows=data?.tickets;
 return data?.site_id===siteId&&Array.isArray(rows)&&new Set(rows.map(t=>t?.goal_id)).size===rows.length&&
  rows.every(t=>t?.goal_id&&typeof t.ticket_id==="string"&&/^[1-9]\d*$/.test(t.ticket_id)&&Number.isSafeInteger(t.revision)&&t.revision>0&&
   /^\d{4}-\d{2}-\d{2}$/.test(t.period_end)&&["open","under_review","closed","cancelled"].includes(t.state))?rows:null;
}
function policyRows(data,siteId){
 const rows=data?.policies;
 return data?.site_id===siteId&&Array.isArray(rows)&&new Set(rows.map(p=>p?.goal_id)).size===rows.length&&
  rows.every(p=>p?.goal_id&&Number.isSafeInteger(p.revision)&&p.revision>=0&&Number.isInteger(p.grace_minutes)&&p.grace_minutes>=15&&p.grace_minutes<=1440&&
   typeof p.enabled==="boolean"&&typeof p.current==="boolean"&&(!p.current||p.enabled))?rows:null;
}
export default function ManagementGoals({siteId}){
 return <SiteGoals key={siteId} siteId={siteId}/>;
}
function SiteGoals({siteId}){
 const [role,setRole]=useState(null),[data,setData]=useState(null),[error,setError]=useState(""),[note,setNote]=useState("");
 const [tickets,setTickets]=useState(null),[policies,setPolicies]=useState(null),[automationDraft,setAutomationDraft]=useState(null);
 const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
 useEffect(()=>{let dead=false;setData(null);setTickets(null);setPolicies(null);setAutomationDraft(null);setDraft(null);setError("");setNote("");
  if(!siteId)return;const sb=supabase();
  (async()=>{try{const me=await sb.rpc("wl_my_role");if(dead)return;
   if(me.error){setError("Goal access could not be checked.");setRole(null);return;}setRole(me.data);
   if(!["owner","admin"].includes(me.data))return;
   const [r,t,a]=await Promise.all([sb.rpc("wl_my_management_goals",{p_site:siteId}),sb.rpc("wl_my_goal_ticket_status",{p_site:siteId}),sb.rpc("wl_my_goal_automation",{p_site:siteId})]);
   if(dead)return;const payload=!r.error&&scoped(r.data,siteId);
   if(payload)setData(payload);else setError("Goal information could not be confirmed.");
   if(!t.error)setTickets(ticketRows(t.data,siteId));
   if(!a.error)setPolicies(policyRows(a.data,siteId));
  }catch{if(!dead)setError("Goal information could not be loaded.");}})();
  return()=>{dead=true;};
 },[siteId,refresh]);
 const scope=scoped(data,siteId);
 if(!["owner","admin"].includes(role))return error?<Notice tone="bad">{error} <button className="ow-btn quiet small" onClick={()=>setRefresh(n=>n+1)}>Retry</button></Notice>:null;
 const existing=(scope?.goals||[]).map(g=>["met","below_target"].includes(g.status)&&
  (!Number.isInteger(g.actual)||g.actual<0||g.actual>g.period_days||!g.period_end||!g.period_start||!Number.isInteger(g.target)||
   (g.actual>=g.target)!==(g.status==="met"))?{...g,status:"unconfirmed",actual:null}:g).sort((a,b)=>Number(b.status==="below_target")-Number(a.status==="below_target"));
 const met=existing.filter(g=>g.status==="met").length,below=existing.filter(g=>g.status==="below_target").length;
 const available=Object.keys(METRICS).filter(k=>!existing.some(g=>g.metric===k));
 function edit(g){setAutomationDraft(null);setError("");setNote("");setDraft(g?{...g,reason:""}:{metric:available[0],period_days:7,target:7,responsibility:"owner",active:true,revision:0,reason:""});}
 const patch=(k,v)=>setDraft(d=>({...d,[k]:v}));
 async function save(e){e.preventDefault();if(!scope||!draft||busy)return;
  const target=Number(draft.target),period=Number(draft.period_days);
  if(!Object.hasOwn(METRICS,draft.metric)||![1,7,30].includes(period)||!Number.isInteger(target)||target<1||target>period||draft.reason.trim().length<4)return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_save_management_goal",{p_site:siteId,p_metric:draft.metric,p_expected_revision:draft.revision,p_period:period,p_target:target,p_responsibility:draft.responsibility,p_active:draft.active,p_reason:draft.reason.trim()});
   const saved=scoped(r.data,siteId)?.goals.filter(x=>x?.metric===draft.metric);
   if(r.error||saved?.length!==1||!saved[0].id||(draft.id&&saved[0].id!==draft.id)||saved[0].revision!==Number(draft.revision)+1||saved[0].target!==target||saved[0].period_days!==period||saved[0].responsibility!==draft.responsibility||saved[0].active!==draft.active){setError(r.error?.code==="40001"?"This goal changed elsewhere. Refresh before editing.":"Goal change could not be confirmed. Refresh before retrying.");setData(null);setDraft(null);}
   else{setData(r.data);setDraft(null);setNote("Goal saved. Any automatic review approval for a changed goal must be renewed.");setPolicies(null);const a=await supabase().rpc("wl_my_goal_automation",{p_site:siteId});if(!a.error)setPolicies(policyRows(a.data,siteId));}
  }catch{setError("Goal change could not be confirmed. Refresh before retrying.");setData(null);setDraft(null);}finally{setBusy(false);}
 }
 async function requestReview(g){
  if(busy||!scope||!Array.isArray(tickets)||g.status!=="below_target"||g.actual==null||!g.period_end)return;
  if(!confirm("Request service review of this missed target? This creates an operational ticket, not a security incident."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_my_goal_ticket",{p_site:siteId,p_goal:g.id,p_revision:g.revision,p_period_end:g.period_end});
   if(r.error||r.data?.site_id!==siteId||r.data.goal_id!==g.id||typeof r.data.created!=="boolean"||!r.data.ticket_id)throw Error();
   const status=await supabase().rpc("wl_my_goal_ticket_status",{p_site:siteId});
   const rows=!status.error?ticketRows(status.data,siteId):null;
   const ticket=rows?.find(t=>t.goal_id===g.id&&t.ticket_id===r.data.ticket_id);
   if(!ticket)throw Error();
   const same=ticket.revision===g.revision&&ticket.period_end===g.period_end;
   if(!same&&(r.data.created||["closed","cancelled"].includes(ticket.state)))throw Error();
   setTickets(rows);
   setNote(!same?"An earlier service ticket is still open. No new ticket was created.":r.data.created?"Service review requested. Ticket "+ticket.ticket_id+".":"Existing service ticket "+ticket.ticket_id+".");
  }catch{setError("Request could not be confirmed. Refresh goals before retrying.");setTickets(null);}finally{setBusy(false);}
 }
 function automationAction(g){
  if(!Array.isArray(policies))return <small>Automatic review settings unavailable</small>;
  const p=policies.find(x=>x.goal_id===g.id);
  if(!p)return <small>Automatic review settings unavailable</small>;
  return <span style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}><small>{p.current?"Automatic review authorized":p.enabled?"Approval needs renewal":"Automatic review off"}</small><button className="ow-btn quiet small" type="button" disabled={busy} onClick={()=>{setDraft(null);setAutomationDraft({goal:g,policy:p,enabled:p.current,grace:p.grace_minutes,reason:""});}}>Automatic review settings</button></span>;
 }
 async function saveAutomation(e){
  e.preventDefault();const a=automationDraft;if(!a||busy||!scope||!Array.isArray(policies))return;
  const grace=Number(a.grace);
  if(!Number.isInteger(grace)||grace<15||grace>1440||a.reason.trim().length<4||a.enabled&&!a.goal.active)return;
  if(a.enabled&&!confirm("Authorize automatic service tickets for future verified missed targets after the grace period?"))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_set_goal_automation",{p_site:siteId,p_goal:a.goal.id,p_goal_revision:a.goal.revision,p_expected_revision:a.policy.revision,p_enabled:a.enabled,p_grace:grace,p_reason:a.reason.trim()});
   const rows=!r.error?policyRows(r.data,siteId):null;
   const saved=rows?.find(p=>p.goal_id===a.goal.id);
   if(!saved||saved.revision!==a.policy.revision+1||saved.enabled!==a.enabled||saved.current!==a.enabled||saved.grace_minutes!==grace){setError("Automatic review settings could not be confirmed. Refresh before retrying.");setPolicies(null);}
   else{setPolicies(rows);setNote(a.enabled?"Automatic review authorization saved.":"Automatic review disabled.");}
  }catch{setError("Automatic review settings could not be confirmed. Refresh before retrying.");setPolicies(null);}finally{setAutomationDraft(null);setBusy(false);}
 }
 function ticketAction(g){
  if(!Array.isArray(tickets))return <small>Service review status unavailable</small>;
  const t=tickets.find(t=>t.goal_id===g.id);
  if(t&&(!["closed","cancelled"].includes(t.state)||(t.revision===g.revision&&t.period_end===g.period_end)))return <small>Service ticket {t.ticket_id} · {t.state.replaceAll("_"," ")} · {t.period_end?"period ending "+t.period_end:"period unconfirmed"}{(t.revision!==g.revision||t.period_end!==g.period_end)?" · Earlier target or period. Follow up on this open ticket before requesting another.":""}</small>;
  return g.status==="below_target"&&g.actual!=null&&g.period_end?<button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>requestReview(g)}>Request service review</button>:null;
 }
 return <Section id="management-goals" title="Management goals" note="Targets use the recorded visit register for completed business dates. The responsible role should check missed days and record follow-up. Camera sightings do not count toward these goals."
  action={<button className="ow-btn quiet small" type="button" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh goals</button>}>
  {error&&<Notice tone="bad">{error}</Notice>}{note&&<Notice>{note}</Notice>}
  {!scope?<p className="ow-muted">{error?"Goal results are unavailable until confirmed.":"Checking targets…"}</p>:<>
   <p role="status">{existing.length?met+" met · "+below+" below target · "+(existing.length-met-below)+" without a result":"No goals configured for this site yet."}</p>
   <a className="ow-link" href={"/people/?site="+encodeURIComponent(siteId)+"#register-closing"}>Review daily register</a>
   <div className="ow-rows">{existing.map(g=><Row key={g.id} title={METRICS[g.metric]||"Unsupported goal"}
     tone={g.status==="below_target"?"warn":g.status==="met"?"ok":"unknown"}
     body={(g.actual==null?"Not measured":g.actual+" of "+g.period_days+" completed business days")+" · target "+g.target+" · "+(g.responsibility==="owner"?"Owner":"Administrator")}
     meta={[STATES[g.status]||"Status unavailable",g.period_start&&g.period_end?g.period_start+" to "+g.period_end:"Starts "+g.starts_on]}
     action={<span style={{display:"flex",gap:8,flexWrap:"wrap"}}>{g.status==="below_target"&&<a href={withSite("/people/"+(g.period_end?"?date="+encodeURIComponent(g.period_end):"")+"#register-closing",siteId)}>Review register</a>}{ticketAction(g)}{automationAction(g)}<button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>edit(g)}>Edit goal</button></span>}/>)}</div>
   {!existing.length&&<p className="ow-muted">No measurable goals configured yet.</p>}
   {available.length>0&&!draft&&<button className="ow-btn quiet small" type="button" onClick={()=>edit(null)}>Add management goal</button>}
   {automationDraft&&<form className="ow-form" onSubmit={saveAutomation}>
    <strong>Automatic service review: {METRICS[automationDraft.goal.metric]}</strong>
    <label><input type="checkbox" checked={automationDraft.enabled} disabled={busy||!automationDraft.goal.active} onChange={e=>setAutomationDraft(a=>({...a,enabled:e.target.checked}))}/> Authorize future verified missed-target tickets</label>
    <label className="ow-field">Grace period after closing (minutes)<input type="number" min={15} max={1440} required value={automationDraft.grace} disabled={busy} onChange={e=>setAutomationDraft(a=>({...a,grace:e.target.value}))}/></label>
    <label className="ow-field">Approval reason<textarea required minLength={4} maxLength={500} disabled={busy} value={automationDraft.reason} onChange={e=>setAutomationDraft(a=>({...a,reason:e.target.value}))}/></label>
    <p className="ow-muted">Only future completed periods are eligible. Changing the goal requires renewed approval. An authorized service supervisor must be available. Authorization does not confirm a ticket has been created.</p>
    <div style={{display:"flex",gap:8}}><button className="ow-btn" type="submit" disabled={busy}>Save automatic review</button><button className="ow-btn quiet" type="button" disabled={busy} onClick={()=>setAutomationDraft(null)}>Cancel</button></div>
   </form>}
   {draft&&<form className="ow-form" onSubmit={save}>
     <label className="ow-field">Measure<select disabled={busy||draft.revision>0} value={draft.metric} onChange={e=>patch("metric",e.target.value)}>{(draft.revision>0?[draft.metric]:available).map(k=><option key={k} value={k}>{METRICS[k]}</option>)}</select></label>
     <div className="ow-form-row"><label className="ow-field">Completed business days<select value={draft.period_days} disabled={busy} onChange={e=>setDraft(d=>({...d,period_days:Number(e.target.value),target:Math.min(Number(d.target),Number(e.target.value))}))}>{[1,7,30].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
     <label className="ow-field">Target days<input type="number" min={1} max={draft.period_days} required value={draft.target} disabled={busy} onChange={e=>patch("target",e.target.value)}/></label>
     <label className="ow-field">Responsible role<select value={draft.responsibility} disabled={busy} onChange={e=>patch("responsibility",e.target.value)}><option value="owner">Owner</option><option value="admin">Administrator</option></select></label></div>
     <label><input type="checkbox" checked={draft.active} disabled={busy} onChange={e=>patch("active",e.target.checked)}/> Goal active</label>
     <label className="ow-field">Reason for change<textarea required minLength={4} maxLength={500} value={draft.reason} disabled={busy} onChange={e=>patch("reason",e.target.value)}/></label>
     <p className="ow-muted">New or changed targets start on the next local date. Previous results are not reclassified as success.</p>
     <div style={{display:"flex",gap:8}}><button className="ow-btn" disabled={busy} type="submit">Save goal</button><button className="ow-btn quiet" disabled={busy} type="button" onClick={()=>setDraft(null)}>Cancel</button></div>
   </form>}
  </>}
 </Section>;
}
