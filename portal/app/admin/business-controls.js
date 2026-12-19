"use client";
import {useEffect,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {canOperate} from "./admin-shell";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";
import catalogue from "./capability-catalogue.generated.json";

const amount=(v,c="PKR")=>v==null?"Not configured":c+" "+(Number(v)/100).toLocaleString("en-PK",{maximumFractionDigits:2});
function useRates(enabled=true){
 const [data,setData]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 async function load(){setBusy(true);setError("");try{const r=await supabase().rpc("wl_platform_recurring_rates");if(r.error)throw r.error;setData(r.data)}catch(e){setError(say(e))}finally{setBusy(false)}}
 useEffect(()=>{if(enabled)void load()},[enabled]);return {data,error,busy,load};
}
export function RecurringSummary(){
 const {data,error}=useRates();
 const totals=data?.totals||[];
 return <a className={ui.figure} href="/admin/billing/#recurring"><span className={ui.figureLabel}>Agreed monthly charges</span><strong>{error?"Unavailable":totals.length?totals.map(x=>amount(x.amount_minor,x.currency)).join(" / "):"Not recorded"}</strong><small>{data?data.missing_active_rates+" of "+data.active_accounts+" active accounts missing rates · not cash collected":error||"Loading configured recurring charges"}</small></a>;
}
export function RecurringRates({admin}){
 const allowed=canOperate(admin?.role),model=useRates(allowed);
 const [tenant,setTenant]=useState(""),[price,setPrice]=useState(""),[currency,setCurrency]=useState("PKR"),[reason,setReason]=useState(""),[error,setError]=useState(""),[saving,setSaving]=useState(false);
 if(!allowed)return null;
 function choose(id){setTenant(id);const x=model.data?.items.find(x=>x.tenant_id===id);setPrice(x?.amount_minor==null?"":String(Number(x.amount_minor)/100));setCurrency(x?.currency||"PKR");setReason("")}
 async function save(e){e.preventDefault();if(!confirm("Save the agreed monthly charge? This does not mark an invoice paid or change subscription status."))return;setSaving(true);setError("");try{const r=await supabase().rpc("wl_platform_set_recurring_rate",{p_tenant_id:tenant,p_amount_minor:Math.round(Number(price)*100),p_currency:currency,p_reason:reason.trim()});if(r.error)throw r.error;await model.load();setReason("")}catch(e){setError(say(e))}finally{setSaving(false)}}
 return <section id="recurring" className={ui.panel} style={{margin:"22px 0"}}><div className={ui.panelHead}><div><h2>Agreed monthly charges</h2><p>Record only customer-approved recurring subscription amounts. Separate from invoices, collections and actual cash revenue.</p></div><button className="ghost small" onClick={model.load} disabled={model.busy}>Refresh rates</button></div><div className={ui.history}>{model.error&&<p role="alert" className="err">{model.error}</p>}{model.busy&&<p role="status">Loading rates…</p>}{model.data&&<><div className={styles.detailGrid}><div className={styles.kv}><small>Active accounts with missing rates</small><strong>{model.data.missing_active_rates} / {model.data.active_accounts}</strong></div><div className={styles.kv}><small>Known recurring charges (active accounts)</small><strong>{model.data.totals.length?model.data.totals.map(x=>amount(x.amount_minor,x.currency)).join(" / "):"Not configured"}</strong></div></div><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer</th><th>Subscription</th><th>Account</th><th>Agreed monthly charge</th><th>Updated</th><th/></tr></thead><tbody>{model.data.items.map(x=><tr key={x.tenant_id}><td>{x.name}</td><td>{x.status}</td><td>{x.account_status}</td><td>{amount(x.amount_minor,x.currency)}</td><td>{adminDateTime(x.updated_at,"Never")}</td><td><button className="ghost small" onClick={()=>choose(x.tenant_id)}>Edit rate</button></td></tr>)}</tbody></table></div><form className={styles.form} onSubmit={save}><h3>Record or update monthly charge</h3><div className={styles.formGrid}><label className={styles.field}><span>Customer</span><select required value={tenant} onChange={e=>choose(e.target.value)}><option value="">Choose customer</option>{model.data.items.map(x=><option key={x.tenant_id} value={x.tenant_id}>{x.name}</option>)}</select></label><label className={styles.field}><span>Currency</span><select value={currency} onChange={e=>setCurrency(e.target.value)}>{["PKR","USD","EUR","GBP","AED","SAR"].map(c=><option key={c}>{c}</option>)}</select></label><label className={styles.field}><span>Monthly amount</span><input type="number" min="0" max="1000000000" step=".01" required value={price} onChange={e=>setPrice(e.target.value)}/></label><label className={styles.field}><span>Agreement reference / audit reason</span><input required minLength={4} maxLength={400} value={reason} onChange={e=>setReason(e.target.value)}/></label></div><button disabled={saving||!tenant}>Save agreed monthly charge</button>{error&&<p className="err" role="alert">{error}</p>}</form></>}</div></section>
}
const statuses={implemented:"Implemented; requires usable site data",derivable:"Derivable after configuration",field_gated:"Requires field validation",requires_journey_logic:"Requires journey validation",external_data_required:"External integration required"};
export function SiteProfileEditor({tenantId,siteId,admin}){
 const [form,setForm]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[reason,setReason]=useState(""),[note,setNote]=useState("");
 const [attempt,retry]=useState(0);
 useEffect(()=>{
  let alive=true;setForm(null);setError("");setReason("");setNote("");
  if(!canOperate(admin?.role)||!tenantId||!siteId)return;
  (async()=>{
   try{
    const {data,error}=await supabase().rpc("wl_platform_site_profile",{p_tenant_id:tenantId,p_site_id:siteId});
    if(!alive)return;
    if(error||data?.site_id!==siteId||(data.tenant_id!=null&&data.tenant_id!==tenantId))throw Error();
    const days=data.working_days??[];
    if(!Array.isArray(days)||new Set(days).size!==days.length||days.some(d=>!Number.isInteger(d)||d<1||d>7))throw Error();
    setForm({site_type:data.site_type||"",open_time:data.open_time?.slice(0,5)||"",close_time:data.close_time?.slice(0,5)||"",overnight:!!data.overnight,working_days:days});
   }catch{if(alive)setError("The business profile could not be confirmed for this site.")}
  })();return()=>{alive=false};
 },[tenantId,siteId,admin?.role,attempt]);
 async function save(e){e.preventDefault();if(!form||busy||!canOperate(admin?.role)||reason.trim().length<4)return;
 if(form.open_time===form.close_time||form.overnight!==(form.close_time<form.open_time)){setError("Check opening and closing times and whether the shift ends the next day.");return}
 if(!confirm("Update this site's business hours and profile? Future analytics and reports use this schedule."))return;setBusy(true);setNote("");setError("");try{const r=await supabase().rpc("wl_platform_set_site_profile",{p_tenant_id:tenantId,p_site_id:siteId,p_site_type:form.site_type,p_open_time:form.open_time,p_close_time:form.close_time,p_overnight:form.overnight,p_working_days:form.working_days,p_reason:reason.trim()});if(r.error)throw r.error;
 const saved=r.data;
 if(saved?.site_id!==siteId||(saved.tenant_id!=null&&saved.tenant_id!==tenantId)||saved.site_type!==form.site_type||
   saved.open_time?.slice(0,5)!==form.open_time||saved.close_time?.slice(0,5)!==form.close_time||
   saved.overnight!==form.overnight||!Array.isArray(saved.working_days)||[...saved.working_days].sort().join()!==[...form.working_days].sort().join()){
   setForm(null);setError("Save result unconfirmed. Reload this profile before making another change.");return
 }
 setReason("");setNote("Business profile saved. Camera calibration and rule validation remain separate.")}catch(e){setError(say(e))}finally{setBusy(false)}}
 if(!canOperate(admin?.role))return null;
 const caps=form?catalogue[form.site_type]||[]:[];
 return <><section className={styles.card}><h3>Business profile & operating schedule</h3><p>Confirm with the customer before changing their report windows. Existing camera mappings are preserved.</p>{error&&<p role="alert" className="err">{error}</p>}{form?<form className={styles.form} onSubmit={save}><div className={styles.formGrid}><label className={styles.field}><span>Business type</span><select required value={form.site_type} onChange={e=>setForm({...form,site_type:e.target.value})}><option value="">Choose a profile</option>{[["office","Office"],["school","Education"],["restaurant","Restaurant"],["retail","Retail"],["factory","Factory"],["warehouse","Warehouse"],["clinic","Clinic"],["dark_store","Dark store"],["security_company","Security company"],["site_association","Site association"],["other","Other"]].map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label><label className={styles.field}><span>Opening time</span><input required type="time" value={form.open_time} onChange={e=>setForm({...form,open_time:e.target.value})}/></label><label className={styles.field}><span>Closing time</span><input required type="time" value={form.close_time} onChange={e=>setForm({...form,close_time:e.target.value})}/></label><label className={styles.field}><span>Service day closes</span><select value={form.overnight?"next":"same"} onChange={e=>setForm({...form,overnight:e.target.value==="next"})}><option value="same">Same day</option><option value="next">Next day</option></select></label></div><div className={styles.actions}>{["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map((day,i)=><label key={day} style={{display:"flex",alignItems:"center",gap:5}}><input type="checkbox" checked={form.working_days.includes(i+1)} onChange={e=>setForm({...form,working_days:e.target.checked?[...form.working_days,i+1].sort():form.working_days.filter(n=>n!==i+1)})}/>{day}</label>)}</div><label className={styles.field}><span>Confirmed requirements / audit reason</span><input required minLength={4} maxLength={400} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||!form.working_days.length}>Save business profile</button>{note&&<p role="status">{note}</p>}</form>:error?<button type="button" onClick={()=>retry(n=>n+1)}>Reload site profile</button>:<p role="status">Loading site profile…</p>}</section>{caps.length>0&&<section className={styles.card}><h3>Industry intelligence catalogue</h3><p>From the canonical intelligence policy. Capability availability is not a claim that the site's analytics are enabled or producing data.</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Insight</th><th>Readiness requirements</th><th>Source / validation</th></tr></thead><tbody>{caps.map(x=><tr key={x.key}><td>{x.key.replaceAll("_"," ")}</td><td>{statuses[x.status]||x.status}</td><td>{x.evidence}</td></tr>)}</tbody></table></div></section>}</>
}
