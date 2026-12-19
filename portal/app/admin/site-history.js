"use client";
import {useEffect,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {adminDateTime} from "../time";
import {AdminNav,canOperate,requirePlatformAdmin} from "./admin-shell";
import {useManagement,siteLink,customerLink,customerName,coverage} from "./management";
import styles from "./admin.module.css";
import ui from "./management.module.css";
import {SiteProfileEditor} from "./business-controls";
import WarehouseSources from "./warehouse-sources";

const tabs=[["reports","Reports"],["chats","Portal conversations"],["delivery","Communications"],["analytics","Analytics"]];
const fmt=v=>v?adminDateTime(v):"Not recorded";
function deliveryStatus(status){
 const value=String(status||"").trim().toLowerCase();
 if(value==="sent")return "Marked sent";
 if(value==="accepted")return "Accepted by provider";
 if(value==="delivered")return "Delivery reported";
 if(value==="read")return "Read status reported";
 if(value==="failed")return "Send failed";
 return value?value.replaceAll("_"," "):"Status unconfirmed";
}
function Structured({value,depth=0}){
 if(value==null)return <span className={ui.secondary}>Not recorded</span>;
 if(typeof value!=="object")return <span style={{whiteSpace:"pre-wrap"}}>{String(value)}</span>;
 if(depth>5)return <span className={ui.secondary}>Further structured detail omitted</span>;
 if(Array.isArray(value))return value.length?<ul>{value.map((v,i)=><li key={i}><Structured value={v} depth={depth+1}/></li>)}</ul>:<span className={ui.secondary}>No entries recorded</span>;
 const fields=Object.entries(value).filter(([k])=>!["id","tenant_id","site_id","camera_id","agent_id","event_ids","review_audit","internal","internal_notes","internal_audit","audit","_internal","trace","debug","provenance","stills_reviewed"].includes(k));
 return fields.length?<dl className={ui.structured}>{fields.map(([k,v])=><div key={k}><dt>{k.replaceAll("_"," ")}</dt><dd><Structured value={v} depth={depth+1}/></dd></div>)}</dl>:<span className={ui.secondary}>No entries recorded</span>;
}
export function SiteHistory({tenantId,siteId,kind="reports",initialReport=null,admin}){
 const [list,setList]=useState(null),[record,setRecord]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[reason,setReason]=useState(""),[authorized,setAuthorized]=useState(false),[offset,setOffset]=useState(0),[selected,setSelected]=useState(null);
 const version=useRef(0);
 const day=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
 function matches(result,type,id,off){
   const scoped=x=>x&&typeof x==="object"&&!Array.isArray(x)&&(x.site_id==null||x.site_id===siteId)&&(x.tenant_id==null||x.tenant_id===tenantId);
   const unique=rows=>Array.isArray(rows)&&rows.every(x=>scoped(x)&&x.id)&&new Set(rows.map(x=>x.id)).size===rows.length;
   if(!scoped(result)||result.site_id!==siteId)return false;
   if(type==="reports"||type==="chats"){
     if(!Number.isSafeInteger(result.total)||result.total<0||!unique(result.items)||result.items.length!==Math.min(30,result.total-off)||off>10000||(off&&!result.items.length))return false;
     return type==="chats"||(new Set(result.items.map(r=>r.report_date)).size===result.items.length&&result.items.every(r=>day(r.report_date)&&Number.isSafeInteger(r.revision)&&r.revision>0));
   }
   if(type==="report"){
     const row=list?.items.find(x=>x.id===id);
     const params=new URLSearchParams(location.search);
     if(params.has("reportDay")&&(params.get("reportDay")!==result.date||params.get("reportRevision")!==String(result.revision)))return false;
     return scoped(result.business_evidence||{})&&(!result.deliveries||Array.isArray(result.deliveries)&&result.deliveries.every(d=>scoped(d)&&(!d.report_date||d.report_date===result.date)))&&day(result.date)&&Number.isSafeInteger(result.revision)&&result.revision>0&&(!row||(row.report_date===result.date&&row.revision===result.revision));
   }
   if(type==="chat")return unique(result.messages)&&result.messages.every(m=>["user","assistant"].includes(m.role)&&(m.conversation_id==null||m.conversation_id===id));
   if(type==="analytics")return ["rules","metrics","cameras"].every(key=>unique(result[key]));
   if(type==="delivery")return [result.items,result.recipients].every(rows=>Array.isArray(rows)&&rows.every(scoped));
   return true;
 }
 async function get(type,id=null,off=0,auditReason=reason){
  const v=++version.current;setBusy(true);setError("");
  try{const r=await supabase().rpc("wl_platform_site_history",{p_tenant_id:tenantId,p_site_id:siteId,p_kind:type,p_record_id:id,p_reason:auditReason||null,p_offset:off});if(r.error)throw r.error;const result=r.data;
   if(!matches(result,type,id,off)||result?.site_id!==siteId||(result.tenant_id&&result.tenant_id!==tenantId)||
      (["report","chat"].includes(type)&&(!id||result.id!==id))||
      (["reports","chats","delivery"].includes(type)&&!Array.isArray(result.items))||
      (type==="delivery"&&!Array.isArray(result.recipients))||
      (type==="analytics"&&["rules","metrics","cameras"].some(k=>!Array.isArray(result[k])))||
      (type==="chat"&&!Array.isArray(result.messages)))throw Error("Could not verify these records for the selected site.");
   if(v!==version.current)return null;return r.data}
  catch(e){if(v===version.current)setError(say(e));return null}
  finally{if(v===version.current)setBusy(false)}
 }
 async function load(off=0,auditReason=reason){
  setRecord(null);setSelected(null);setList(null);setOffset(off);const r=await get(kind,null,off,auditReason);if(r){setList(r);return r}return null;
 }
 function reportURL(id){if(kind!=="reports")return;const url=new URL(location.href);const q=url.searchParams;
  if(id){
   const row=list?.items.find(x=>x.id===id);
   q.set("report",id);
   if(row){q.set("reportDay",row.report_date);q.set("reportRevision",String(row.revision));q.set("reportOffset",String(offset))}
  }else for(const key of ["report","reportDay","reportRevision","reportOffset"])q.delete(key);
  history.replaceState(history.state,"",url)}
 async function open(id){reportURL(id);setRecord(null);setSelected(id);const r=await get(kind==="reports"?"report":"chat",id,0);if(r)setRecord(r);}
 useEffect(()=>{setList(null);setRecord(null);setError("");setSelected(null);setAuthorized(false);setReason("");setOffset(0);if(!canOperate(admin?.role))return;
  if(kind==="reports"){
    const q=new URLSearchParams(location.search),off=q.get("reportOffset");
    const pinned=q.has("reportDay")||q.has("reportRevision");
    if(["report","reportDay","reportRevision","reportOffset"].some(key=>q.has(key)&&(q.getAll(key).length!==1||!q.get(key).trim()))||
       ((pinned||off!==null)&&!initialReport)||
       (pinned&&(!day(q.get("reportDay"))||!/^[1-9]\d*$/.test(q.get("reportRevision"))))||
       (off!==null&&(!/^(0|[1-9]\d*)$/.test(off)||Number(off)>10000||Number(off)%30))){
       setError("Choose a single saved report from the library.");setSelected(null);return;
    }
    if(initialReport)setOffset(Number(off||0));
  }
  if(kind!=="chats"){if(kind==="reports"&&initialReport){setSelected(initialReport);get("report",initialReport).then(r=>{if(r)setRecord(r)});}else void load();}
  return ()=>{version.current++};
 },[tenantId,siteId,kind,initialReport,admin?.role]);
 if(!canOperate(admin?.role))return <div className={ui.history}><p>Report and conversation access is restricted to platform owners and administrators.</p><a className={styles.link} href={"/admin/tenants/?tenant="+encodeURIComponent(tenantId)+"&site="+encodeURIComponent(siteId)+"&tab=support"}>Open authorized support workflow</a></div>;
 if(kind==="chats"&&!authorized)return <div className={ui.history}><h3>Portal conversations</h3><p>Opening the list and each conversation records your reason in customer activity. Use a case reference. Leave out passwords and personal details. For email or WhatsApp send status, choose Report delivery.</p><form className={styles.form} onSubmit={async e=>{e.preventDefault();if(busy||reason.trim().length<4)return;const r=await load(0,reason.trim());if(r)setAuthorized(true)}}><label className={styles.field}><span>Reason for access</span><textarea disabled={busy} required minLength={4} maxLength={400} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||reason.trim().length<4}>{busy?"Checking access…":"Review conversations"}</button></form>{error&&<div className="err">{error}</div>}</div>;
 const pager=(list&&["reports","chats"].includes(kind))?<div className={styles.actions}><button className="ghost small" disabled={busy||offset===0} onClick={()=>load(Math.max(0,offset-30))}>Previous</button><span className={ui.secondary}>{list.total?offset+1:0}–{Math.min(offset+30,list.total||0)} of {list.total||0}</span><button className="ghost small" disabled={busy||offset+30>10000||offset+30>=list.total} onClick={()=>load(offset+30)}>Next</button>{offset+30>10000&&offset+30<list.total&&<span>Older records exceed the history limit.</span>}</div>:null;
 return <div className={ui.history}>
 {error&&<div className="err" role="alert">{error} <button className="ghost small" onClick={()=>{if(!selected&&kind==="reports")reportURL(null);return selected?open(selected):load(offset)}}>Retry</button>
   {kind==="reports"&&selected&&<button className="ghost small" onClick={()=>{reportURL(null);void load(offset)}}>Return to report library</button>}
   {!selected&&offset>0&&<button className="ghost small" onClick={()=>load(0)}>Return to first page</button>}
   {kind==="chats"&&!list&&<button className="ghost small" onClick={()=>{setError("");setReason("");setAuthorized(false);setOffset(0)}}>Close conversation review</button>}
 </div>}
 {busy&&<p role="status" className={ui.secondary}>Loading selected site records…</p>}
 {kind==="reports"&&(record?<><div className={styles.actions}><button className="ghost" onClick={()=>{reportURL(null);void load(offset)}}>← Report library</button></div><article className={ui.report}><header><h2>Daily report · {record.date}</h2><p className={ui.secondary}>Revision {record.revision} · Generated {fmt(record.generated_at)}</p></header><section aria-label="Saved evidence"><h3>{record.business_evidence?.has_measurements===true?"Business measurements available":record.business_evidence?.has_measurements===false?"Business results unavailable":"Business measurements not verified"}</h3><p>{record.business_evidence?.has_measurements===true?"This revision contains measurements. Full-day observation coverage is unconfirmed here. Compare only the periods represented.":"Monitoring availability alone cannot establish business activity. Check the operating hours and enabled cameras for this site."}</p><p className={ui.secondary}>{record.pdf_recorded===true?"PDF recorded for this revision":"PDF status unconfirmed"} · Delivery history is listed separately.</p></section><div className={styles.detailGrid}><div className={styles.kv}><small>Monitoring availability</small><strong>{coverage(record.coverage)}</strong></div><div className={styles.kv}><small>Delivery status</small><strong>{deliveryStatus(record.status)}</strong></div></div><h3>Management summary</h3>{record.summary?<div><Structured value={record.summary}/></div>:<p className={ui.secondary}>No compiled management summary in this revision.</p>}{[["Highlights",record.highlights],["Recommended actions",record.actions],["Attention",record.attention],["Daily facts",record.facts],["Office",record.office],["Restaurant",record.restaurant],["Education",record.school],["Coverage details",record.coverage_detail]].filter(([,v])=>v!=null).map(([label,v])=><details key={label} open={label==="Highlights"||label==="Recommended actions"}><summary>{label}</summary><Structured value={v}/></details>)}<h3>Delivery records</h3><p>Delivery records cover the business date. They do not confirm which revision was read.</p>{record.deliveries?.length?record.deliveries.map((d,i)=><p key={i}>{d.channel} · {deliveryStatus(d.status)} · {fmt(d.sent_at)}</p>):<p className={ui.secondary}>No send attempt recorded for this report.</p>}</article></>:list?<><div className={ui.panelHead} style={{padding:0}}><div><h2>Report library</h2><p>Latest revision for each business date. Open an actual stored report.</p></div>{pager}</div><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Business date</th><th>Monitoring availability</th><th>Revision</th><th>Delivery</th><th/></tr></thead><tbody>{list.items.map(r=><tr key={r.id}><td>{r.report_date}</td><td>{coverage(r.coverage_ratio)}</td><td>{r.revision}</td><td>{deliveryStatus(r.delivery_status)}</td><td><button className="ghost small" onClick={()=>open(r.id)}>Open report →</button></td></tr>)}</tbody></table></div>{!list.items.length&&<p>No reports recorded for this site.</p>}</>:null)}
 {kind==="chats"&&list&&<><div className={ui.panelHead} style={{padding:0}}><div><h2>Portal conversations</h2><p>Portal messages only. Each review is logged.</p><button type="button" className="ghost small" onClick={()=>{version.current++;setBusy(false);setError("");setReason("");setAuthorized(false);setSelected(null);setRecord(null);setList(null);setOffset(0)}}>Close conversation review</button></div>{pager}</div><div className={ui.chat}><div className={ui.chatList}>{list.items.map(c=><button key={c.id} className="ow-plain" aria-pressed={selected===c.id} onClick={()=>open(c.id)}>{c.title||"Untitled conversation"}<small>{fmt(c.updated_at)}</small></button>)}{!list.items.length&&<p>No conversations recorded.</p>}</div><div className={ui.thread}>{record?<><h3>{record.title||"Conversation"}</h3>{record.messages.map(m=><div key={m.id} className={ui.message} data-role={m.role}><small className={ui.secondary}>{m.role==="user"?"Customer":"WatchLog"} · {fmt(m.created_at)}</small><p>{m.content}</p></div>)}<p className={ui.secondary}>Showing up to 60 recent messages.</p></>:busy||error?null:<p>Select a conversation to review its messages.</p>}</div></div></>}
 {kind==="delivery"&&list&&<><h3>Configured recipients</h3>{list.recipients.length?list.recipients.map((r,i)=><p key={i}>{r.channel} · {r.scope} · {r.enabled?"Enabled":"Disabled"}</p>):<p>No recipients configured for this site or customer.</p>}<h3>Report delivery history</h3><p>Each row shows a send attempt for a business date. A provider accepting a report does not confirm that someone received or read it. Check failed attempts against the recipient settings above.</p>{list.items.length?<div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Date</th><th>Channel</th><th>Status</th><th>Send time</th></tr></thead><tbody>{list.items.map((r,i)=><tr key={i}><td>{r.report_date}</td><td>{r.channel}</td><td>{deliveryStatus(r.status)}</td><td>{fmt(r.sent_at)}</td></tr>)}</tbody></table></div>:<p>No delivery attempts recorded.</p>}<a className={styles.link} href="/admin/whatsapp/">Manage global WhatsApp connection →</a><p className={ui.secondary}>WhatsApp conversation history requires verified customer-to-gateway mapping.</p></>}
 {kind==="analytics"&&list&&<><SiteProfileEditor key={siteId} tenantId={tenantId} siteId={siteId} admin={admin}/><WarehouseSources key={tenantId+siteId} tenant={tenantId} site={siteId}/><h3>Configured monitoring rules and custom metrics</h3>{[...list.rules,...list.metrics].length?<div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Capability</th><th>Type</th><th>Configuration</th></tr></thead><tbody>{[...list.rules.map(r=>({...r,label:r.type})),...list.metrics.map(r=>({...r,label:"Custom review metric"}))].map((r,i)=><tr key={i}><td>{r.name}</td><td>{r.label}</td><td>{r.enabled?"Enabled":"Disabled"}</td></tr>)}</tbody></table></div>:<p>No configured rules or custom review metrics.</p>}<h3>Camera roles</h3>{list.cameras.map(c=><div key={c.id} className={styles.row}><div><strong>{c.name}</strong><small>{c.purpose||"Not assigned"}</small></div><span>{c.enabled?"Analytics enabled":"Analytics not enabled"}</span></div>)}<p className={ui.secondary}>An enabled rule does not prove a validated capability. Use authorized support for changes.</p><a className={styles.link} href={"/admin/tenants/?tenant="+encodeURIComponent(tenantId)+"&site="+encodeURIComponent(siteId)+"&tab=support"}>Open support workflow →</a></>}
 </div>;
}
export function CustomerHistoryPanel({tenantId,sites,admin,initialSite="",initialKind="reports",onSiteChange}){
 const [site,setSite]=useState(initialSite||sites[0]?.id||""),[kind,setKind]=useState(()=>initialKind==="chats"&&typeof window!=="undefined"&&new URLSearchParams(location.search).get("channel")==="delivery"?"delivery":initialKind);
 const chosen=sites.find(s=>s.id===site);
 if(!chosen)return null;
 return <section className={ui.panel} style={{marginBottom:22}}><div className={ui.panelHead}><div><h2>{initialKind==="reports"?"Reports":initialKind==="analytics"?"Analytics setup":"Communications"}</h2></div><label className={styles.field}><span>Site</span><select value={chosen.id} onChange={e=>{setSite(e.target.value);onSiteChange?.(e.target.value)}}>{sites.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label></div>{initialKind==="chats"&&<div className={ui.tabs} role="tablist" aria-label="Communication channels">{tabs.filter(([k])=>["chats","delivery"].includes(k)).map(([k,label])=><button key={k} className="ow-plain" role="tab" aria-selected={kind===k} onClick={()=>{setKind(k);const url=new URL(location.href);url.searchParams.set("channel",k);history.replaceState(history.state,"",url)}}>{k==="delivery"?"Report delivery":label}</button>)}</div>}<p>Selected site · <strong>{chosen.name}</strong></p><SiteHistory key={tenantId+chosen.id+kind} tenantId={tenantId} siteId={chosen.id} kind={kind} initialReport={kind==="reports"&&typeof window!=="undefined"?new URLSearchParams(location.search).get("report"):null} admin={admin}/></section>;
}
export function HistoryWorkspace({mode}){
 const [admin,setAdmin]=useState(null),[chosen,setChosen]=useState(""),[kind,setKind]=useState(mode==="communications"?"delivery":mode==="analytics"?"analytics":"reports"),[initial,setInitial]=useState(null),[query,setQuery]=useState(""),[reportFilter,setReportFilter]=useState("all");
 const model=useManagement();
 const [invalidLink,setInvalidLink]=useState(false);
 useEffect(()=>{(async()=>{const guard=await requirePlatformAdmin();if(!guard)return;setAdmin(guard.admin);const q=new URLSearchParams(location.search);if(["site","tenant","report","channel"].some(k=>q.has(k)&&(q.getAll(k).length!==1||!q.get(k).trim()))||
    (q.has("report")&&(!q.has("site")||mode!=="reports"))){setInvalidLink(true);return}
 setChosen(q.get("site")||"");setInitial(q.get("report")||null);await model.load()})()},[]);
 const sites=(model.data?.sites||[]).filter(s=>s.account_group!=="test");
 const tenant=!admin||typeof window==="undefined"?null:new URLSearchParams(location.search).get("tenant");
 const matches=sites.filter(r=>r.site_id===chosen&&(!tenant||tenant===r.tenant_id));
 const s=matches.length===1?matches[0]:null;const listed=sites.filter(r=>!tenant||tenant===r.tenant_id).filter(r=>[customerName(r),r.site].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase()))&&(reportFilter==="all"||reportFilter==="missing"&&!r.latest_report||reportFilter==="recorded"&&!!r.latest_report));
 const title=mode==="reports"?"Reports & intelligence":mode==="communications"?"Communications":"Analytics & setup";
 const active=mode==="reports"?"Reports":mode==="communications"?"Communications":"Analytics";
 if(invalidLink||(!model.busy&&model.data&&chosen&&!s))return <div className="ow ow-admin"><AdminNav active={active} admin={admin}/><main id="main" className="ow-main"><h1>{title}</h1><p role="alert">This link does not identify one authorized customer site.</p><a href={"/admin/"+mode+"/"}>Choose an authorized site</a></main></div>;
 function choose(r,report=null){setChosen(r.site_id);setInitial(report);history.replaceState({},"",siteLink(r,mode)+(report?"&report="+encodeURIComponent(report):""))}
 return <div className="ow ow-admin"><AdminNav active={active} admin={admin}/><main className="ow-main" id="main"><div className={styles.head}><div><h1>{title}</h1><p>{s?customerName(s)+" · "+s.site:tenant?"Customer selection · authorized locations":"Global view · all authorized customers"}</p><p>{mode==="reports"?"Open stored reports in their own workspace.":mode==="communications"?"Review customer conversations and delivery history.":"Review site-specific rules, camera roles and custom metrics. Edit the confirmed business profile and review the existing rules; calibrated rule changes require authorized setup."}</p></div><div className={styles.actions}><button className="ghost" onClick={()=>model.load()} disabled={model.busy}>Refresh</button></div></div>{model.error&&<div className="err">{model.error}</div>}{model.busy&&<p role="status">Loading customer sites…</p>}
 {model.data&&<div className={ui.workspace}>{mode==="reports"&&!s?<section className={ui.panel}><div className={ui.panelHead}><h2>Reports by customer site</h2></div><div className={ui.panelBody}><div className={styles.toolbar}><input aria-label="Search reports by customer or site" placeholder="Search customer or site" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="Report availability" value={reportFilter} onChange={e=>setReportFilter(e.target.value)}><option value="all">All sites</option><option value="recorded">Stored reports</option><option value="missing">No stored report</option></select><span className="muted">{listed.length} sites</span></div></div><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer</th><th>Site</th><th>Latest report</th><th>Coverage</th><th>Delivery</th><th/></tr></thead><tbody>{listed.map(r=><tr key={r.site_id}><td>{customerName(r)}</td><td>{r.site}</td><td>{r.latest_report?.date||"Not recorded"}</td><td>{coverage(r.latest_report?.coverage)}</td><td>{r.latest_report?.status||"Not recorded"}</td><td><button className="ghost small" onClick={()=>choose(r,r.latest_report?.id||null)}>{r.latest_report?"Open report →":"Report library →"}</button></td></tr>)}{!listed.length&&<tr><td colSpan="6">No sites match these filters.</td></tr>}</tbody></table></div></section>:<section className={ui.panel}><div className={ui.panelHead}><div><h2>{s?customerName(s)+" · "+s.site:"Select customer site"}</h2><p>{s&&<a className={styles.link} href={customerLink(s)}>Customer workspace →</a>}</p></div><div className={styles.actions}>{mode==="reports"&&<button className="ghost small" onClick={()=>{setChosen("");setInitial(null);history.replaceState({},"","/admin/reports/")}}>All customer reports</button>}<label className={styles.field}><span>Customer / site</span><select value={s?.site_id||""} onChange={e=>{const r=sites.find(x=>x.site_id===e.target.value);if(r)choose(r)}}><option value="">Select site</option>{sites.map(r=><option key={r.site_id} value={r.site_id}>{customerName(r)} · {r.site}</option>)}</select></label></div></div>{mode==="communications"&&<div className={ui.tabs}><button className="ow-plain" aria-selected={kind==="chats"} onClick={()=>setKind("chats")}>Portal conversations</button><button className="ow-plain" aria-selected={kind==="delivery"} onClick={()=>setKind("delivery")}>WhatsApp & email delivery</button></div>}{chosen&&!s&&model.data&&<p role="alert">This site could not be confirmed for the selected customer. Choose an authorized site.</p>}{!s&&<div className={ui.panelBody}><p>Select a customer site to review {mode==="communications"?"delivery and conversations":"its setup and configured intelligence"}.</p></div>}{s&&<SiteHistory key={s.site_id+kind+initial} tenantId={s.tenant_id} siteId={s.site_id} kind={kind} initialReport={initial} admin={admin}/>}</section>}</div>}</main></div>;
}
