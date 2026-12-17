"use client";
import {recorderStatus} from "./recorder-status.mjs";
import RichText from "../rich-text";
import {useState} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "../owner/ui";
import SetupChecks from "./setup-checks";
import s from "./customer.module.css";

export default function ReviewSetup({siteId,ctx,cameras,stage,canManage,onRefresh,onMessage,onError}){
  const[busy,setBusy]=useState(false);const[answer,setAnswer]=useState("");
  async function recommend(){setBusy(true);const prompt="Review this site's WatchLog setup in plain customer language. Recommend what WatchLog should monitor, point out anything still missing, and clearly separate what the camera system already provides from what WatchLog adds. Do not make any camera-system changes.";try{
    const{data,error}=await supabase().functions.invoke("watchlog-ai",{body:{prompt,site_id:siteId,conversation_id:null}});
    if(error||data?.error||!data?.answer?.trim()||(data.site_id&&data.site_id!==siteId))throw Error();
    setAnswer(data.answer);
  }catch{onError("The recommendation could not be confirmed. Try again when the site is connected.")}finally{setBusy(false)}}
  async function saveStep(step){
    if(!canManage||busy||(step==="recommendation_reviewed"&&!answer))return;
    setBusy(true);
    try{
      const {data,error}=await supabase().rpc("wl_onboarding_advance",{p_site_id:siteId,p_step:step,p_done:true});
      if(error||data?.ok!==true||data.step!==step||data.done!==true)throw Error();
      onMessage(step==="approved"?"Setup approval saved. Check System Health for current coverage.":"Recommendation marked as reviewed.");
      await onRefresh();
    }catch{onError("The setup update could not be confirmed. Refresh setup before trying again.")}finally{setBusy(false)}
  }
  const approve=()=>saveStep("approved");

  const approvalDone=(ctx?.onboarding?.steps||[]).find(x=>x.key==="approval")?.done===true;

  const online=ctx?.connectivity?.agent_online;
  const recorder=recorderStatus(ctx);
  const monitored=cameras.filter(c=>c.monitor).length;
  const enc=encodeURIComponent(siteId);

  if(stage===6)return <Section first className={s.card} title="Current setup" note="Saved setup and current camera health are separate. Review the latest signal and recording checks in System Health.">
    <SetupChecks items={[
      {label:"WatchLog connection",value:online?"Connected":"Needs attention",tone:online?"ok":"warn"},
      {label:"Camera system",value:recorder.label,tone:recorder.ready?"ok":"unknown"},
      {label:"Cameras monitored",value:String(monitored)}
    ]}/>
    {!approvalDone&&<div style={{marginTop:16}}><Notice><b>Setup review still open</b> · Approving records your review of the plan. It does not turn on cameras or verify coverage.</Notice></div>}
    <div className={s.actions}>
      {canManage&&!approvalDone&&<button type="button" className="ow-btn" onClick={approve} disabled={busy} aria-busy={busy}>{busy?"Saving…":"Approve current setup"}</button>}
      <a className="ow-btn quiet" href={`/home/?site=${enc}`}>Open Home</a>
      <a className="ow-btn quiet" href={`/site-health/?site=${enc}`}>System Health</a>
    </div>
  </Section>;

  if(stage===4)return <Section first className={s.card} title="Review the recommended monitoring" note="WatchLog will combine your site details, camera choices and what your camera system can actually provide.">
    {answer&&<div className={`ow-panel ${s.answer}`}><div className="ow-label">WatchLog recommendation</div><RichText text={answer}/></div>}
    <div className={s.actions}>
      {canManage&&answer&&<button type="button" className="ow-btn" disabled={busy} onClick={()=>saveStep("recommendation_reviewed")}>Mark recommendation reviewed</button>}
      {canManage&&<button type="button" className={answer?"ow-btn quiet":"ow-btn"} onClick={recommend} disabled={busy} aria-busy={busy}>{busy?"Reviewing…":answer?"Refresh recommendation":"Prepare recommendation"}</button>}
    </div>
  </Section>;

  return <Section first className={s.card} title="Finish the monitoring setup" note="Review the essentials, then approve the current WatchLog plan for this site.">
    <SetupChecks items={[
      {label:"WatchLog connection",value:online?"Connected":"Needs attention",tone:online?"ok":"warn"},
      {label:"Camera system",value:recorder.label,tone:recorder.ready?"ok":"warn"},
      {label:"Cameras monitored",value:String(monitored)}
    ]}/>
    <div className={s.actions}>
      {canManage&&<button type="button" className="ow-btn" onClick={approve} disabled={busy} aria-busy={busy}>{busy?"Saving…":"Approve setup"}</button>}
      <a className="ow-btn quiet" href={`/ai/?site=${enc}`}>Ask WatchLog</a>
    </div>
  </Section>;
}
