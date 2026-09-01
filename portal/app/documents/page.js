"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { Nav, requireTenant } from "../shell";

const KIND_LABEL = { daily_report:"Daily report", invoice:"Invoice", contract:"Contract", order_form:"Order form" };
const fmt = (v)=>v?new Date(v).toLocaleString():"-";
const money=(n,c="PKR")=>`${c} ${(Number(n||0)/100).toLocaleString()}`;

function b64Blob(b64,type){
  const raw=atob(b64); const bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  return new Blob([bytes],{type:type||"application/pdf"});
}

export default function Documents(){
  const [email,setEmail]=useState(""); const [docs,setDocs]=useState([]); const [invoices,setInvoices]=useState([]);
  const [contracts,setContracts]=useState([]); const [billing,setBilling]=useState(null); const [profile,setProfile]=useState(null);
  const [filter,setFilter]=useState("all"); const [busy,setBusy]=useState(false); const [err,setErr]=useState(""); const [note,setNote]=useState("");
  const [plan,setPlan]=useState("starter");
  const [form,setForm]=useState({legal_name:"",billing_email:"",billing_address:"",tax_id:"",contact_name:""});

  const load=useCallback(async()=>{
    const g=await requireTenant(); if(!g)return; setEmail(g.session.user.email||"");
    const sb=supabase(); const [d,i,c,p,b]=await Promise.all([
      sb.rpc("wl_documents",{p_kind:null,p_limit:250}), sb.rpc("wl_invoices"), sb.rpc("wl_contracts"),
      sb.rpc("wl_commercial_profile"), sb.rpc("wl_billing_overview")
    ]);
    const first=[d,i,c,p,b].find(x=>x.error); if(first?.error){setErr(say(first.error));return;}
    setDocs(d.data||[]); setInvoices(i.data||[]); setContracts(c.data||[]); setProfile(p.data||null); setBilling(b.data||null);
    if(p.data)setForm({legal_name:p.data.legal_name||"",billing_email:p.data.billing_email||"",billing_address:p.data.billing_address||"",tax_id:p.data.tax_id||"",contact_name:p.data.contact_name||""});
    const current=b.data?.requested_plan||b.data?.plan; if(["starter","growth","enterprise"].includes(current))setPlan(current);
  },[]);
  useEffect(()=>{load();},[load]);

  async function saveProfile(e){e.preventDefault();setBusy(true);setErr("");setNote("");
    const {error}=await supabase().rpc("wl_set_commercial_profile",{
      p_legal_name:form.legal_name.trim(),p_billing_email:form.billing_email.trim(),
      p_billing_address:form.billing_address.trim()||null,p_tax_id:form.tax_id.trim()||null,p_contact_name:form.contact_name.trim()||null
    }); setBusy(false); if(error){setErr(say(error));return;}setNote("Company and billing details saved.");await load();
  }
  async function acceptAgreement(){
    if(!profile){setErr("Save company and billing details first.");return;}
    if(!confirm(`Accept the WatchLog SaaS Service Agreement for the ${plan} plan?`))return;
    setBusy(true);setErr("");setNote("");
    const {data,error}=await supabase().rpc("wl_accept_service_agreement",{p_plan:plan,p_acknowledge:true});
    setBusy(false); if(error){setErr(say(error));return;} setNote(`Agreement ${data.contract_number} accepted. The branded PDF is being prepared.`); await load();
  }
  async function download(id){
    setErr(""); const {data,error}=await supabase().rpc("wl_document_content",{p_document_id:id});
    if(error){setErr(say(error));return;} const url=URL.createObjectURL(b64Blob(data.content_b64,data.mime_type));
    const a=document.createElement("a");a.href=url;a.download=data.filename||"watchlog-document.pdf";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  const visible=useMemo(()=>filter==="all"?docs:docs.filter(d=>d.kind===filter),[docs,filter]);
  const accepted=contracts.find(c=>c.status==="accepted"&&c.plan===plan);

  return <div className="shell"><Nav active="Documents" email={email}/><main className="main">
    {err&&<div className="err">{err}</div>}{note&&<div className="ok-note">{note}</div>}
    <h1>Documents</h1><p className="sub">Your permanent WatchLog record: daily reports, invoices and accepted service agreements.</p>

    <div className="tiles" style={{marginBottom:"var(--space-6)"}}>
      <div className="tile"><div className="n">{docs.filter(d=>d.kind==="daily_report").length}</div><div className="l">Report documents</div></div>
      <div className="tile"><div className="n">{invoices.length}</div><div className="l">Invoices</div></div>
      <div className="tile"><div className="n">{contracts.filter(c=>c.status==="accepted").length}</div><div className="l">Accepted agreements</div></div>
    </div>

    <h2>Company and billing details</h2>
    <div className="card"><form onSubmit={saveProfile}>
      <div className="row"><div className="field"><label>Legal / company name</label><input required value={form.legal_name} onChange={e=>setForm({...form,legal_name:e.target.value})}/></div>
      <div className="field"><label>Billing email</label><input required type="email" value={form.billing_email} onChange={e=>setForm({...form,billing_email:e.target.value})}/></div></div>
      <div className="row"><div className="field"><label>Billing address</label><input value={form.billing_address} onChange={e=>setForm({...form,billing_address:e.target.value})}/></div>
      <div className="field"><label>Tax ID / NTN</label><input value={form.tax_id} onChange={e=>setForm({...form,tax_id:e.target.value})}/></div>
      <div className="field"><label>Contact name</label><input value={form.contact_name} onChange={e=>setForm({...form,contact_name:e.target.value})}/></div></div>
      <button className="small" disabled={busy} style={{width:"auto"}}>Save details</button>
    </form></div>

    <h2>Service agreement</h2>
    <div className="card"><div className="row" style={{alignItems:"center"}}>
      <div className="field"><label>Commercial plan</label><select value={plan} onChange={e=>setPlan(e.target.value)}><option value="starter">Starter</option><option value="growth">Growth</option><option value="enterprise">Enterprise</option></select></div>
      <div className="field"><p className="muted" style={{margin:0}}>The acceptance record captures your company details, selected plan, agreement version and timestamp. Prior accepted versions remain immutable.</p></div>
      {accepted?<span className="pill s-ok">accepted</span>:<button className="small" disabled={busy||!profile} onClick={acceptAgreement} style={{width:"auto"}}>Review and accept</button>}
    </div></div>

    <div className="row" style={{alignItems:"center",justifyContent:"space-between"}}><h2 style={{marginBottom:"var(--space-4)"}}>Document library</h2>
      <div className="row" style={{alignItems:"center"}}>{[["all","All"],["daily_report","Reports"],["invoice","Invoices"],["contract","Contracts"]].map(([v,l])=><button key={v} className={filter===v?"small":"ghost small"} onClick={()=>setFilter(v)} style={{width:"auto"}}>{l}</button>)}</div></div>
    <div className="panel">{visible.length===0?<div className="empty">No documents in this category yet.</div>:<table><thead><tr><th>Document</th><th>Number</th><th>Created</th><th>Size</th><th></th></tr></thead><tbody>
      {visible.map(d=><tr key={d.id}><td><strong>{KIND_LABEL[d.kind]||d.kind}</strong><div className="muted" style={{fontSize:"var(--font-size-xs)"}}>{d.title}</div></td><td className="mono">{d.document_number}</td><td>{fmt(d.created_at)}</td><td>{Math.max(1,Math.round(Number(d.bytes||0)/1024))} KB</td><td style={{textAlign:"right"}}><button className="ghost small" style={{width:"auto"}} onClick={()=>download(d.id)}>Download PDF</button></td></tr>)}
    </tbody></table>}</div>

    <h2>Invoice ledger</h2>
    <div className="panel">{invoices.length===0?<div className="empty">No invoices yet.</div>:<table><thead><tr><th>Invoice</th><th>Plan</th><th>Total</th><th>Status</th><th>Issue date</th><th>Document</th></tr></thead><tbody>
      {invoices.map(i=><tr key={i.id}><td className="mono">{i.invoice_number}</td><td>{i.plan||"-"}</td><td>{money(i.total_minor,i.currency)}</td><td><span className={"pill "+(i.status==="paid"?"s-ok":i.status==="due"?"s-warn":"s-unk")}>{i.status}</span></td><td>{i.issue_date}</td><td>{i.document_id?<button className="ghost small" style={{width:"auto"}} onClick={()=>download(i.document_id)}>PDF</button>:<span className="muted">Preparing...</span>}</td></tr>)}
    </tbody></table>}</div>

    <h2>Agreement history</h2>
    <div className="panel">{contracts.length===0?<div className="empty">No accepted service agreements yet.</div>:<table><thead><tr><th>Agreement</th><th>Plan</th><th>Version</th><th>Status</th><th>Accepted</th><th>Document</th></tr></thead><tbody>
      {contracts.map(c=><tr key={c.id}><td className="mono">{c.contract_number}</td><td>{c.plan||"-"}</td><td>{c.terms_version}</td><td><span className={"pill "+(c.status==="accepted"?"s-ok":"s-unk")}>{c.status}</span></td><td>{fmt(c.accepted_at)}</td><td>{c.document_id?<button className="ghost small" style={{width:"auto"}} onClick={()=>download(c.document_id)}>PDF</button>:<span className="muted">Preparing...</span>}</td></tr>)}
    </tbody></table>}</div>
  </main></div>;
}
