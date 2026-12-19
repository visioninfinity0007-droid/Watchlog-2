"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { AdminNav, requirePlatformAdmin } from "../admin-shell";
import { adminDateTime } from "../../time";
import styles from "../admin.module.css";

const roles=["platform_admin","platform_owner","platform_support"];
const numericId=id=>/^[1-9]\d*$/.test(String(id))&&Number.isSafeInteger(Number(id));
function sessionScope(data,query,role){
  const tenant=data?.tenant_id,customer=data?.customer,site=query.get("site");
  if(!roles.includes(role)||data?.role!==role||!tenant||customer?.tenant?.id!==tenant||
    (query.has("tenant")&&query.get("tenant")!==tenant)||data.ended_at||
    !(Date.parse(data.started_at)<=Date.now()&&Date.parse(data.expires_at)>Date.now())||
    typeof data.reason!=="string"||data.reason.trim().length<4)return false;
  const scoped=row=>row&&(!Object.hasOwn(row,"tenant_id")||row.tenant_id===tenant);
  const valid=(rows,key)=>Array.isArray(rows)&&rows.every(x=>scoped(x)&&x[key])&&new Set(rows.map(x=>x[key])).size===rows.length;
  return valid(customer.sites,"id")&&valid(customer.members,"user_id")&&
    (!site||customer.sites.some(s=>s.id===site))&&scoped(data.commercial)&&
    valid(data.commercial.invoices,"id")&&valid(data.commercial.support_notes,"id");
}
const fmt=v=>adminDateTime(v,"—");
const money=(n,c="PKR")=>n==null?"-":`${c} ${(Number(n)/100).toLocaleString("en-PK")}`;

export default function Support(){
  const[admin,setAdmin]=useState(null),[ctx,setCtx]=useState(null),[customers,setCustomers]=useState([]),[search,setSearch]=useState(""),[selected,setSelected]=useState(""),[reason,setReason]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);

  const [unavailable,setUnavailable]=useState(false);
  const [sessionFailed,setSessionFailed]=useState(false);
  const loadCustomers=useCallback(async(q="")=>{
    setUnavailable(false);setCustomers([]);setReason("");setSelected("");
    try{
      const {data,error}=await supabase().rpc("wl_platform_tenants",{p_search:q||null,p_status:null,p_limit:100,p_offset:0});
      if(error||!Array.isArray(data?.items)||data.items.some(c=>!c?.id||!c.name)||new Set(data.items.map(c=>c.id)).size!==data.items.length)throw Error();
      setCustomers(data.items);
    }catch{setUnavailable(true);setError("Customer search could not be completed. Try the search again.")}
  },[]);

  useEffect(()=>{
    let live=true;
    (async()=>{
      const guard=await requirePlatformAdmin();if(!guard||!live)return;setAdmin(guard.admin);
      const q=new URLSearchParams(location.search),id=q.get("session");
      if(!roles.includes(guard.admin?.role)||["session","site","tenant"].some(k=>q.has(k)&&(q.getAll(k).length!==1||!q.get(k).trim()))||
         (q.has("site")&&!q.has("session")))throw Error();
      if(q.has("session")){
        if(!/^[1-9]\d*$/.test(id)||!Number.isSafeInteger(Number(id)))throw Error();
        const {data,error}=await supabase().rpc("wl_platform_support_session",{p_session_id:Number(id)});
        if(!live)return;
        if(error||String(data?.id)!==id||!sessionScope(data,q,guard.admin.role))throw Error();
        setCtx(data);setLoading(false);return;
      }
      await loadCustomers();if(live){setSelected(q.get("tenant")||"");setLoading(false)}
    })().catch(()=>{if(live){setCtx(null);setSessionFailed(true);setLoading(false)}});
    return()=>{live=false};
  },[loadCustomers]);
  useEffect(()=>{
    if(!ctx)return;
    const expire=()=>{setCtx(null);setSessionFailed(true)};
    const until=Date.parse(ctx.expires_at)-Date.now();
    const timer=setTimeout(expire,Math.max(0,until));
    const check=()=>{
      if(Date.parse(ctx.expires_at)<=Date.now())expire();
      else if(document.visibilityState==="visible")location.reload();
    };
    document.addEventListener("visibilitychange",check);
    const restored=e=>{if(e.persisted)expire()};
    window.addEventListener("pageshow",restored);
    window.addEventListener("popstate",expire);
    return()=>{clearTimeout(timer);document.removeEventListener("visibilitychange",check);window.removeEventListener("pageshow",restored);window.removeEventListener("popstate",expire)};
  },[ctx]);

  async function searchCustomers(e){e.preventDefault();setLoading(true);setError("");await loadCustomers(search.trim());setLoading(false);}
  async function startSupportMode(){
    if(!selected||busy||!selectedCustomer||reason.trim().length<4)return;
    setBusy(true);setError("");
    try{
      const {data,error}=await supabase().rpc("wl_platform_start_support_mode",{p_tenant_id:selected,p_reason:reason.trim()});
      if(error||data?.tenant_id!==selected||data.role!==admin.role||!numericId(data.id)||!(Date.parse(data.expires_at)>Date.now()))throw Error();
      location.href="/admin/support/?"+new URLSearchParams({session:String(data.id),tenant:selected});
    }catch{setError("The support session could not be confirmed. Check customer access before trying again.")}
    finally{setBusy(false)}
  }
  async function endSession(){if(!ctx?.id||busy)return;setBusy(true);try{const{data,error}=await supabase().rpc("wl_platform_end_support_mode",{p_session_id:ctx.id,p_reason:"Support session completed"});if(error||data?.ok!==true||data.role!==ctx.role)throw Error();location.href=customerUrl}catch{setCtx(null);setSessionFailed(true);setError("Session closure could not be confirmed. Check your support access before continuing.")}finally{setBusy(false)}}

  const customer=ctx?.customer||{},tenant=customer.tenant||{},commercial=ctx?.commercial||{},accountSites=customer.sites||[],members=customer.members||[];
  const requestedSite=typeof window==="undefined"?"":new URLSearchParams(location.search).get("site");
  const focus=accountSites.find(s=>s.id===requestedSite);
  const sites=focus?[focus]:accountSites;
  const accountScope=!requestedSite;
  const operating=admin?.role==="platform_admin"||admin?.role==="platform_owner";
  const customerUrl="/admin/tenants/?"+new URLSearchParams({tenant:tenant.id||"",tab:"support",...(focus?{site:focus.id}:{})});
  const selectedCustomer=useMemo(()=>customers.find(c=>c.id===selected),[customers,selected]);

  return <div className="ow ow-admin"><AdminNav active="Support" admin={admin}/><main id="main" className="ow-main">
    {error&&<div className="err">{error}</div>}
    {loading?<div className={styles.card} role="status">Loading support workspace…</div>:sessionFailed?<section className={styles.card}><h1>Support session unavailable</h1><p role="alert">This session expired or could not be verified. Customer details are hidden.</p><a className={styles.link} href="/admin/support/">Return to customer search</a></section>:!ctx?<>
      <div className={styles.head}><div><div className={styles.role}>WatchLog Support</div><h1>Customer support workspace</h1><p>Find a customer, record why you are helping them, then open a short-lived Support Mode session without taking over their login.</p></div></div>
      <section className={styles.card} style={{marginBottom:18}}><form className={styles.toolbar} onSubmit={searchCustomers}><input type="search" aria-label="Search customers" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search customer or owner email"/><button disabled={busy} type="submit">Search</button><span className="muted">{customers.length} shown</span></form></section>
      <div className={styles.twoCol}>
        <section className={styles.card}><h2>Choose customer</h2><div className={styles.stack}>{customers.map(c=><button key={c.id} type="button" className={styles.row+" ow-plain"} aria-pressed={selected===c.id} disabled={busy} onClick={()=>{if(selected!==c.id)setReason("");setSelected(c.id);setError("")}} style={{textAlign:"left",width:"100%",background:selected===c.id?"color-mix(in srgb,var(--ow-violet) 7%,transparent)":undefined}}><div><strong>{c.name}</strong><small>{c.owner_email||"No owner email"} · {c.plan} · {c.subscription_status}</small></div><div style={{textAlign:"right"}}><strong>{c.sites} site{Number(c.sites)===1?"":"s"}</strong><small>{c.agents_online}/{c.agents_total} connections online</small></div></button>)}{!unavailable&&!customers.length&&<div className={styles.empty}>No customers match this search.</div>}</div></section>
        <section className={styles.card}><h2>Start Support Mode</h2>{selectedCustomer?<><div className={styles.kv}><small>Customer</small><strong>{selectedCustomer.name}</strong></div><p className="muted">Your platform identity stays active. The session expires automatically and is written to the audit log.</p><label className={styles.field}><span>Reason for access</span><textarea minLength="4" value={reason} onChange={e=>setReason(e.target.value)} placeholder="Customer asked for help with site setup or account configuration"/></label><p role="status">{reason.trim().length<4?"Enter at least four characters to explain why access is needed.":"Opening this account ends your previous support session. The reason is logged."}</p><button disabled={busy||reason.trim().length<4} onClick={startSupportMode}>{busy?"Opening…":"Open Support Mode"}</button><div className={styles.actions} style={{marginTop:14}}><a className={styles.link} href={`/admin/tenants/?tenant=${selectedCustomer.id}&tab=support`}>Open Customer 360 instead</a></div></>:<div className={styles.empty}>Select a customer to begin.</div>}</section>
      </div>
      <section className={styles.card}><h2>Support principles</h2><div className={styles.detailGrid}><div className={styles.kv}><small>Identity</small><strong>Always your WatchLog admin identity</strong></div><div className={styles.kv}><small>Access</small><strong>Reason-bound and time-limited</strong></div><div className={styles.kv}><small>Audit</small><strong>Start and exit are recorded</strong></div><div className={styles.kv}><small>Customer login</small><strong>Never replaced or shared</strong></div></div></section>
    </>:<>
      <section className={styles.card} style={{marginBottom:18}}><div className={styles.actions} style={{justifyContent:"space-between",alignItems:"flex-start"}}><div><div className={styles.role}>WATCHLOG SUPPORT MODE</div><h1 style={{margin:"6px 0"}}>{tenant.name||"Customer workspace"}</h1><p style={{margin:0}}>You are viewing this customer as WatchLog Support. You have not become the customer user. Your platform identity and every supported action remain auditable.</p></div><button className="btn-danger" disabled={busy} onClick={endSession}>Exit Support Mode</button></div><div className={styles.detailGrid} style={{marginTop:16}}><div className={styles.kv}><small>Reason</small><strong>{ctx.reason}</strong></div><div className={styles.kv}><small>Started</small><strong>{fmt(ctx.started_at)}</strong></div><div className={styles.kv}><small>Expires</small><strong>{fmt(ctx.expires_at)}</strong></div><div className={styles.kv}><small>Your role</small><strong>{ctx.role}</strong></div></div></section>
      {accountScope&&<div className={styles.grid4}><div className={styles.metric}><div className={styles.metricLabel}>Plan</div><div className={styles.metricValue} style={{fontSize:24,textTransform:"capitalize"}}>{tenant.plan||"-"}</div><div className={styles.metricHint}>{tenant.subscription_status||"-"}</div></div><div className={styles.metric}><div className={styles.metricLabel}>Sites</div><div className={styles.metricValue}>{sites.length}</div><div className={styles.metricHint}>{sites.reduce((n,s)=>n+Number(s.cameras||0),0)} cameras</div></div><div className={styles.metric}><div className={styles.metricLabel}>People</div><div className={styles.metricValue}>{members.length}</div><div className={styles.metricHint}>with customer access</div></div><div className={styles.metric}><div className={styles.metricLabel}>Open invoices</div><div className={styles.metricValue}>{(commercial.invoices||[]).filter(i=>!['paid','void'].includes(i.status)).length}</div><div className={styles.metricHint}>commercial follow-up</div></div></div>}
      <div className={styles.twoCol}><section className={styles.card}><div className={styles.actions} style={{justifyContent:"space-between"}}><div><h2>Customer sites</h2>{requestedSite&&<p role="status">{focus?"Selected site · "+focus.name:"The requested site is not assigned to this account."}</p>}<p className="muted">{focus?"Showing the selected site only. The support session covers the customer account.":"All locations in this customer account."}</p></div><a className={styles.link} href={customerUrl}>Open Customer 360</a></div><div className={styles.stack}>{sites.map(s=><div className={styles.row} key={s.id}><div>{operating?<a className={styles.link} href={"/admin/tenants/?"+new URLSearchParams({tenant:tenant.id,site:s.id,tab:"sites"})}>{s.name}</a>:<strong>{s.name}</strong>}<small>{s.cameras} camera records including history · {s.analytics_rules??"Unknown"} analytics setups</small></div><div style={{textAlign:"right"}}><span className={`${styles.badge} ${s.agents_online?styles.ok:styles.bad}`}>{s.agents_online?"Connected":s.last_seen_at?"Previously connected":"Connection unknown"}</span><small style={{display:"block",marginTop:4}}>Last contact {fmt(s.last_seen_at)}</small></div></div>)}{!sites.length&&<div className={styles.empty}>No sites yet.</div>}</div></section>{accountScope&&<section className={styles.card}><h2>Customer access</h2><div className={styles.stack}>{members.map(m=><div className={styles.row} key={m.user_id}><div><strong>{m.email}</strong><small>Joined {fmt(m.joined_at)}</small></div><span className={styles.badge}>{m.role}</span></div>)}{!members.length&&<div className={styles.empty}>No customer users.</div>}</div></section>}</div>
      {accountScope&&<div className={styles.twoCol}><section className={styles.card}><h2>Commercial summary</h2><div className={styles.stack}>{(commercial.invoices||[]).slice(0,6).map(i=><a className={styles.row} href={`/admin/invoices/?invoice=${i.id}`} key={i.id} style={{textDecoration:"none"}}><div><strong>{i.invoice_number}</strong><small>{i.status} · due {i.due_date}</small></div><span>{money(i.total_minor,i.currency)}</span></a>)}{!(commercial.invoices||[]).length&&<div className={styles.empty}>No invoices.</div>}</div></section><section className={styles.card}><h2>Internal support history</h2><div className={styles.stack}>{(commercial.support_notes||[]).slice(0,8).map(n=><div className={styles.row} key={n.id}><div><strong>{n.note}</strong><small>{n.created_by||"WatchLog team"} · {fmt(n.created_at)}</small></div></div>)}{!(commercial.support_notes||[]).length&&<div className={styles.empty}>No internal notes.</div>}</div></section></div>}
      <section className={styles.card}><h2>Continue working</h2><p>Customer 360 shows account-level access and records. Check the selected customer before continuing.</p><div className={styles.actions}><a className={styles.link} href={customerUrl}>Open Customer 360</a>{accountScope&&operating&&<><a className={styles.link} href="/admin/operations/">Open Operations</a><a className={styles.link} href="/admin/billing/">Open Commercial</a></>}</div></section>
    </>}
  </main></div>;
}
