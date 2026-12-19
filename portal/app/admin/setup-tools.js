"use client";
import {useState,useEffect,useRef} from "react";
import {supabase,say} from "../../lib/supabase";
import {canOperate} from "./admin-shell";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";

export function EnrollmentCode({result}){
 const [copied,setCopied]=useState(false);
 const [expired,setExpired]=useState(false);
 const expiry=Date.parse(result?.expires_at);
 useEffect(()=>{
   setCopied(false);let timer;
   function check(){
     const remaining=expiry-Date.now();setExpired(!(remaining>0));
     if(remaining>0)timer=setTimeout(check,Math.min(remaining,2147483647));
   }
   check();document.addEventListener("visibilitychange",check);
   return()=>{clearTimeout(timer);document.removeEventListener("visibilitychange",check)};
 },[expiry,result?.code]);
 if(!result?.code)return null;
 if(expired||!(expiry>Date.now()))return <p role="status">Enrollment code expired. Verify the selected site and check existing installations before issuing another.</p>;
 return <div className={ui.panel} style={{padding:16,marginTop:12}}><h3>Site enrollment code</h3><p className="muted">Single-use code valid until {adminDateTime(result.expires_at)}. Share privately with the installer.</p><div className={styles.actions}><strong style={{fontFamily:"monospace",fontSize:22}}>{result.code}</strong><button className="ghost small" onClick={async()=>{if(!(expiry>Date.now())){setExpired(true);return}try{await navigator.clipboard.writeText(result.code);setCopied(true)}catch{setCopied(false)}}}>{copied?"Copied":"Copy code"}</button></div></div>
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
     if(error||!owner||data.tenant?.id!==row.tenant_id||data.tenant.name!==form.company.trim()||!target||data.sites.filter(s=>s.id===row.site_id).length!==1||(target.tenant_id&&target.tenant_id!==row.tenant_id)||target.name!==form.site_name.trim()||target.timezone!==form.timezone.trim()||Date.parse(row.expires_at)<=Date.now())throw Error();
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
 const generation=useRef(0);
 const permitted=["platform_owner","platform_admin","platform_support"].includes(admin?.role);
 async function load(){
   if(!permitted)return;
   const rev=++generation.current;
   setBusy(true);setError("");setData(null);
   try{
     const r=await supabase().rpc("wl_platform_installer_inventory");
     if(rev!==generation.current)return;
     const v=r.data;
     if(r.error||!Number.isSafeInteger(v?.total)||v.total<0||!Number.isFinite(Date.parse(v.as_of))||
       !Array.isArray(v.items)||v.items.length!==Math.min(v.total,500)||
       v.items.some(a=>!a?.id||!a.tenant_id||!a.tenant||!Number.isSafeInteger(a.bound_recorders)||a.bound_recorders<0||
         a.last_seen_at!=null&&!Number.isFinite(Date.parse(a.last_seen_at)))||
       new Set(v.items.map(a=>a.id)).size!==v.items.length)throw Error();
     setData({...v,role:admin.role});
   }catch{if(rev===generation.current)setError("Registered computers could not be verified. Refresh inventory to retry.")}
   finally{if(rev===generation.current)setBusy(false)}
 }
 useEffect(()=>{if(permitted)void load();return()=>{generation.current++}},[admin?.role]);
 if(!permitted)return null;
 const view=data?.role===admin.role?data:null;
 const state=a=>!a.last_seen_at||typeof a.connected!=="boolean"||Date.parse(a.last_seen_at)>Date.parse(view.as_of)?"unknown":a.connected?"connected":
    Date.parse(view.as_of)-Date.parse(a.last_seen_at)>30*86400000?"historical":"recentlyOffline";
 const rows=(view?.items||[]).filter(a=>(filter==="all"||filter===state(a))&&
   [a.tenant,a.site,a.hostname,a.agent_version].some(x=>String(x||"").toLowerCase().includes(query.trim().toLowerCase())));
 return <section className={ui.panel} style={{marginTop:24}}><div className={ui.panelHead}><div><h2>Installer inventory</h2><p>{view?view.total+" registered installations · "+view.items.filter(a=>state(a)==="connected").length+" contacted us in the previous five minutes among "+view.items.length+" returned · as of "+adminDateTime(view.as_of):"Registered site computers and their last contact."}</p></div><button className="ghost small" disabled={busy} onClick={load}>Refresh</button></div><div className={ui.history}><div className={ui.toolbar}><label>Search installations<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Customer, site, computer"/></label><label>Status<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All</option><option value="connected">Recently connected</option><option value="recentlyOffline">Last contact 5 minutes to 30 days ago</option><option value="historical">No contact for 30 days</option><option value="unknown">Contact unknown</option></select></label></div>{error&&<div className="err">{error}</div>}{busy&&<p role="status">Loading inventory…</p>}{view&&!busy&&!error&&<><p role="status">{rows.length} matching of {view.items.length} returned. {view.total>view.items.length?"Only the latest 500 registrations are searched.":""}</p><p className="muted">Historical registrations are not extra cameras or confirmed obsolete equipment. No automatic deletion.</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer/site</th><th>Computer</th><th>Version</th><th>Connection</th><th>Last contact</th><th>Bound recorders</th></tr></thead><tbody>{rows.map(a=><tr key={a.id}><td><a className={styles.link} href={"/admin/tenants/?tenant="+encodeURIComponent(a.tenant_id)+(a.site_id&&a.site?"&site="+encodeURIComponent(a.site_id)+"&tab=sites":"&tab=overview")}>{a.tenant}</a><small className={ui.secondary}>{a.site_id&&a.site?a.site:"Site unconfirmed"}</small></td><td>{a.hostname||"Not recorded"}</td><td>{a.agent_version||"Not recorded"}</td><td>{state(a)==="unknown"?"Contact unknown":state(a)==="connected"?"Connected at last check":"No recent contact"}</td><td>{adminDateTime(a.last_seen_at,"Unknown")}</td><td>{a.bound_recorders}</td></tr>)}</tbody></table></div>{!rows.length&&<p>{view.total?"No returned registrations match the filters.":"No registered installations yet."}</p>}</>}</div></section>
}
