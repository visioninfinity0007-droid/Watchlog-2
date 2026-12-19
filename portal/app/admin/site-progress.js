"use client";

import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";

const count=n=>Number.isSafeInteger(n)&&n>=0;
function uniqueRows(rows,tenant,site){
  return Array.isArray(rows)&&rows.every(r=>r?.id&&(!r.tenant_id||r.tenant_id===tenant)&&(!r.site_id||r.site_id===site))&&new Set(rows.map(r=>r.id)).size===rows.length;
}
function valid(d,tenant,site){
  return d?.tenant_id===tenant&&d.site_id===site&&Number.isFinite(Date.parse(d.as_of))&&
    [d.codes?.available,d.codes?.redeemed,d.installations?.registered,d.installations?.recent].every(count)&&
    d.installations.recent<=d.installations.registered&&
    uniqueRows(d.recorders,tenant,site)&&d.recorders.every(r=>typeof r?.id==="string"&&typeof r.recent==="boolean"&&typeof r.requires_setup==="boolean")&&
    uniqueRows(d.cameras,tenant,site)&&d.cameras.every(c=>typeof c?.id==="string"&&(c.last_capture===null||Number.isFinite(Date.parse(c.last_capture))))&&
    (d.latest_report===null||(typeof d.latest_report?.id==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d.latest_report.date)&&count(d.latest_report.revision)));
}

function nextStep(d,missing){
  if(!d.installations.registered){
    if(d.codes.redeemed)return ["Confirm the installation","A code was used, but no site computer is registered. Check the installer before issuing another code.","support"];
    if(d.codes.available)return ["Finish connecting the site computer","An unused code is still valid. Ask the installer to finish setup and check back here.","sites"];
    return ["Connect a site computer","The account administrator can issue a code for the installer after confirming the site.","sites"];
  }
  if(!d.installations.recent)return ["Check the site computer","No registration checked in within five minutes. Ask the installer to check power, network and the WatchLog service.","support"];
  if(!d.recorders.length||d.recorders.some(r=>r.requires_setup||!r.recent))
    return ["Check recorder setup","Confirm each recorder is linked to a connected computer. Keep the existing site when reconnecting equipment.","sites"];
  if(!d.cameras.length)return ["Choose cameras to monitor","Ask the installer to select cameras on the site computer, then refresh this list.","sites"];
  if(missing.length)return ["Review camera capture","Check the operating schedule and camera signal for the listed gaps. Quiet periods alone do not establish a fault.","sites"];
  if(!d.cameras.some(c=>c.last_capture))return ["Review the capture schedule","No recent capture was found. Confirm the expected hours and camera selection.","analytics"];
  if(!d.cameras.some(c=>c.analytics))return ["Review business priorities","Review the site profile, operating hours and camera roles before enabling analytics.","analytics"];
  return d.latest_report?["Review the latest saved report","Check which business measurements are available for the saved day.","reports"]:["Check reporting setup","Recent capture is available. Check the operating day and reporting schedule before expecting a saved report.","analytics"];
}

function ChangeReview({label,identity,children,href,action="Review with support"}){
  return <details style={{marginBlock:10,overflowWrap:"anywhere"}}>
    <summary style={{cursor:"pointer",paddingBlock:8}}>{label}</summary>
    <div className={styles.stack}>
      <strong>{identity}</strong>
      <small>Review only. Nothing has been changed or sent.</small>
      {children}
      <a className={styles.link} href={href}>{action}</a>
    </div>
  </details>;
}

function Computers({tenant,site,expected,support}){
 const [attempt,setAttempt]=useState(0),[state,setState]=useState(null);
 useEffect(()=>{
   if(!attempt)return;
   let active=true;
   (async()=>{
     try{
       const {data,error}=await supabase().rpc("wl_platform_installer_inventory");
       if(error||!Array.isArray(data?.items)||!count(data.total)||data.total<data.items.length)throw Error();
       const rows=data.items.filter(a=>a?.tenant_id===tenant&&a.site_id===site);
       if(!uniqueRows(rows,tenant,site)||rows.some(a=>!count(a.bound_recorders)))throw Error();
       if(active)setState({rows,partial:rows.length!==expected||data.total>data.items.length});
     }catch{if(active)setState({error:true})}
   })();
   return()=>{active=false};
 },[attempt,tenant,site,expected]);
 return <section aria-label="Registered site computers">
   <h3>Site computers</h3>
   <button className="ghost small" disabled={!!attempt&&!state} onClick={()=>{setState(null);setAttempt(n=>n+1)}}>{state?.error?"Retry computer list":attempt?"Refresh computers":"Review computers"}</button>
   {!!attempt&&!state&&<p role="status">Checking registered computers…</p>}
   {state?.error&&<p role="alert">Computer details unavailable. Check the connection before issuing another code.</p>}
   {state?.partial&&<p role="alert">The inventory may be incomplete. Confirm registrations before replacing a computer.</p>}
   {state?.rows&&!state.partial&&!state.rows.length&&<p>No registered computers at this site.</p>}
   {state?.rows?.map(a=><div className={styles.row} key={a.id}>
     <div style={{minWidth:0,overflowWrap:"anywhere"}}><strong>{a.hostname||"Computer name unavailable"}</strong><small>Version {a.agent_version||"unknown"} · {a.bound_recorders} linked recorders</small></div>
     <div>{a.connected===true?"Recent contact":a.last_seen_at?"No recent contact":"No check-in recorded"}<small>Last contact {adminDateTime(a.last_seen_at,"unknown")}</small>
       <ChangeReview label={"Disconnect or replace "+(a.hostname||"computer")} identity={"Registration "+a.id+" · Site "+site} href={support}>
         <p>{state.partial?"Inventory incomplete. Refresh computers and reconcile this registration before cutover.":a.connected===true?"Still connected. Schedule a handover before stopping this computer.":"No current check-in. A missing check-in does not confirm revocation."}</p>
         <p>Confirm the {a.bound_recorders} linked recorders and their channels. Ask support to verify the old registration can no longer connect. Keep this site and its history.</p>
         <p>For replacement, check the new registration and first capture on every expected channel. If either is missing, keep the old mapping for recovery and escalate before issuing another code.</p>
       </ChangeReview></div>
   </div>)}
   {state?.rows&&<p>Before replacement, confirm the old registration and linked recorders. A new code does not disconnect an existing computer. After installation, verify a new check-in and camera capture.</p>}
 </section>;
}
export default function SiteProgress({tenant,site,expanded,refreshKey}){
  const [revision,reload]=useState(0),[data,setData]=useState(null),[failed,setFailed]=useState(false);
  const [filter,setFilter]=useState("all");
  useEffect(()=>{
    let active=true;
    setData(null);setFailed(false);setFilter("all");
    (async()=>{
      try{
        const {data:d,error}=await supabase().rpc("wl_platform_site_history",{p_tenant_id:tenant,p_site_id:site.id,p_kind:"setup_progress"});
        if(error||!valid(d,tenant,site.id))throw Error();
        if(active)setData(d);
      }catch{if(active)setFailed(true)}
    })();
    return ()=>{active=false};
  },[tenant,site.id,revision,refreshKey]);
  const refresh=()=>reload(n=>n+1);
  if(failed)return <p role="alert">Setup could not be confirmed for {site.name}. <button onClick={refresh}>Retry site checks</button></p>;
  if(!data)return <p role="status">Checking equipment and reports for {site.name}…</p>;
  const {codes,installations,recorders,cameras,latest_report:report}=data;
  const missing=cameras.filter(c=>c.signal_expected!==false&&!c.last_capture);
  const [action,why,tab]=nextStep(data,missing);
  const url=tab=>"/admin/tenants/?"+new URLSearchParams({tenant,site:site.id,tab}).toString();
  const reportLink=url("reports")+(report?"&report="+encodeURIComponent(report.id):"");
  const shown=filter==="gaps"?missing:filter==="all"?cameras:cameras.filter(c=>c.recorder_id===filter);
  const recorderNames=new Map(recorders.map((r,i)=>[r.id,r.name||"Recorder "+(i+1)]));
  return <section className={styles.card} aria-label={"Site checks for "+site.name}>
    <div className={styles.actions}><strong>{site.name} · {site.timezone||"Time zone unconfirmed"}</strong><button className="ghost small" onClick={refresh}>Refresh site checks</button></div>
    <h2>{action}</h2><p>{why}</p>
    <div className={styles.detailGrid}>
      <div className={styles.kv}><small>Installation codes</small><strong>{codes.available} unused · {codes.redeemed} used</strong></div>
      <div className={styles.kv}><small>Computers seen in 5 minutes</small><strong>{installations.recent} of {installations.registered} registered</strong></div>
      <div className={styles.kv}><small>Configured equipment</small><strong>{recorders.length} recorders · {cameras.length} cameras</strong></div>
      <div className={styles.kv}><small>Camera capture in 24 hours</small><strong>{cameras.filter(c=>c.last_capture).length} of {cameras.length} cameras</strong></div>
    </div>
    <p className={ui.secondary}>Checked {adminDateTime(data.as_of)}. A capture confirms an image was saved. Review the report separately for business results.</p>
    <div className={styles.actions}>
      {tab==="sites"&&expanded?<a href={installations.registered?"#site-equipment":"#site-enrollment"}>Review setup</a>:<a href={tab==="reports"?reportLink:url(tab)}>{tab==="reports"?"Review saved results":tab==="analytics"?"Review site analytics":tab==="support"?"Get help for this site":"Review equipment"}</a>}
      {tab!=="reports"&&report&&<a href={reportLink}>Saved report · {report.date} · revision {report.revision}</a>}
    </div>
    {expanded&&<div id="site-equipment">
      <ChangeReview label="Review site removal and recovery" identity={site.name+" · Site "+site.id} href={url("support")} action="Review site access with support">
        <p>{installations.registered} registered computers · {recorders.length} recorders · {cameras.length} configured cameras · {codes.available} unused codes.</p>
        <p>{report?"Latest saved report "+report.date+" · revision "+report.revision+".":"Latest saved report unavailable."} Check historical access, attendance, incident evidence and billing before any decision.</p>
        <p>For an outage, refresh site checks and inspect the affected equipment below. Pause, archive and restoration require separate review.</p>
        <p>Permanent removal has no self-service undo. Only a customer owner or admin can review removal in Settings. Verify the site ID with them first.</p>
        <a href={reportLink}>Review report history</a>
      </ChangeReview>
      <Computers tenant={tenant} site={site.id} expected={installations.registered} support={url("support")}/>
      <h3>Recorders and cameras</h3>
      {recorders.map(r=><div className={styles.row} key={r.id}><strong>{recorderNames.get(r.id)}</strong><span>{r.requires_setup?"Setup required":r.recent?"Linked computer recently connected":"Check computer link"}</span></div>)}
      {!recorders.length&&<p>No configured recorders found.</p>}
      {!cameras.length?<p>No configured cameras found.</p>:<>
        <label className={styles.field}>Show cameras<select value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">All configured cameras</option><option value="gaps">Check capture ({missing.length})</option>
          {recorders.map(r=><option key={r.id} value={r.id}>{recorderNames.get(r.id)}</option>)}
        </select></label>
        {!shown.length&&<p role="status">No cameras match this selection.</p>}
        {shown.map(c=><div key={c.id} className={styles.row}>
          <div><strong>{c.name||"Channel "+c.channel}</strong><small>{recorderNames.get(c.recorder_id)||"Recorder link unconfirmed"} · Channel {c.channel??"unknown"} · {c.purpose||"Purpose unassigned"}</small></div>
          <div><span>{c.last_capture?"Last capture "+adminDateTime(c.last_capture):c.signal_expected===false?"Signal not expected":"No capture in 24 hours"}</span>
            <small>{c.analytics===true?"Analytics enabled":c.analytics===false?"Analytics off":"Analytics unconfirmed"}</small><a href={url("billing")+"&billing=features&camera="+encodeURIComponent(c.id)}>Check approvals for {c.name||"channel "+c.channel}</a>
            <ChangeReview label={"Stop, replace or remove "+(c.name||"channel "+c.channel)} identity={"Camera "+c.id+" · Site "+site.id} href={url("support")}>
              <p>{recorderNames.get(c.recorder_id)&&c.channel!=null?recorderNames.get(c.recorder_id)+" · Channel "+c.channel:"Mapping unconfirmed. Verify the recorder and channel before changing this view."}</p>
              <p>To stop monitoring, a customer owner or admin can edit camera selection in Setup. This disables analytics. Selecting it again requires a separate analytics check.</p>
              <p>For replacement, record the old camera ID and final capture. Verify the new view and first capture on the intended channel. If the view is wrong, stop the cutover and review the original mapping.</p>
              <p>For permanent removal, confirm history and billing with support. Removing a single camera never requires deleting this site.</p>
            </ChangeReview></div>
        </div>)}
      </>}
      <div className={styles.actions}><a href={url("analytics")}>Review camera roles</a><a href={url("billing")+"&billing=features"}>Check camera approvals</a><a href={url("support")}>Review site with support</a><a href={"/admin/tickets/?site="+encodeURIComponent(site.id)}>Check site tickets</a></div>
    </div>}
  </section>;
}
