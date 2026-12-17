"use client";

import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";

const count=n=>Number.isSafeInteger(n)&&n>=0;
function valid(d,tenant,site){
  return d?.tenant_id===tenant&&d.site_id===site&&Number.isFinite(Date.parse(d.as_of))&&
    [d.codes?.available,d.codes?.redeemed,d.installations?.registered,d.installations?.recent].every(count)&&
    d.installations.recent<=d.installations.registered&&
    Array.isArray(d.recorders)&&d.recorders.every(r=>typeof r?.id==="string"&&typeof r.recent==="boolean"&&typeof r.requires_setup==="boolean")&&
    Array.isArray(d.cameras)&&d.cameras.every(c=>typeof c?.id==="string"&&(c.last_capture===null||Number.isFinite(Date.parse(c.last_capture))))&&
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
          <div><strong>{c.name||"Channel "+c.channel}</strong><small>{recorderNames.get(c.recorder_id)||"Recorder link unconfirmed"} · {c.purpose||"Purpose unassigned"}</small></div>
          <div><span>{c.last_capture?"Last capture "+adminDateTime(c.last_capture):c.signal_expected===false?"Signal not expected":"No capture in 24 hours"}</span>
            <small>{c.analytics?"Analytics enabled":"Analytics off"}</small></div>
        </div>)}
      </>}
      <div className={styles.actions}><a href={url("analytics")}>Review camera roles</a><a href={url("billing")+"&billing=features"}>Check camera approvals</a><a href={url("support")}>Review site with support</a></div>
    </div>}
  </section>;
}
