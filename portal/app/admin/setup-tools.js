"use client";
import {useState,useEffect} from "react";
import {supabase,say} from "../../lib/supabase";
import {canOperate} from "./admin-shell";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";

export function EnrollmentCode({result}){
 const [copied,setCopied]=useState(false);
 if(!result?.code)return null;
 return <div className={ui.panel} style={{padding:16,marginTop:12}}><h3>Site enrollment code</h3><p className="muted">Single-use code valid until {adminDateTime(result.expires_at)}. Share privately with the installer.</p><div className={styles.actions}><strong style={{fontFamily:"monospace",fontSize:22}}>{result.code}</strong><button className="ghost small" onClick={async()=>{try{await navigator.clipboard.writeText(result.code);setCopied(true)}catch{setCopied(false)}}}>{copied?"Copied":"Copy code"}</button></div></div>
}
export function CustomerSetup({admin,onCreated}){
 const [open,setOpen]=useState(false),[form,setForm]=useState({owner_email:"",company:"",site_name:"Main site",timezone:"Asia/Karachi",reason:""}),[busy,setBusy]=useState(false),[error,setError]=useState(""),[result,setResult]=useState(null);
 const [receipt,setReceipt]=useState(null),[recover,setRecover]=useState(false);
 const ready=form.company.trim().length>=2&&form.site_name.trim().length>=2&&form.reason.trim().length>=4&&form.timezone.trim()&&form.owner_email.trim();
 function close(){if(busy)return;setOpen(false);setResult(null);setReceipt(null);setRecover(false);setError("");setForm({owner_email:"",company:"",site_name:"Main site",timezone:"Asia/Karachi",reason:""})}
 async function verify(row){
   setBusy(true);setError("");setResult(null);
   try{
     const {data,error}=await supabase().rpc("wl_platform_tenant",{p_tenant_id:row.tenant_id});
     const target=data?.sites?.find(s=>s.id===row.site_id);
     const owner=data?.members?.find(m=>m.role==="owner"&&m.email?.toLowerCase()===form.owner_email.trim().toLowerCase());
     if(error||!owner||data.tenant?.id!==row.tenant_id||data.tenant.name!==form.company.trim()||!target||target.name!==form.site_name.trim()||target.timezone!==form.timezone.trim()||Date.parse(row.expires_at)<=Date.now())throw Error();
     setResult(row);setReceipt(null);setRecover(false);
     try{await onCreated(row)}catch{setError("Customer verified. Refresh the directory to see the latest list.")}
   }catch{setRecover(true);setError("The owner and first site could not be confirmed. Check again without creating a second customer.")}
   finally{setBusy(false)}
 }
 const update=(k,v)=>setForm(f=>({...f,[k]:v}));
 if(!canOperate(admin?.role))return null;
 async function submit(e){
   e.preventDefault();
   if(!ready||busy||recover||receipt||!confirm("Create "+form.company.trim()+" with "+form.owner_email.trim()+" as owner and first site "+form.site_name.trim()+" ("+form.timezone.trim()+")?"))return;
   setBusy(true);setError("");
   try{
     const r=await supabase().rpc("wl_platform_setup_customer",Object.fromEntries(Object.entries(form).map(([k,v])=>["p_"+k,v.trim()])));
     if(r.error&&["22023","42501","23505"].includes(r.error.code)){setError(say(r.error));return}
     const row=r.data;
     if(r.error||!row?.tenant_id||!row.site_id||!/^WL-[A-F0-9]{4}-[A-F0-9]{4}$/.test(row.code)||!Number.isFinite(Date.parse(row.expires_at)))throw Error();
     setReceipt(row);await verify(row);
   }catch{setRecover(true);setError("Creation status unknown. Close this dialog and check the customer directory before retrying.")}
   finally{setBusy(false)}
 }
 return <section className={ui.panel} style={{marginBottom:20}}><div className={ui.panelHead}><div><h2>New customer</h2><p>Create a customer and issue their first site enrollment code. The owner must already have a verified WatchLog login.</p></div><button className="ghost small" disabled={busy} onClick={()=>open?close():setOpen(true)}>{open?"Close":"Add customer"}</button></div>{open&&<dialog className="admin-create-dialog" ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={e=>{e.preventDefault();close()}}><div className="admin-dialog-head"><div><h2>Add customer</h2><p>Link a verified owner and set up the first location.</p><details><summary>Owner still needs to register?</summary><p>Ask the owner to register on the WatchLog sign-in page and verify their email. Return here with that same address. Check the directory before creating a customer to avoid a duplicate.</p></details></div><button type="button" className="ghost small" disabled={busy} onClick={close}>Close</button></div><div className={ui.history}>{result?<><p role="status">Owner and site verified. The computer still needs to connect. <a className={styles.link} href={"/admin/tenants/?tenant="+encodeURIComponent(result.tenant_id)+"&site="+encodeURIComponent(result.site_id)+"&tab=sites"}>Open customer workspace →</a></p><p>{form.company} · {form.site_name} · {form.timezone}</p><EnrollmentCode result={result}/><button type="button" onClick={close}>Hide code and close</button></>:recover?<div>{receipt&&<button disabled={busy} onClick={()=>verify(receipt)}>Recheck owner and site</button>}<button disabled={busy} onClick={close}>Return to directory</button></div>:<form className={styles.form} onSubmit={submit}><div className={styles.formGrid}>{[["owner_email","Verified owner email","email"],["company","Company name","text"],["site_name","First site name","text"],["timezone","Site timezone","text"]].map(([key,label,type])=><label className={styles.field} key={key}><span>{label}</span><input disabled={busy} type={type} required maxLength={160} value={form[key]} onChange={e=>update(key,e.target.value)}/></label>)}</div><label className={styles.field}><span>Reason for creating account</span><textarea disabled={busy} required minLength={4} maxLength={400} value={form.reason} onChange={e=>update("reason",e.target.value)}/></label><button type="submit" disabled={!ready||busy}>{busy?"Creating customer…":"Create customer & issue code"}</button><p className="muted">Customers without a verified login must first register using the normal signup process. No temporary password is created.</p></form>}{error&&<div className="err" role="alert">{error}</div>}</div></dialog>}</section>
}
export function SiteEnrollment({admin,tenantId,sites,initialSite,onSiteChange,onIssued}){
 const site=initialSite;
 const [reason,setReason]=useState(""),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 if(!canOperate(admin?.role)||!sites.some(s=>s.id===site))return null;
 async function issue(e){e.preventDefault();if(busy||reason.trim().length<4)return;if(!confirm("Issue a new single-use installation code for "+sites.find(s=>s.id===site).name+" (site "+site.slice(-8)+")"+"? Existing installations stay connected."))return;setBusy(true);setError("");setResult(null);try{const r=await supabase().rpc("wl_platform_site_code",{p_tenant_id:tenantId,p_site_id:site,p_reason:reason.trim()});if(r.error)throw r.error;if(!/^WL-[A-F0-9]{4}-[A-F0-9]{4}$/.test(r.data?.code)||!Number.isFinite(Date.parse(r.data.expires_at))||Date.parse(r.data.expires_at)<=Date.now())throw Error("Code creation unconfirmed. Check existing codes before retrying.");setResult(r.data);setReason("");onIssued?.()}catch(e){setError(say(e))}finally{setBusy(false)}}
 return <section id="site-enrollment" className={styles.card}><h2>Connect a site computer</h2><form className={styles.form} onSubmit={issue}><label className={styles.field}><span>Site</span><select value={site} disabled={busy} onChange={e=>{onSiteChange(e.target.value);setResult(null)}}>{sites.map(s=><option key={s.id} value={s.id}>{s.name}{sites.some(x=>x.id!==s.id&&x.name===s.name)?" · "+s.id.slice(-8):""}</option>)}</select></label><label className={styles.field}><span>Reason</span><input required minLength={4} maxLength={400} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||reason.trim().length<4}>Issue enrollment code</button></form>{error&&<p role="alert" className="err">{error}</p>}<EnrollmentCode result={result}/>{result&&<button type="button" onClick={()=>setResult(null)}>Hide code</button>}</section>
}
export function InstallerInventory({admin}){
 const [data,setData]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[filter,setFilter]=useState("all"),[query,setQuery]=useState("");
 async function load(){setBusy(true);setError("");try{const r=await supabase().rpc("wl_platform_installer_inventory");if(r.error)throw r.error;setData(r.data)}catch(e){setError(say(e))}finally{setBusy(false)}}
 useEffect(()=>{if(admin?.role)void load()},[admin?.role]);
 const rows=(data?.items||[]).filter(a=>(filter==="all"||filter==="connected"&&a.connected||filter==="historical"&&(!a.last_seen_at||Date.now()-Date.parse(a.last_seen_at)>30*86400000))&&[a.tenant,a.site,a.hostname,a.agent_version].some(x=>String(x||"").toLowerCase().includes(query.toLowerCase())));
 return <section className={ui.panel} style={{marginTop:24}}><div className={ui.panelHead}><div><h2>Installer inventory</h2><p>{data?data.total+" registered installations · "+data.items.filter(a=>a.connected).length+" recently connected among the "+data.items.length+" shown":"Actual registered site computers and their last contact."}</p></div><button className="ghost small" disabled={busy} onClick={load}>Refresh</button></div><div className={ui.history}><div className={ui.toolbar}><label>Search installations<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Customer, site, computer"/></label><label>Status<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All</option><option value="connected">Recently connected</option><option value="historical">No contact for 30 days</option></select></label></div>{error&&<div className="err">{error}</div>}{busy&&<p role="status">Loading inventory…</p>}{data&&!busy&&!error&&<><p className="muted">Historical registrations are not extra cameras or confirmed obsolete equipment. No automatic deletion.</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer/site</th><th>Computer</th><th>Version</th><th>Connection</th><th>Last contact</th><th>Bound recorders</th></tr></thead><tbody>{rows.map(a=><tr key={a.id}><td><a className={styles.link} href={"/admin/tenants/?tenant="+a.tenant_id+"&site="+a.site_id+"&tab=sites"}>{a.tenant}</a><small className={ui.secondary}>{a.site}</small></td><td>{a.hostname||"Not recorded"}</td><td>{a.agent_version||"Not recorded"}</td><td>{a.connected?"Connected":"No recent contact"}</td><td>{adminDateTime(a.last_seen_at,"Never")}</td><td>{a.bound_recorders}</td></tr>)}</tbody></table></div>{!rows.length&&<p>No registrations match the filters.</p>}</>}</div></section>
}
