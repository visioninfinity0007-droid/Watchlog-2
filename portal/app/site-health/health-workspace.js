"use client";

import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {cameraAction,cameraStatus,cameraStatusView,cameraSummary,isCountedCamera,recordingView as cameraRecordingView} from "../../lib/camera-status";
import {requireTenant} from "../shell";
import {rememberSite,selectedSiteId,withSite} from "../site-context";
import {coverageTruth,OwnerPage,SiteSelect,Lead,Section,Row,Status,Ledger,RailSection,Stat,Figure,Summary,Empty,Loading,Notice,AskLinks,ratioPct} from "../owner/ui";
import {currentRecorderRows,recorderImpact,recorderSummaryFrom} from "./recorder-impact";

function human(v){return String(v||"").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase())}
function ago(ts){
  if(!ts)return"Never";
  const s=Math.max(0,Math.round((Date.now()-Date.parse(ts))/1000));
  if(s<60)return s+"s ago";
  if(s<3600)return Math.round(s/60)+"m ago";
  if(s<86400)return Math.round(s/3600)+"h ago";
  return Math.round(s/86400)+"d ago";
}
function siteTime(ts,timeZone,withDay){
  if(!ts)return"";
  try{return new Intl.DateTimeFormat("en-PK",{timeZone:timeZone||"Asia/Karachi",...(withDay?{day:"numeric",month:"short"}:{}),hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(ts))}
  catch{return String(ts)}
}
function duration(seconds){
  const s=Math.max(0,Math.round(Number(seconds)||0));
  if(s<60)return"under a minute";
  const m=Math.round(s/60);
  if(m<60)return m+" min";
  const h=Math.floor(m/60),r=m%60;
  return h+" h"+(r?" "+r+" min":"");
}
function healthView(state){
  switch(String(state||"unknown").toLowerCase()){
    case"operational":return{label:"Healthy",tone:"ok"};
    case"degraded":return{label:"Needs attention",tone:"warn"};
    case"offline":return{label:"Offline",tone:"bad"};
    default:return{label:"Not verified",tone:"unknown"};
  }
}
function recordingView(state){
  switch(String(state||"unknown").toLowerCase()){
    case"recording":return{label:"Confirmed",tone:"ok"};
    case"not_recording":return{label:"Not recording",tone:"bad"};
    case"storage_fault":return{label:"Needs attention",tone:"warn"};
    case"no_signal":return{label:"No video signal",tone:"unknown"};
    default:return{label:"Not verified",tone:"unknown"};
  }
}
// Customer wording for a reported fault, and whether the owner (rather than WatchLog) needs to act.
// 0207 audit: report actions about what a camera can see (glare, darkness, angle, lens) belong on System Health.
const VIEW_WORDS=/glare|too dark|dark view|darkness|night ?time|night visib|night vision|visibility|black (view|recording)|obscur|blurr|lens|camera angle|illumination|lighting/i;
export function cameraViewIssues(items,date){
  return (Array.isArray(items)?items:[]).filter(a=>a&&VIEW_WORDS.test(String(a.title||"")+" "+String(a.body||""))).slice(0,4)
    .map((a,i)=>({key:a.id||String(i),title:String(a.title||"Check a camera view"),body:String(a.body||""),date:dayName(date)}));
}
function dayName(d){
  try{return new Intl.DateTimeFormat("en-PK",{day:"numeric",month:"short",timeZone:"UTC"}).format(new Date(d+"T00:00:00Z"))}catch{return String(d||"")}
}

// 6 Nov 2026 audit: the same fault on several cameras is one card listing the cameras.
export function groupFaults(faults){
  const groups=new Map();
  for(const f of faults||[]){
    const v=faultView(f),key=v.label+"|"+v.action;
    const g=groups.get(key)||{key,view:v,cameras:[]};
    if(f?.camera&&!g.cameras.includes(f.camera))g.cameras.push(f.camera);
    groups.set(key,g);
  }
  return [...groups.values()];
}

function faultView(f){
  const key=String(f?.reason||f?.reason_code||f?.type||f?.fault_type||"").toLowerCase();
  const views={
    agent_unreachable:["WatchLog connection lost","Check that the WatchLog computer at the site is switched on and online.",true],
    nvr_unreachable:["Camera system unreachable","Check that the recorder is powered and connected to the site network.",true],
    nvr_auth_failed:["Camera system sign-in failed","The recorder sign-in may have changed. Update it in Setup & Support.",true],
    storage_fault:["Camera system storage issue","Check the recorder's storage drive.",true],
    storage_degraded:["Camera system storage needs attention","Check the recorder's storage drive soon.",true],
    disk_full:["Camera system storage is full","Free up or replace the recorder's storage.",true],
    video_loss:["Camera disconnected","The recorder has lost this camera. Check its power and cable.",true],
    camera_offline:["Camera offline","Check the camera's power and cable.",true],
    not_recording:["Recording is not confirmed","Check the recording schedule on the recorder.",true],
    recording_storage_fault:["Recording storage issue","Check the recorder's storage drive.",true],
    tamper:["View blocked or too dark","The recorder reports this camera cannot see. At night this usually means the area is too dark: add a light or check the camera's night vision. By day, check nothing is covering the camera.",true]
  };
  const v=views[key]||["Monitoring issue","WatchLog is checking this issue.",false];
  return{label:v[0],action:v[1],owner:v[2]};
}
function gapCause(cause){
  const key=String(cause||"").toLowerCase();
  if(key==="agent_unreachable")return"Site connection lost";
  if(key==="no_authoritative_agent")return"Site was not connected";
  return"Monitoring not verified";
}
function recorderView(row){
  const state=String(row?.state||"unknown").toLowerCase();
  const issue=String(row?.issue||"").toLowerCase();
  if(state==="healthy")return{label:"Available",tone:"ok",body:"This recorder is available to WatchLog.",action:"No owner action required"};
  if(state==="offline")return{label:"Unavailable",tone:"bad",body:"WatchLog cannot reach this recorder right now.",action:"Check that the recorder is powered and connected to the site network."};
  if(state==="attention"&&issue==="sign_in")return{label:"Needs attention",tone:"warn",body:"WatchLog cannot sign in to this recorder.",action:"The recorder sign-in may have changed. Update it in Setup & Support."};
  if(state==="attention"&&issue==="storage")return{label:"Needs attention",tone:"warn",body:"This recorder's storage needs attention.",action:"Check the recorder's storage drive."};
  if(state==="attention")return{label:"Needs attention",tone:"warn",body:"This recorder needs checking.",action:"Check the recorder at the site."};
  return{label:"Not verified",tone:"unknown",body:"WatchLog has not verified this recorder's current state yet.",action:"No owner action yet"};
}

export default function HealthWorkspace(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[siteId,setSiteId]=useState("");
  const[ctx,setCtx]=useState(null);
  const[recorderSummary,setRecorderSummary]=useState(null);
  const[error,setError]=useState("");
  const[loading,setLoading]=useState(true);
  const[inputBusy,setInputBusy]=useState("");
  const[viewIssues,setViewIssues]=useState([]);

  const scope=useRef(0),sequence=useRef(0),selected=useRef("");
  const load=useCallback(async()=>{
    const current=++scope.current;
    setLoading(true);setError("");
    try{
      const g=await requireTenant();if(!g||current!==scope.current)return;
      setEmail(g.session.user.email||"");
      const s=await supabase().rpc("wl_sites");
      if(current!==scope.current)return;
      if(s.error||!Array.isArray(s.data))throw Error("Could not load your sites.");
      const list=s.data,requested=new URLSearchParams(location.search).get("site");
      setSites(list);
      const row=requested?list.find(x=>x.id===requested):list.find(x=>x.id===selectedSiteId())||list[0];
      if(!row){if(requested)throw Error("This site is unavailable. Choose an assigned site.");setLoading(false);return}
      selected.current=row.id;setSiteId(row.id);rememberSite(row.id,row.name||"");
    }catch(e){if(current===scope.current){setError(say(e));setLoading(false)}}
  },[]);

  const refresh=useCallback(async id=>{
    if(!id||selected.current!==id)return;
    const current=++sequence.current;
    setLoading(true);
    try{
      const sb=supabase();
      const[r,recorders]=await Promise.all([
        sb.rpc("wl_ai_context",{p_site_id:id}),
        sb.rpc("wl_my_site_recorders",{p_site_id:id})
      ]);
      if(current!==sequence.current)return;
      const data=r.data;
      if(r.error||!data||!Array.isArray(data.cameras)||(data.site?.id&&data.site.id!==id)||
        (recorders.data?.site_id&&recorders.data.site_id!==id)||data.cameras.some(c=>!c?.id||(c.site_id&&c.site_id!==id)))
        throw Error("Could not verify monitoring health for this site.");
      setCtx(data);
      setRecorderSummary(prev=>recorderSummaryFrom(recorders,r.data,prev));
      setError("");
    }catch(e){if(current===sequence.current){setCtx(null);setRecorderSummary(null);setError(say(e))}}
    finally{if(current===sequence.current)setLoading(false)}
  },[]);

  useEffect(()=>{load();return()=>{scope.current++;sequence.current++;selected.current=""}},[load]);
  useEffect(()=>{if(siteId)refresh(siteId)},[siteId,refresh]);
  // 0207 audit: camera views the review flagged (glare, too dark at night) are owner actions here too, not only in the report.
  useEffect(()=>{
    let live=true;setViewIssues([]);
    if(!siteId)return undefined;
    (async()=>{
      const sb=supabase();
      const w=await sb.rpc("wl_my_report_window",{p_site_id:siteId,p_days:7,p_end_date:null});
      const date=(w.data?.saved_reports||[]).map(x=>x?.service_date).filter(Boolean).sort().pop();
      if(!live||!date)return;
      const snap=await sb.rpc("wl_my_report_snapshot",{p_site_id:siteId,p_date:date});
      if(!live||snap.error)return;
      setViewIssues(cameraViewIssues(snap.data?.payload?.action_items,date));
    })();
    return()=>{live=false};
  },[siteId]);
  useEffect(()=>{if(!siteId)return;const t=setInterval(()=>refresh(siteId),15000);return()=>clearInterval(t)},[siteId,refresh]);

  function choose(id){
    if(id===selected.current||!sites.some(x=>x.id===id))return;
    scope.current++;sequence.current++;selected.current=id;setError("");setInputBusy("");setViewIssues([]);setLoading(true);
    setSiteId(id);setCtx(null);setRecorderSummary(null);
    const row=sites.find(x=>String(x.id)===String(id));
    rememberSite(id,row?.name||"");
    history.replaceState(null,"",id?"/site-health/?site="+encodeURIComponent(id):"/site-health/");

  }

  const site=sites.find(s=>String(s.id)===String(siteId));
  const tz=site?.timezone||ctx?.site?.timezone;
  const cams=(ctx?.cameras||[]).filter(c=>c.monitor);
  // 0180: a recorder input on which no camera has ever worked is empty; it is listed for the
  // owner to switch off or claim, never counted as a camera. A camera that worked and dropped off
  // is disconnected (urgent). Every count comes from the same status.
  const noSignal=cams.filter(c=>cameraStatus(c)==="no_camera");
  const camsVideo=cams.filter(isCountedCamera);
  const canAnswer=Boolean(ctx?.permissions?.approve);
  async function answerInput(c,action){
    if(!canAnswer||inputBusy||!noSignal.some(x=>x.id===c.id)||siteId!==selected.current)return;
    const current=scope.current;
    setInputBusy(String(c.id));
    try{
      const r=await supabase().rpc("wl_set_camera_input",{p_camera_id:c.id,p_action:action});
      if(current!==scope.current)return;
      if(r.error||r.data?.ok!==true||r.data.camera_id!==c.id||r.data.site_id!==siteId)throw Error("Input change unconfirmed. Refresh before trying again.");
      await refresh(siteId);
    }catch(e){if(current===scope.current)setError(say(e))}
    finally{if(current===scope.current)setInputBusy("")}
  }
  const faults=ctx?.faults||[];
  const online=Boolean(ctx?.connectivity?.agent_online);
  const ever=Boolean(ctx?.connectivity?.last_seen);
  const lastSeen=ctx?.connectivity?.last_seen;
  const system=ctx?.recorder||{};
  // While the site connection is lost a recorder state is last known, never current (like the cameras).
  const recorderRows=currentRecorderRows(recorderSummary?.recorders||[],online);
  const multiRecorder=recorderRows.length>1;
  const recorderById=useMemo(()=>new Map(recorderRows.map(r=>[String(r.id),r])),[recorderRows]);
  const recorderByCamera=useMemo(()=>{
    const map=new Map();
    for(const row of recorderRows)for(const cameraId of row.camera_ids||[])map.set(String(cameraId),String(row.id));
    return map;
  },[recorderRows]);
  // Recorder root cause (MNVR-068): one issue per failing recorder; its cameras take its advice.
  const impact=recorderImpact({cams,faults,recorderRows});
  const {recorderIssues,recorderIssueCameraIds,cameraFaults}=impact;
  const recorderHealthy=recorderRows.filter(r=>String(r.state||"").toLowerCase()==="healthy").length;
  const coverage=ctx?.coverage||null;
  // One governed coverage truth for the whole page (rail, summary and the "could not be verified" section).
  const truth=coverageTruth(coverage);
  const coveragePct=truth.pct;
  const generatedAt=ctx?.generated_at?Date.parse(ctx.generated_at):Date.now();
  const gaps=(coverage?.gaps||[]).filter(g=>g&&g.start).map(g=>{
    const start=Date.parse(g.start),end=g.end?Date.parse(g.end):generatedAt;
    return{start:g.start,end:g.end,cause:g.cause,seconds:Math.max(0,(end-start)/1000),ongoing:!g.end||Math.abs(generatedAt-end)<120000};
  });

  // Cameras behind an unavailable recorder count as not verified, never as confirmed.
  const stats=useMemo(()=>{
    const current=camsVideo.filter(c=>!impact.unobserved(c));
    const operational=current.filter(c=>cameraStatus(c)==="working").length;
    const degraded=current.filter(c=>cameraStatus(c)==="working"&&String(c.health_state||"").toLowerCase()==="degraded").length;
    const offline=current.filter(c=>cameraStatus(c)==="disconnected").length;
    const healthUnknown=camsVideo.length-operational-degraded-offline;
    const recording=current.filter(c=>String(c.recording_state||"").toLowerCase()==="recording").length;
    const recordingIssue=current.filter(c=>["not_recording","storage_fault"].includes(String(c.recording_state||"").toLowerCase())).length;
    const recordingUnknown=camsVideo.length-recording-recordingIssue;
    return{operational,degraded,offline,healthUnknown,recording,recordingIssue,recordingUnknown};
  },[camsVideo,impact]);

  // The conclusion: is WatchLog currently able to observe this site?
  const issueCount=impact.issueCount;
  let tone="ok",title="WatchLog is observing this site",copy="Connected · "+camsVideo.length+" monitored camera"+(camsVideo.length===1?"":"s")+" working with recording confirmed."+(noSignal.length?" "+noSignal.length+" recorder input"+(noSignal.length===1?" has":"s have")+" no camera connected.":"");
  let cta=null;
  if(!ever&&!online){
    tone="unknown";title="WatchLog is not observing this site yet";copy="Connect WatchLog to this site before camera health and recording can be checked.";
    cta=<a className="ow-btn" href={withSite("/setup/",siteId)}>Continue setup</a>;
  }else if(!online){
    tone="bad";title="WatchLog cannot observe this site right now";copy="Site connection lost · last contact "+ago(lastSeen)+". The current monitoring picture may be incomplete until the site reconnects.";
  }else if(!cams.length){
    tone="unknown";title="No cameras are selected for monitoring";copy="Choose the cameras WatchLog should monitor before this page can verify camera health or recording.";
    cta=<a className="ow-btn" href={withSite("/setup/?step=cameras",siteId)}>Choose cameras</a>;
  }else if(impact.blockingIssues.length||(recorderIssues.length&&issueCount===recorderIssues.length)){
    // A recorder issue leads only when it stops observation, or when it is the only issue: a storage
    // issue never outranks camera faults. Affected cameras are the ones the root cause explains.
    const affected=recorderIssueCameraIds.size;
    const unavailable=recorderIssues.filter(r=>String(r.state||"").toLowerCase()==="offline").length;
    const more=issueCount-recorderIssues.length;
    tone=unavailable?"bad":"warn";
    title=recorderIssues.length+" recorder"+(recorderIssues.length===1?" needs":"s need")+" attention";
    copy=(affected?affected+" camera"+(affected===1?" is":"s are")+" affected. ":"")+"WatchLog is connected; the recorder issue is grouped below so one cause is not shown as many unrelated camera faults."+(more>0?" "+more+" more item"+(more===1?" needs":"s need")+" checking below.":"");
  }else if(cameraFaults.length||stats.offline||stats.degraded||stats.recordingIssue){
    tone="warn";title="Monitoring needs attention";copy=issueCount+" item"+(issueCount===1?"":"s")+" need checking. WatchLog is connected; the affected cameras are listed below.";
  }else if(stats.healthUnknown||stats.recordingUnknown){
    tone="unknown";title="Monitoring is not fully verified";copy="WatchLog is connected, but some camera health or recording states are still unverified. Unknown states are not treated as healthy.";
  }

  const connectionTone=online?"ok":ever?"bad":"unknown";
  const connectionWord=online?"Connected":ever?"Disconnected":"Not connected yet";

  // Per-camera ledger. While the site connection is lost, or the camera's recorder is unavailable, earlier
  // camera states are stale, so they are shown as not verified with the last known state - never as
  // current green.
  const ledger=cams.map(c=>{
    const h=cameraStatusView(c);
    const r=cameraRecordingView(c);
    const lastH=c.no_signal?{label:"Camera disconnected",tone:"warn"}:healthView(c.last_known_health_state||c.health_state);
    const lastR=recordingView(c.last_known_recording_state||c.recording_state);
    const fault=impact.faultFor(c),failed=impact.recorderFor(c);
    const recorder=recorderById.get(recorderByCamera.get(String(c.id)));
    const stale=!online||impact.unobserved(c);
    return{
      key:c.id||c.channel,
      name:c.name||"Camera "+c.channel,
      area:c.purpose?human(c.purpose):"Purpose not set",
      recorder:recorder?.name||null,
      health:stale?{label:"Not verified",tone:"unknown",note:lastH.tone!=="unknown"?"Last known: "+lastH.label.toLowerCase():null}:h,
      recording:stale?{label:"Not verified",tone:"unknown",note:c.no_signal?"Last known: camera disconnected":lastR.tone!=="unknown"?"Last known: "+lastR.label.toLowerCase():null}:r,
      action:failed?recorderView(failed).action:fault?faultView(fault).action:stale?"Waiting for the site to reconnect":cameraAction(c),
      attention:Boolean(fault||failed)||["bad","warn"].includes(h.tone)||["bad","warn"].includes(r.tone),
      reported:Boolean(fault||failed)||impact.unattributedCameraIds.has(String(c.id))
    };
  }).sort((a,b)=>Number(b.attention)-Number(a.attention));
  // Cameras whose own state needs checking but which have no reported fault row.
  const unreported=online?ledger.filter(c=>c.attention&&!c.reported&&!recorderIssueCameraIds.has(String(c.key))):[];
  const ownerActions=viewIssues.length+recorderIssues.length+cameraFaults.map(faultView).filter(v=>v.owner).length+unreported.length+(online?noSignal.length:0)+(!online&&ever?1:0);

  const rail=ctx?<>
    <RailSection label="Coverage today">
      {coveragePct===null?<Figure value="—" unit="not verified yet"/>:<Figure value={coveragePct+"%"} unit="verified since midnight"/>}
      <div style={{marginTop:10}}><Ledger ratio={coveragePct===null?null:coveragePct/100} classes={coverage?.classes}/></div>
      {truth.partial&&<p className="ow-rail-note">{truth.unverifiedSeconds===null?(100-coveragePct)+"% of today could not be verified. ":""}Unverified time is not treated as quiet time.</p>}
    </RailSection>
    <RailSection label="Site">
      <Stat label="Connection" note={ever?"Last contact "+ago(lastSeen):null} value={<Status tone={connectionTone}>{connectionWord}</Status>}/>
      <Stat label="Cameras working" value={camsVideo.length&&online?stats.operational+" of "+camsVideo.length:null}/>
      <Stat label="Recording confirmed" value={camsVideo.length&&online?stats.recording+" of "+camsVideo.length:null}/>
      {noSignal.length>0&&<Stat label="Empty recorder inputs" note="no camera connected" value={String(noSignal.length)}/>}
      <Stat label={multiRecorder?"Recorders available":"Recorder"} value={recorderRows.length
        ?<><Status tone={recorderIssues.some(r=>String(r.state||"").toLowerCase()==="offline")?"bad":recorderIssues.length?"warn":recorderHealthy===recorderRows.length?"ok":"unknown"}>
          {multiRecorder?recorderHealthy+" of "+recorderRows.length:recorderView(recorderRows[0]).label}
        </Status></>
        :<Status tone={system.identified?"verified":"unknown"}>{system.identified?"Confirmed":"Not confirmed"}</Status>}/>
    </RailSection>
    <RailSection label="Ask WatchLog">
      <AskLinks siteId={siteId} prompts={["Is monitoring fully working at this site right now?","Which cameras need attention and why?","Was today fully monitored?"]}/>
    </RailSection>
  </>:null;

  const summary=ctx?<Summary items={[
    {value:connectionWord,label:"Connection",muted:!online},
    {value:camsVideo.length&&online?stats.operational+"/"+camsVideo.length:"—",label:"Cameras working",muted:!camsVideo.length||!online},
    {value:coveragePct===null?"Not verified":coveragePct+"%",label:"Coverage today",muted:coveragePct===null,ledger:coveragePct===null?null:coveragePct/100,classes:coverage?.classes},
    {value:String(ownerActions),label:"Owner actions"}
  ]}/>:null;

  return <OwnerPage active="Site Health" email={email} siteId={siteId}
    kicker={["System Health",site?.name]}
    title="Can WatchLog observe this site?"
    actions={<><SiteSelect sites={sites} value={siteId} onChange={choose}/><button type="button" className="ow-btn quiet" onClick={()=>refresh(siteId)} disabled={loading||!siteId} aria-busy={loading}>{loading?"Refreshing…":"Refresh"}</button></>}
    rail={rail} summary={summary}>
    {error&&<Notice tone="bad">{error} <button type="button" className="ow-btn quiet" disabled={loading} onClick={()=>siteId?refresh(siteId):load()}>Retry site health</button></Notice>}
    {!ctx?(error?null:loading?<Loading label="Checking monitoring health"/>:<Empty title="No site to check yet."><a href="/setup/">Open setup</a> to add or connect your site.</Empty>):<>
      <Lead tone={tone} title={title} body={copy} action={cta}/>

      <Section first action={<a href={withSite("/setup/?step=cameras",siteId)}>Review cameras and areas</a>} title="Needs attention" count={recorderIssues.length+cameraFaults.length+unreported.length+(online?noSignal.length:0)+(!online&&ever?1:0)||null}>
        {!ever&&!online?<Empty title="Health information appears after WatchLog connects to the site."/>
        :<div className="ow-rows">
          {!online&&<Row tone="bad" title="WatchLog connection lost" body="Check that the WatchLog computer at the site is switched on and online." meta={["Since "+(siteTime(lastSeen,tz,true)||"unknown")+" · site time","Owner action required"]}/>}
          {recorderIssues.map(r=>{const v=recorderView(r);return <Row key={"rec-"+r.id} tone={v.tone} title={r.name+" · "+v.label} body={v.action} meta={[impact.camerasAffectedBy(r)+" camera"+(impact.camerasAffectedBy(r)===1?"":"s")+" affected","Owner action required"]}/>})}
          {groupFaults(cameraFaults).slice(0,8).map((g,i)=><Row key={g.key||i} tone="warn"
            title={g.cameras.length>1?g.cameras.length+" cameras · "+g.view.label:(g.cameras[0]?g.cameras[0]+" · "+g.view.label:g.view.label)}
            body={g.view.action} meta={[g.cameras.length>1?g.cameras.join(", "):(g.cameras[0]?"Camera":"Camera system"),g.view.owner?"Owner action required":"WatchLog is checking"]}/>)}
          {unreported.map(c=><Row key={"cam-"+c.key} tone="warn" title={c.name+" · "+(c.health.tone==="ok"?"Recording needs attention":c.health.label)} body={c.action} meta={["Camera","Owner action required"]}/>)}
          {online&&noSignal.map(c=><Row key={"input-"+c.id} tone="unknown"
            title={"No camera connected to input "+c.channel}
            body={(c.name&&!/^channel\s*\d+$/i.test(c.name)?"Named \u201c"+c.name+"\u201d. ":"")+"The recorder shows no camera on this input. Switch it off so it is not counted, or tell WatchLog a camera should be here."}
            meta={["Recorder input",canAnswer?"Owner answer needed":"An owner or admin can answer this"]}
            action={canAnswer?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
              <button type="button" className="ow-btn quiet small" disabled={Boolean(inputBusy)} onClick={()=>answerInput(c,"switch_off")}>Switch off</button>
              <button type="button" className="ow-btn quiet small" disabled={Boolean(inputBusy)} onClick={()=>answerInput(c,"camera_expected")}>A camera should be here</button>
            </span>:null}/>)}
          {online&&!recorderIssues.length&&!cameraFaults.length&&!unreported.length&&!noSignal.length&&(stats.healthUnknown||stats.recordingUnknown)?<Row tone="unknown" title="Some camera states are Not verified" body="No current fault is reported, but some health or recording states are still unverified. Check the cameras below before treating the picture as complete." meta={["No owner action yet"]}/>:null}
          {online&&!recorderIssues.length&&!cameraFaults.length&&!unreported.length&&!noSignal.length&&!stats.healthUnknown&&!stats.recordingUnknown&&<Row tone="ok" title="No current monitoring fault is reported" meta={[viewIssues.length?"Camera views to improve are listed below":"No owner action required"]}/>}
        </div>}
      </Section>

      {viewIssues.length>0&&<Section title="Camera views to improve" count={viewIssues.length} note="From WatchLog's review of the cameras">
        <div className="ow-rows">{viewIssues.map(v=><Row key={v.key} tone="warn" title={v.title} body={v.body} meta={["Seen in the review of "+v.date,"Owner action required"]}/>)}</div>
      </Section>}

      <Section title="What could not be verified today" note={"Since midnight · site time"+(coveragePct!==null?" · "+coveragePct+"% verified":"")}>
        {coveragePct===null?<Empty title="Today's coverage is not verified yet.">Unverified time is not treated as quiet time.</Empty>
        :gaps.length?<div className="ow-rows">{gaps.slice(0,6).map((g,i)=><Row key={i} compact tone={g.ongoing?"bad":"unknown"} title={siteTime(g.start,tz)+" – "+(g.ongoing?"now":siteTime(g.end,tz))} body={gapCause(g.cause)} meta={[duration(g.seconds),g.ongoing?"Ongoing":"Not verified"]}/>)}
          {truth.unverifiedSeconds!==null&&truth.unverifiedSeconds-gaps.reduce((n,g)=>n+g.seconds,0)>60?<Row compact tone="unknown" title={duration(truth.unverifiedSeconds-gaps.reduce((n,g)=>n+g.seconds,0))+" more could not be verified today"} body="Exact times for this time are not available." meta={["Not verified"]}/>:null}</div>
        :truth.partial?<div className="ow-rows"><Row compact tone="unknown" title={(truth.unverifiedSeconds!==null?duration(truth.unverifiedSeconds):(100-coveragePct)+"% of today")+" could not be verified today"} body="Exact times are not available for this site. Unverified time is not treated as quiet time." meta={["Since midnight · site time","Not verified"]}/></div>
        :truth.fullyVerified?<Row compact tone="verified" title="No unverified period today" meta={[coveragePct+"% verified since midnight"]}/>
        :<Empty title="Today's coverage is not verified yet.">Unverified time is not treated as quiet time.</Empty>}
      </Section>

      <details className="wl-fold"><summary>Camera health and recording · {cams.length} listed</summary>
      <Section title="Cameras" count={cams.length||null} note="Health and recording are shown separately so one confirmed state never hides an unknown one.">
        {cams.length?<table className="ow-table">
          <thead><tr><th>Camera</th>{multiRecorder&&<th>Recorder</th>}<th>Area</th><th>Health</th><th>Recording</th><th>Action</th></tr></thead>
          <tbody>{ledger.map(c=><tr key={c.key}>
            <td><b>{c.name}</b></td>
            {multiRecorder&&<td>{c.recorder||"Not verified"}</td>}
            <td className={c.area==="Purpose not set"?"ow-muted":""}>{c.area}</td>
            <td>{c.attention&&c.health.tone==="ok"?<Status tone="warn">Needs a look</Status>:<Status tone={c.health.tone}>{c.health.label}</Status>}{c.health.note&&<small>{c.health.note}</small>}</td>
            <td><Status tone={c.recording.tone}>{c.recording.label}</Status>{c.recording.note&&<small>{c.recording.note}</small>}</td>
            <td className={c.attention?"":"ow-muted"}>{c.action}</td>
          </tr>)}</tbody>
        </table>:<Empty title="No monitored cameras yet." action={<a className="ow-btn quiet small" href={withSite("/setup/?step=cameras",siteId)}>Choose cameras</a>}/>}
      </Section>

      </details>
      <Section title={multiRecorder?"Recorders":"Camera system"} count={multiRecorder?recorderRows.length:null}>
        <div className="ow-rows">
          {recorderRows.length?recorderRows.map(r=>{const v=recorderView(r),last=r.last_known_state?recorderView({state:r.last_known_state,issue:r.last_known_issue}):null;return <Row key={r.id} compact tone={v.tone} title={r.name} body={last&&last.tone!=="unknown"?"Site connection lost · last known: "+last.label.toLowerCase()+".":v.body} meta={[r.camera_count+" camera"+(r.camera_count===1?"":"s"),r.checked_at?"Checked "+ago(r.checked_at):"Not verified yet"]} action={<Status tone={v.tone}>{v.label}</Status>}/>}):<Row compact tone={system.identified?"verified":"unknown"} title="Recorder" body={system.identified?"Camera system identity confirmed":"Not identified yet"} action={<Status tone={system.identified?"verified":"unknown"}>{system.identified?"Confirmed":"Not confirmed"}</Status>}/>}
          <Row compact tone={connectionTone} title="WatchLog connection" body={ever?"Last contact "+ago(lastSeen):"Not connected yet"} action={<Status tone={connectionTone}>{connectionWord}</Status>}/>
        </div>
      </Section>

      <Section title="Ask WatchLog" className="ow-narrow-only">
        <AskLinks siteId={siteId} prompts={["Is monitoring fully working at this site right now?","Which cameras need attention and why?"]}/>
      </Section>
    </>}
  </OwnerPage>;
}
