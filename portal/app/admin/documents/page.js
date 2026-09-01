"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, say } from "../../../lib/supabase";
import { AdminNav, isOwner, requirePlatformAdmin } from "../admin-shell";
import styles from "../admin.module.css";

const money=(n,c="PKR")=>`${c} ${(Number(n||0)/100).toLocaleString()}`;
const fmt=v=>v?new Date(v).toLocaleString():"-";
function b64Blob(b64,type){const raw=atob(b64);const b=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)b[i]=raw.charCodeAt(i);return new Blob([b],{type:type||"application/pdf"});}

export default function PlatformDocuments(){
  const [admin,setAdmin]=useState(null);const [docs,setDocs]=useState([]);const [tenants,setTenants]=useState([]);
  const [tenant,setTenant]=useState("");const [kind,setKind]=useState("");const [err,setErr]=useState("");const [note,setNote]=useState("");const [busy,setBusy]=useState(false);
  const [form,setForm]=useState({tenant_id:"",plan:"starter",description:"WatchLog subscription",amount:"6000",due_date:"",reason:"Manual invoice requested by commercial operations"});

  const load=useCallback(async(t=tenant,k=kind)=>{
    const guard=await requirePlatformAdmin();if(!guard)return;setAdmin(guard.admin);
    const sb=supabase();const [d,ts]=await Promise.all([
      sb.rpc("wl_platform_documents",{p_tenant_id:t||null,p_kind:k||null,p_limit:500}),
      sb.rpc("wl_platform_tenants",{p_search:null,p_status:null,p_limit:250,p_offset:0})
    ]);
    if(d.error||ts.error){setErr(say(d.error||ts.error));return;}setDocs(d.data||[]);setTenants(ts.data?.items||[]);
  },[tenant,kind]);
  useEffect(()=>{load("","");},[]); // eslint-disable-line react-hooks/exhaustive-deps

  async function download(id){const {data,error}=await supabase().rpc("wl_platform_document_content",{p_document_id:id});if(error){setErr(say(error));return;}const url=URL.createObjectURL(b64Blob(data.content_b64,data.mime_type));const a=document.createElement("a");a.href=url;a.download=data.filename||"watchlog-document.pdf";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  async function issue(e){e.preventDefault();setBusy(true);setErr("");setNote("");const amount=Math.round(Number(form.amount||0)*100);
    const {data,error}=await supabase().rpc("wl_platform_issue_invoice",{p_tenant_id:form.tenant_id,p_plan:form.plan,p_description:form.description,p_amount_minor:amount,p_due_date:form.due_date||null,p_reason:form.reason});setBusy(false);
    if(error){setErr(say(error));return;}setNote(`Invoice ${data.invoice_number} issued. PDF materialization runs automatically.`);await load();}

  return <div className="shell"><AdminNav active="Documents" admin={admin}/><main className="main">
    <div className={styles.head}><div><h1>Documents</h1><p>Cross-tenant report, invoice and agreement archive. Binary files remain tenant-scoped and are accessed only through audited platform roles.</p></div></div>
    {err&&<div className="err">{err}</div>}{note&&<div className="ok-note">{note}</div>}
    <div className={styles.toolbar}>
      <select value={tenant} onChange={e=>{setTenant(e.target.value);setTimeout(()=>load(e.target.value,kind),0);}}><option value="">All tenants</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select>
      <select value={kind} onChange={e=>{setKind(e.target.value);setTimeout(()=>load(tenant,e.target.value),0);}}><option value="">All document types</option><option value="daily_report">Daily reports</option><option value="invoice">Invoices</option><option value="contract">Contracts</option><option value="order_form">Order forms</option></select>
      <button onClick={()=>load()} style={{width:"auto"}}>Refresh</button>
    </div>

    {isOwner(admin?.role)&&<section className={styles.card}><h2>Issue manual invoice</h2><p className="muted">Use this only for approved offline/manual commercial cases. The action is recorded in the platform audit log.</p>
      <form className={styles.form} onSubmit={issue}><div className={styles.formGrid}>
        <div><label>Tenant</label><select required value={form.tenant_id} onChange={e=>setForm({...form,tenant_id:e.target.value})}><option value="">Choose tenant</option>{tenants.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
        <div><label>Plan</label><select value={form.plan} onChange={e=>setForm({...form,plan:e.target.value})}><option value="starter">Starter</option><option value="growth">Growth</option><option value="enterprise">Enterprise</option></select></div>
        <div><label>Amount (PKR)</label><input type="number" min="0" step="1" required value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></div>
        <div><label>Due date</label><input type="date" value={form.due_date} onChange={e=>setForm({...form,due_date:e.target.value})}/></div>
      </div><label>Description</label><input required value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/><label>Reason</label><textarea required minLength="4" value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})}/><button disabled={busy} style={{width:"auto"}}>{busy?"Issuing...":"Issue invoice"}</button></form>
    </section>}

    <section className={styles.card}><h2>Document archive</h2><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Tenant</th><th>Type</th><th>Number</th><th>Title</th><th>Created</th><th>Size</th><th></th></tr></thead><tbody>
      {docs.map(d=><tr key={d.id}><td><a className={styles.link} href={`/admin/tenants/?tenant=${d.tenant_id}`}>{d.tenant}</a></td><td>{String(d.kind).replaceAll("_"," ")}</td><td>{d.document_number}</td><td>{d.title}</td><td>{fmt(d.created_at)}</td><td>{Math.max(1,Math.round(Number(d.bytes||0)/1024))} KB</td><td><button className="ghost small" style={{width:"auto"}} onClick={()=>download(d.id)}>Download</button></td></tr>)}{!docs.length&&<tr><td colSpan="7"><div className={styles.empty}>No documents match these filters.</div></td></tr>}
    </tbody></table></div></section>
  </main></div>;
}
