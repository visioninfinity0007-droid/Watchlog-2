"use client";

import { useEffect, useState } from "react";
import { supabase, say } from "../../../lib/supabase";
import { AdminNav, requirePlatformAdmin } from "../admin-shell";
import { adminDateTime } from "../../time";
import styles from "../admin.module.css";

const fmt=v=>adminDateTime(v,"Never");

export default function Audit(){
  const [admin,setAdmin]=useState(null);const [rows,setRows]=useState([]);const [error,setError]=useState("");const [query,setQuery]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState("");const filtered=rows.filter(a=>[a.action,a.tenant,a.reason,a.actor_email,a.actor_role].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase()))&&(!from||String(a.created_at||"").slice(0,10)>=from)&&(!to||String(a.created_at||"").slice(0,10)<=to));
  useEffect(()=>{(async()=>{const guard=await requirePlatformAdmin();if(!guard)return;setAdmin(guard.admin);const {data,error}=await supabase().rpc("wl_platform_audit",{p_limit:500});if(error)setError(say(error));else setRows(data||[]);})();},[]);
  return <div className="ow ow-admin"><AdminNav active="Audit" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><h1>Platform audit</h1><p>Every cross-tenant commercial or administrator change is attributable to a platform user and a written reason.</p></div></div>
    {error&&<div className="err">{error}</div>}
    <div className={styles.toolbar}><input aria-label="Search audit" placeholder="Search action, customer, actor or reason" value={query} onChange={e=>setQuery(e.target.value)}/><label>From (UTC)<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>To (UTC)<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label><span className="muted">{filtered.length} of {rows.length} loaded actions</span></div><div className={styles.audit}>{filtered.map(a=><div className={styles.auditItem} key={a.id}><div className={styles.auditTop}><div><strong>{String(a.action).replaceAll("_"," ")}</strong>{a.tenant&&<> · <a className={styles.link} href={`/admin/tenants/?tenant=${a.tenant_id}`}>{a.tenant}</a></>}</div><span className={styles.role}>{a.actor_role}</span></div><div className={styles.auditReason}>{a.reason}</div><div className="muted" style={{marginTop:7,fontSize:"var(--font-size-xs)"}}>{a.actor_email||"System user"} · {fmt(a.created_at)}</div></div>)}{!filtered.length&&<div className={styles.card}><div className={styles.empty}>No loaded audit actions match these filters.</div></div>}</div>
  </main></div>;
}
