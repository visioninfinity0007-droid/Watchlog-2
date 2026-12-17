"use client";
import {useEffect,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {isOwner} from "./admin-shell";
import SiteQuotes from "../owner/site-quotes";
import styles from "./admin.module.css";

const FEATURES={visitor_flow:"Visitor flow",vehicle_flow:"Vehicle flow",boundary_monitoring:"Boundary monitoring",zone_activity:"Area activity",dwell:"Time in area",checkout_activity:"Checkout activity",after_hours:"After-hours activity",line_crossing:"Crossing a line",zone_entry:"Entering an area",zone_exit:"Leaving an area",zone_presence:"Expected activity",zone_absence:"No activity",zone_dwell:"Time spent in area",occupancy:"Occupancy",schedule_activity:"Scheduled activity",vehicle_activity:"Vehicle activity",queue_wait:"Queue / waiting"};
const fresh=()=>({camera:"",feature:"",start:"",end:"",enabled:true,source:"purchase",ref:"",reason:""});
const localInput=v=>{if(!v)return "";const d=new Date(v);return Number.isFinite(d.getTime())?new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16):"";};
const pretty=v=>v?new Date(v).toLocaleString():"No end date";
export default function CameraFeatureWorkspace({tenantId,sites,admin,initialSite,onSiteChange,commercial}){
  const [siteId,setSiteId]=useState(()=>sites.some(s=>s.id===initialSite)?initialSite:"");
  const [data,setData]=useState(null),[error,setError]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false);
  const [draft,setDraft]=useState(fresh),[reason,setReason]=useState(""),[revision,setRevision]=useState(0);
  const selected=sites.some(s=>s.id===siteId)?siteId:"",scope=data?.site_id===selected&&data?.tenant_id===tenantId?data:null;
  const canWrite=isOwner(admin?.role),cameras=scope?.cameras||[],features=scope?.features||[],missing=scope?.unreconciled||[];
  useEffect(()=>{let cancelled=false;setData(null);setDraft(fresh());setReason("");setError("");if(selected)supabase().rpc("wl_platform_camera_features",{p_tenant:tenantId,p_site:selected}).then(({data,error})=>{if(cancelled)return;if(error)setError(say(error));else if(data?.tenant_id!==tenantId||data?.site_id!==selected||!Array.isArray(data?.cameras)||new Set(data.cameras.map(c=>c?.id)).size!==data.cameras.length||data.cameras.some(c=>!c?.id||(c.site_id&&c.site_id!==selected)||(c.tenant_id&&c.tenant_id!==tenantId))||!Array.isArray(data?.features)||data.features.some(f=>!f?.camera_id||!data.cameras.some(c=>c.id===f.camera_id)||(f.site_id&&f.site_id!==selected)||(f.tenant_id&&f.tenant_id!==tenantId))||!Array.isArray(data?.unreconciled)||typeof data?.managed!=="boolean")setError("Commercial inventory could not be verified.");else setData(data);}).catch(()=>{if(!cancelled)setError("Commercial inventory could not be loaded.");});return()=>{cancelled=true;};},[tenantId,selected,revision]);
  const patch=(key,value)=>setDraft(d=>({...d,[key]:value}));
  function edit(row){setDraft({camera:row.camera_id,feature:row.feature_key,start:localInput(row.starts_at),end:localInput(row.ends_at),enabled:row.enabled===true,source:row.source,ref:row.authorization_ref||"",reason:""});}
  async function save(e){
    e.preventDefault();if(!scope||!canWrite||busy||!cameras.some(c=>c.id===draft.camera)||!Object.hasOwn(FEATURES,draft.feature)||draft.ref.trim().length<4||draft.reason.trim().length<4)return;
    const start=new Date(draft.start),end=draft.end?new Date(draft.end):null;
    if(!Number.isFinite(start.getTime())||(end&&(!Number.isFinite(end.getTime())||end<=start))){setError("Enter a valid start and later end time.");return;}
    if(!confirm("Record this approved feature authorization for the selected camera? This changes commercial access, not a payment."))return;
    setBusy(true);setError("");setNote("");
    try{const {error}=await supabase().rpc("wl_platform_set_camera_feature",{p_tenant:tenantId,p_site:selected,p_camera:draft.camera,p_key:draft.feature,p_starts:start.toISOString(),p_ends:end?.toISOString()||null,p_enabled:draft.enabled,p_source:draft.source,p_ref:draft.ref.trim(),p_reason:draft.reason.trim()});
    if(error)setError(say(error));else{setNote("Authorization recorded. The site inventory has been refreshed.");setRevision(n=>n+1);}}
    catch{setError("Authorization could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
  }
  async function enroll(){
    if(!scope||!canWrite||busy||scope.managed||missing.length||reason.trim().length<4)return;
    if(!confirm("Enroll this site in camera-specific commercial enforcement? Existing enabled rules must be reconciled; this cannot be undone here."))return;
    setBusy(true);setError("");setNote("");
    try{const {error}=await supabase().rpc("wl_platform_enroll_camera_entitlements",{p_tenant:tenantId,p_site:selected,p_reason:reason.trim()});if(error)setError(say(error));else{setNote("Commercial enforcement enabled for this site.");setRevision(n=>n+1);}}
    catch{setError("Enrollment could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
  }
  const requested=typeof window==="undefined"?"":new URLSearchParams(location.search).get("camera");
  const target=requested?cameras.find(c=>c.id===requested):null;
  const siteUrl="/admin/tenants/?"+new URLSearchParams({tenant:tenantId,site:selected,tab:"sites"});
  const name=id=>cameras.find(c=>c.id===id)?.name||cameras.find(c=>c.id===id)?.channel||"Camera not in current inventory";
  return <section className={styles.card}><h2>Camera feature authorizations</h2><p className="muted">Record verified commercial approvals. This does not charge a customer or create an invoice.</p>
    <label className={styles.field}><span>Site</span><select value={selected} disabled={busy} onChange={e=>{setSiteId(e.target.value);onSiteChange?.(e.target.value);setNote("");}}><option value="" disabled>Choose site</option>{sites.map(s=><option key={s.id} value={s.id}>{s.name}{sites.some(x=>x.id!==s.id&&x.name===s.name)?" · "+s.id.slice(-8):""}</option>)}</select></label>
    {error&&<div className="err" role="alert">{error}</div>}{note&&<p role="status">{note}</p>}
    <button className="ghost small" disabled={!selected||busy} onClick={()=>setRevision(n=>n+1)}>Refresh inventory</button>
    {!scope?error?null:<p className="muted">{selected?"Awaiting verified commercial inventory.":"Choose a customer site."}</p>:requested?<section aria-label="Camera approval review">
        <a href={siteUrl}>Return to site equipment</a>
        {!target?<p role="alert">This camera could not be verified at this site. Choose a camera from site equipment.</p>:<>
          <h3>{target.name||"Camera"} · Channel {target.channel??"unknown"}</h3>
          <p>{target.configured?"Selected for monitoring":"Monitoring selection unconfirmed"} · {target.analytics_enabled?"Analytics enabled":"Analytics not confirmed active"}</p>
          <p>Read-only review. A recorded approval alone does not confirm measurements or payment.</p>
          {features.filter(f=>f.camera_id===requested).map(f=><div key={f.feature_key} className={styles.row}><strong>{FEATURES[f.feature_key]||f.feature_key}</strong><span>{f.effective?"Current":f.enabled?"Outside effective dates":"Disabled"}</span><small>{pretty(f.starts_at)} to {pretty(f.ends_at)}</small></div>)}
          {!features.some(f=>f.camera_id===requested)&&<p>No recorded approvals for this camera.</p>}
          {missing.some(f=>f.camera_id===requested)&&<p role="alert">A configured rule has no current authorization. Check the signed service scope.</p>}
          <a href={siteUrl.replace("tab=sites","tab=billing&billing=features")}>Review all site approvals</a>
        </>}
      </section>:<>
      <p><strong>{scope.managed?"Commercial enforcement active":"Existing service ? not enrolled"}</strong> ? {features.length} recorded authorizations ? {missing.length} enabled rules without a current authorization</p>
      {missing.length>0&&<div className={styles.dangerBox}><h3>Reconcile before enrollment</h3><ul>{missing.map(r=><li key={r.rule_id}>{name(r.camera_id)} ? {FEATURES[r.feature_key]||r.feature_key||"Unmapped activity"} ({r.name})</li>)}</ul></div>}
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Camera / feature</th><th>Authorization</th><th>Period (local device time)</th><th>Reference</th><th></th></tr></thead><tbody>{features.map(f=><tr key={f.camera_id+":"+f.feature_key}><td><strong>{name(f.camera_id)}</strong><div>{FEATURES[f.feature_key]||f.feature_key}</div></td><td>{f.effective?"Current":f.enabled?"Outside effective dates":"Disabled"}<div className="muted">{f.source==="purchase"?"Purchase":"Administrative override"}</div></td><td>{pretty(f.starts_at)} ? {pretty(f.ends_at)}</td><td>{f.authorization_ref}</td><td>{canWrite&&<button className="ghost small" disabled={busy} onClick={()=>edit(f)}>Edit</button>}</td></tr>)}{!features.length&&<tr><td colSpan={5}>No commercial authorizations recorded.</td></tr>}</tbody></table></div>
      {canWrite?<><form className={styles.form} onSubmit={save}><h3>Record or change authorization</h3><div className={styles.formGrid}>
      <label className={styles.field}><span>Camera</span><select required value={draft.camera} disabled={busy} onChange={e=>patch("camera",e.target.value)}><option value="">Choose camera</option>{cameras.map(c=><option key={c.id} value={c.id}>{c.name||c.channel}{c.configured===false?" (not configured)":""}</option>)}</select></label>
      <label className={styles.field}><span>Feature</span><select required value={draft.feature} disabled={busy} onChange={e=>patch("feature",e.target.value)}><option value="">Choose feature</option>{Object.entries(FEATURES).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label className={styles.field}><span>Effective from (local device time)</span><input type="datetime-local" required value={draft.start} onChange={e=>patch("start",e.target.value)}/></label>
      <label className={styles.field}><span>Expires (optional, local device time)</span><input type="datetime-local" value={draft.end} onChange={e=>patch("end",e.target.value)}/></label>
      <label className={styles.field}><span>Approval source</span><select value={draft.source} onChange={e=>patch("source",e.target.value)}><option value="purchase">Purchase</option><option value="administrative_override">Administrative override</option></select></label>
      <label className={styles.field}><span>Contract or approval reference</span><input required minLength={4} maxLength={200} value={draft.ref} onChange={e=>patch("ref",e.target.value)}/></label></div>
      <label><input type="checkbox" checked={draft.enabled} onChange={e=>patch("enabled",e.target.checked)}/> Authorization enabled</label>
      <label className={styles.field}><span>Audit reason</span><textarea required minLength={4} maxLength={500} value={draft.reason} onChange={e=>patch("reason",e.target.value)}/></label><button disabled={busy}>Record authorization</button></form>
      {!scope.managed&&<div className={styles.dangerBox}><h3>Enroll site</h3><p>Only after the signed service scope is reconciled. This will enforce the recorded camera features.</p><label className={styles.field}><span>Enrollment approval reason</span><textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={busy||missing.length>0||reason.trim().length<4} onClick={enroll}>Enroll reconciled site</button></div>}</>:<p className="muted">Only the Platform Owner can change commercial authorizations.</p>}
    </>}
    {selected&&<SiteQuotes key={tenantId+":"+selected} siteName={sites.find(s=>s.id===selected)?.name} siteId={selected} tenantId={tenantId} role={admin?.role} commercial={commercial} onFulfilled={()=>setRevision(n=>n+1)}/>}
  </section>;
}
