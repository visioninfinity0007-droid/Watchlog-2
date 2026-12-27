"use client";
import {factoryLink} from "../factory-route.mjs";
import RecorderBoard from "../recorder-board";
import {recorderStatus} from "./recorder-status.mjs";
import {useState} from "react";
import {withSite} from "../site-context";
import {OwnerPage,SiteSelect,Lead,RailSection,Stat,Summary,Empty,Loading,Notice} from "../owner/ui";
import useSetupBase from "./use-setup-base";

import ConnectSite from "./connect-site";
import CameraSetup from "./camera-setup";
import ReviewSetup from "./review-setup";
import s from "./customer.module.css";

const COPY={1:["Understand your business","Confirm the business profile once, then continue with camera connection."],2:["Connect the camera system","Install WatchLog at the site and I’ll find the camera system and cameras."],3:["Choose the cameras that matter","Name the cameras you use and tell WatchLog what each one watches."],4:["Review the monitoring plan","I’ll recommend a practical setup based on this site and its cameras."],5:["Finish setup","Review the current plan before WatchLog begins monitoring this site."],6:["Review site readiness","Check camera health and confirm which measurements are active."]};
const STEPS=[[1,"Business profile"],[2,"Connect cameras"],[3,"Choose cameras"],[4,"Review plan"],[5,"Approve"]];

function StepLedger({stage}){
  return <ol className={s.steps} aria-label="Setup progress">
    {STEPS.map(([n,label])=>{
      const state=stage>n?"done":stage===n?"current":"pending";
      return <li key={n} className={s[state]} aria-current={state==="current"?"step":undefined}>
        <span className={s.stepNo} aria-hidden="true">{state==="done"?"✓":n}</span>
        <span className={s.stepText}><b>{label}</b><small>{state==="done"?"Done":state==="current"?"Current step":"Pending"}</small></span>
      </li>;
    })}
  </ol>;
}

export default function CustomerSetup(){
  const b=useSetupBase();
  const[message,setMessage]=useState(null);
  const note=message?.site===b.siteId?message.text:"";
  const setNote=text=>setMessage({site:b.siteId,text});
  async function done(msg){setNote(msg);await b.refresh()}

  const ctx=b.ctx;
  const online=ctx?.connectivity?.agent_online;
  const recorder=recorderStatus(ctx);
  const approved=ctx?.onboarding?.steps?.some(x=>x.key==="approval"&&x.done===true);
  const monitored=b.cameras.filter(c=>c.monitor).length;
  const known=Boolean(ctx);
  const requestCameras=known&&typeof window!=="undefined"&&new URLSearchParams(window.location.search).get("step")==="cameras";
  const params=requestCameras?new URLSearchParams(window.location.search):null;
  const targeted=b.canManage&&params?.has("camera");
  const focus=targeted&&params.getAll("site").length===1&&params.get("site")===b.siteId&&params.getAll("camera").length===1?
    b.cameras.filter(c=>c.id&&c.id===params.get("camera")):[];
  const item=focus.length===1?focus[0]:null;
  const editing=b.stage>=4&&requestCameras&&!targeted;
  const preview=b.canManage&&b.stage<3&&b.cameras.length>0;
  const connection=!known?null:online==null?"Unknown":online?"Connected":"Waiting";
  const cameraSystem=!known?null:recorder.label;
  const found=!known?null:b.cameras.length?String(b.cameras.length):"None yet";
  const stepNo=b.stage>=1&&b.stage<=5?b.stage:null;

  let leadTone="unknown";
  let leadBody=COPY[b.stage]?.[1];
  if(b.stage===6){
    leadTone=online&&recorder.ready&&approved&&monitored?"ok":"warn";
    if(!recorder.ready||!monitored)leadBody="Check recorder connections and camera selection before relying on coverage.";
    if(online==null)leadBody="Connection status is unavailable. Check System Health before relying on monitoring.";
    else if(!online)leadBody="Monitoring was set up, but the site connection is not responding right now. Check System Health.";
  }

  const rail=b.siteId&&known?<>
    <RailSection label="Site connection">
      <Stat label="WatchLog connection" value={connection}/>
      <Stat label="Camera system" value={cameraSystem}/>
      <Stat label="Cameras found" value={found}/>
      <Stat label="Cameras selected" value={b.cameras.length?String(monitored):null} muted={!b.cameras.length}/>
    </RailSection>
    <RailSection label="Help">
      <a className="ow-rail-link" href={withSite("/site-health/",b.siteId)}>System Health<i>→</i></a>
      <div className="ow-ask">
        <a href={withSite("/ai/?prompt="+encodeURIComponent("What is still missing from this site's setup, and what should I do next?"),b.siteId)}>What should I do next?</a>
      </div>
    </RailSection>
  </>:null;

  const summary=rail?<Summary items={[
    {value:stepNo?"Step "+stepNo+" of 5":!approved?"Review open":"Approved",label:"Setup"},
    {value:connection||"Not available",label:"WatchLog connection",muted:!online},
    {value:b.cameras.length?String(monitored):"None yet",label:"Cameras selected",muted:!b.cameras.length}
  ]}/>:null;

  const help=typeof window!=="undefined"&&new URLSearchParams(location.search).get("help")==="1";
  if(help&&b.resolved&&b.siteId&&b.site?.id===b.siteId){
    const link=url=>factoryLink(url,b.siteId,"",location.search);
    const topics=[
      ["Missing activity","Check coverage for the selected day before comparing results.","Review report","/reports/?view=yesterday"],
      ["Camera unavailable","Check the connection and the last confirmed coverage.","System health","/site-health/"],
      ["An incident needs review","Check the event time and available evidence before taking action.","Open incidents","/incidents/?queue=unresolved"],
      b.canManage&&["Attendance differs","Compare staff records with the official register.","Staff register","/people/#staff-source"],
      b.canManage&&["Working hours changed","Confirm shifts, breaks and closed days.","Operating calendar","/settings/#operating-calendar"],
      ["Site setup","Review the site connection and next steps.","Open setup","/setup/"]
    ].filter(Boolean);
    return <OwnerPage active="Setup" email={b.email} siteId={b.siteId} title="Help & support" kicker={[b.site.name]}>
      {b.error&&<Notice tone="bad">Site status unavailable. <button className="ow-btn quiet" onClick={()=>b.refresh()}>Retry</button></Notice>}
      <h2>What needs attention?</h2>
      <div className="support-options">{topics.map(([topic,detail,action,url])=>
        <section key={topic}><h3>{topic}</h3><p>{detail}</p>
          <a href={link(url)}>{action} →</a>
          <a href={link("/ai/?prompt="+encodeURIComponent(topic+". What can I check at this site?"))} aria-label={"Ask WatchLog about "+topic}>Ask about this</a>
        </section>)}</div>
    </OwnerPage>
  }
  const confirmedEmpty=b.resolved&&!b.siteId&&!b.sites.length&&!b.error;

  return <OwnerPage active="Setup" email={b.email} siteId={b.siteId}
    kicker={["Setup & Support",b.site?.name]}
    title={b.site?`Set up ${b.site.name} with WatchLog`:confirmedEmpty?"Set up your first site":b.error?"Setup unavailable":"Checking your site setup…"}
    actions={<SiteSelect sites={b.sites} value={b.siteId} onChange={b.choose}/>}
    rail={rail}
    summary={summary}>
    {b.error&&<div style={{marginBottom:14}}><Notice tone="bad">{b.error} <button type="button" className="ow-btn quiet" onClick={()=>b.siteId?b.refresh():b.reloadSites()}>Retry setup</button></Notice></div>}
    {note&&<div style={{marginBottom:14}}><Notice tone="ok">{note}</Notice></div>}
    {b.error&&!known?null:!b.resolved?<Loading label="Checking your site setup…"/>
      :confirmedEmpty?<Empty title="Add a site first" action={<a className="ow-btn" href="/settings/">Open Settings</a>}>Create the site in Settings, then come back here and WatchLog will guide the connection.</Empty>
      :!known&&!b.error?<Loading label="Checking this site's setup"/>
      :<>
        {b.canManage&&known&&<nav className="ow-next" aria-label="Plan camera uses"><a href={withSite("/analytics/cameras/",b.siteId)}>Camera plan</a></nav>}
        {targeted&&<section className="ow-sec"><h2>{item?item.name||"Selected camera":"Camera unavailable at this site"}</h2>
          {item&&<p>Channel {item.physical_channel||item.channel} · {item.monitor?"Selected":"Not selected"} · Area {item.purpose&&item.purpose!=="custom"?item.purpose.replaceAll("_"," "):"not specified"}</p>}
          <p>Read-only review. Confirm the recorder and location before changing camera settings.</p>
          <a href={withSite("/setup/?step=cameras",b.siteId)}>Return to camera setup</a></section>}
        {preview&&<section className="ow-sec" aria-label="Saved camera inventory">
          <h2>Review cameras before setup</h2>
          <p>{b.cameras.length} saved · {monitored} selected for monitoring · {b.cameras.length-monitored} not selected. Selection alone does not confirm live coverage.</p>
          <p>{b.stage===1?"Confirm the profile and working hours before editing camera choices.":"Verify the connection before editing camera choices."} You can inspect the inventory below without changing settings.</p>
          <nav className="ow-next" aria-label="Camera review next steps">
            {b.stage===1&&<a href={withSite("/business-profile/",b.siteId)}>Continue business profile</a>}
            <a href={withSite("/site-health/",b.siteId)}>Check connection and recording</a>
            <a href={withSite("/people/?tab=today",b.siteId)}>Check camera observations</a>
          </nav>
        </section>}
        {b.canManage&&<details key={b.siteId} open={Boolean(preview&&requestCameras)}><summary>Review all recorder channels</summary><RecorderBoard site={b.siteId} preview={preview}/></details>}
        <StepLedger stage={b.stage===6&&!approved?5:b.stage}/>
        {editing&&<Notice>Review camera choices for {b.site?.name}. Saving changes will leave setup approval unchanged. <a href={withSite("/setup/",b.siteId)}>Return to setup</a></Notice>}
        <Lead tone={leadTone} title={b.stage===6?online?"WatchLog is connected":"Site connection needs attention":COPY[b.stage]?.[0]||"Setup"} body={leadBody}/>
        <p className="ow-muted">{b.canManage?"Owner or administrator":"Ask your owner or administrator"} · {stepNo?"Step "+stepNo+" of 5":"Review site readiness"}</p>
        {recorder.multiple&&<Notice>{recorder.label}. Check each recorder in <a href={withSite("/site-health/",b.siteId)}>System Health</a> before relying on all cameras.</Notice>}
        {b.stage===1&&<Empty title="Confirm your business profile" action={b.canManage?<a className="ow-btn" href={withSite("/business-profile/",b.siteId)}>Confirm business profile</a>:null}>Your industry, operating hours and priorities are stored in one profile. You will not need to enter them again in camera setup.</Empty>}
        {b.stage===2&&<ConnectSite key={b.siteId} site={b.site} siteId={b.siteId} ctx={b.ctx} cameras={b.cameras} canManage={b.canManage} onRefresh={b.refresh} onMessage={setNote} onError={b.setError}/>}
        {!targeted&&(b.stage===3||editing)&&<CameraSetup editing={editing} recorders={ctx?.recorders||[]} key={b.siteId} siteId={b.siteId} siteType={b.ctx?.business_context?.site_type||b.site?.site_type} cameras={b.cameras} patch={b.patch} canManage={b.canManage} onSaved={done} onError={b.setError}/>}
        {b.stage>=4&&!editing&&<ReviewSetup key={b.siteId} siteId={b.siteId} ctx={b.ctx} cameras={b.cameras} stage={b.stage} canManage={b.canManage} onRefresh={b.refresh} onMessage={setNote} onError={b.setError}/>}
        {!b.canManage&&b.stage<6&&<div style={{marginTop:16}}><Notice>Only an account owner or admin can change this site's setup.</Notice></div>}
      </>}
    {known&&b.siteId&&<section className="ow-sec"><h2>From setup to daily use</h2>
      <p role="status">{online==null?"Connection unconfirmed. Check System Health.":!online?"Restore the site connection first.":!recorder.ready?"Check each recorder before relying on coverage.":!monitored?"Choose monitored cameras before checking results.":!approved?"Review the monitoring plan with an owner or admin.":"Setup approved. Check the latest completed day for measured results."}</p>
      <p>Confirm your business priorities and hours, connect the installation and name each monitored area. Choose measurements for eligible cameras. Review the quote before approving service.</p>
      <nav aria-label="Setup follow-up" className="ow-next">
        {b.canManage&&<a href={withSite("/business-profile/",b.siteId)}>Profile and hours</a>}
        {b.stage>=4&&!editing&&<a href={withSite("/setup/?step=cameras",b.siteId)}>Review cameras and areas</a>}
        {b.canManage&&b.stage>=3&&<a href={withSite("/analytics/studio/",b.siteId)}>Camera measurements</a>}
        {b.canManage&&<a href={withSite("/settings/#service-proposals",b.siteId)}>Quotes and approval</a>}
        <a href={withSite("/site-health/",b.siteId)}>Verify connection</a>
        <a href={withSite("/home/#management-goals",b.siteId)}>Daily goals</a>
        {approved&&monitored>0&&<a href={withSite("/analytics/?days=1",b.siteId)}>Check measured results</a>}
      </nav><p>Approval does not confirm that measurements have been recorded. Check results in Insights.</p>
    </section>}
  </OwnerPage>;
}
