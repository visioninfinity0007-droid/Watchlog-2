"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, say } from "../../../lib/supabase";
import { requireTenant } from "../../shell";
import { OwnerPage, Section, Row, Empty, Loading, Notice } from "../../owner/ui";
import styles from "./studio.module.css";
import {customerStudio} from "../../owner/customer-cameras";
import {scopedFeatures,featureAvailability,featureCanActivate,featureLabels} from "../../owner/camera-features.mjs";

const LABELS={visitor_flow:"Visitor flow",vehicle_flow:"Vehicle flow",boundary_monitoring:"Boundary monitoring",zone_activity:"Area activity",dwell:"Time in area",after_hours:"After-hours activity",checkout_activity:"Checkout activity",line_crossing:"Crossing a line",zone_entry:"Entering an area",zone_exit:"Leaving an area",zone_presence:"Expected activity",zone_absence:"No activity",zone_dwell:"Time in area",occupancy:"People in an area",queue_wait:"Queue / waiting",schedule_activity:"Scheduled activity",vehicle_activity:"Vehicle activity"};
const METHOD_LABELS={line_crossing:"Crossing a line",zone_entry:"Entering an area",zone_exit:"Leaving an area",zone_presence:"Expected activity in an area",zone_absence:"No activity in an area",zone_dwell:"Time spent in an area",occupancy:"People or vehicles in an area",queue_wait:"Queue / waiting",schedule_activity:"Activity by schedule",vehicle_activity:"Vehicle activity in an area"};
function ruleMeta(ruleType,analyticKey){switch(ruleType){
  case "line_crossing":return{geometry:"line",classMode:analyticKey==="visitor_flow"?"person":analyticKey==="vehicle_flow"?"vehicle":"any",controls:["direction"]};
  case "zone_entry":return{geometry:"polygon",classMode:"any",controls:[]};
  case "zone_exit":return{geometry:"polygon",classMode:"any",controls:[]};
  case "zone_presence":return{geometry:"polygon",classMode:"any",controls:["schedule","duration"]};
  case "zone_absence":return{geometry:"polygon",classMode:"any",controls:["duration"]};
  case "zone_dwell":return{geometry:"polygon",classMode:analyticKey==="dwell"?"person":"any",controls:["dwell"]};
  case "occupancy":return{geometry:"polygon",classMode:analyticKey==="checkout_activity"?"person":"any",controls:analyticKey==="checkout_activity"?[]:["occupancy"]};
  case "queue_wait":return{geometry:"polygon",classMode:"person",controls:["occupancy_min","dwell"]};
  case "vehicle_activity":return{geometry:"polygon",classMode:"vehicle",controls:["schedule_optional"]};
  case "schedule_activity":return{geometry:"none",classMode:"any",controls:["schedule"],scheduleMode:analyticKey==="after_hours"?"outside":"inside"};
  default:return{geometry:"polygon",classMode:"any",controls:[]};
}}
function classesFor(mode){return mode==="vehicle"?["car","motorcycle"]:mode==="person"?["person"]:["person","car","motorcycle"];}
const RUNTIME_DEPENDENT=new Set(["zone_exit","zone_presence","zone_absence","queue_wait","vehicle_activity","occupancy"]);
function needsExtendedRuntime(key){return RUNTIME_DEPENDENT.has(key);}
function blankRule(){return{id:null,analyticKey:"visitor_flow",name:"Visitor Flow",ruleType:"line_crossing",classes:["person"],points:[],scheduleId:"",dwellSeconds:60,sampleSeconds:2,inLabel:"in",outLabel:"out",severity:"measurement",promoteIncident:false,confidenceMin:"",cooldownSeconds:"",sensitive:false,reviewRequired:false,actions:[],occupancyMin:"",occupancyMax:""};}
function pointString(points){return points.map((p)=>`${(p[0]*100).toFixed(2)},${(p[1]*100).toFixed(2)}`).join(" ");}
function scheduleJson(start,end){return{days:{mon:[[start,end]],tue:[[start,end]],wed:[[start,end]],thu:[[start,end]],fri:[[start,end]],sat:[],sun:[]}};}
function sleep(ms){return new Promise((resolve)=>setTimeout(resolve,ms));}
function siteDateTime(ts,timeZone){
  if(!ts)return"";
  try{return new Intl.DateTimeFormat("en-PK",{timeZone:timeZone||"Asia/Karachi",day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(ts))+" · site time"}
  catch{return String(ts)}
}
const ACTION_LABELS={capture_still:"Save an image",request_footage:"Request evidence footage",mark_review:"Require review",include_in_report:"Include in reports"};

export default function ActivityRules(){
  const[email,setEmail]=useState(""),[catalog,setCatalog]=useState(null),[studio,setStudio]=useState(null),[siteId,setSiteId]=useState(""),[cameraId,setCameraId]=useState("");
  const[snapshot,setSnapshot]=useState(null),[snapshotCapturedAt,setSnapshotCapturedAt]=useState(null),[rule,setRule]=useState(null),[error,setError]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false);
  const[businessStart,setBusinessStart]=useState("08:00"),[businessEnd,setBusinessEnd]=useState("18:00");
  const svgRef=useRef(null);
  const [checkingFeatures,setCheckingFeatures]=useState(true);
  const requestRevision=useRef(0);
  function changeContext(site,camera){
    const params=new URLSearchParams(location.search);
    if(site!==siteId){params.delete("date");params.delete("shift");params.delete("returnDate")}
    params.set("site",site);
    if(camera)params.set("camera",camera);else params.delete("camera");
    location.assign("/analytics/studio/?"+params.toString());
  }
  const [featureScope,setFeatureScope]=useState(null);
  const [featureRefresh,setFeatureRefresh]=useState(0);
  useEffect(()=>{let cancelled=false;setCheckingFeatures(!!siteId);setFeatureScope(null);if(siteId){supabase().rpc("wl_my_camera_features",{p_site:siteId}).then(({data,error})=>{if(!cancelled)setFeatureScope(error?null:scopedFeatures(data,siteId));}).catch(()=>{if(!cancelled)setFeatureScope(null);}).finally(()=>{if(!cancelled)setCheckingFeatures(false)});}return()=>{cancelled=true;};},[siteId,featureRefresh]);

  const load=useCallback(async(preserve=true)=>{const guard=await requireTenant();if(!guard)return;setEmail(guard.session.user.email||"");const sb=supabase();let[{data:c,error:ce},{data:s,error:se}]=await Promise.all([sb.rpc("wl_analytics_catalog"),sb.rpc("wl_analytics_studio")]);if(ce||se){setError(say(ce||se));return;}s=customerStudio(s);setCatalog(c);setStudio(s);setError("");const sites=s?.sites||[];const q=typeof location!=="undefined"?new URLSearchParams(location.search):null,wantSite=q?.get("site"),wantCam=q?.get("camera");if(q&&(["site","camera"].some(k=>q.has(k)&&(q.getAll(k).length!==1||!q.get(k)))||(wantCam&&!wantSite))){setSiteId("");setCameraId("");setError("Choose one site and camera.");return}if(wantSite&&!sites.some(s=>s.id===wantSite)){setError("Requested site unavailable. Choose an assigned site.");return}const nextSite=preserve&&sites.some((x)=>x.id===siteId)?siteId:(sites.some((x)=>x.id===wantSite)?wantSite:(sites[0]?.id||""));setSiteId(nextSite);const cams=sites.find((x)=>x.id===nextSite)?.cameras||[];if(wantCam&&!cams.some(c=>c.id===wantCam)){setCameraId("");setError("Camera unavailable at this site. Choose another camera.");return}const nextCam=preserve&&cams.some((x)=>x.id===cameraId)?cameraId:(cams.some((x)=>x.id===wantCam)?wantCam:(cams[0]?.id||""));setCameraId(nextCam);},[siteId,cameraId]);
  useEffect(()=>{load(false).catch(()=>setError("Unable to load camera settings."));},[]); // eslint-disable-line react-hooks/exhaustive-deps

  const sites=studio?.sites||[],site=sites.find((s)=>s.id===siteId)||null,cameras=site?.cameras||[],camera=cameras.find((c)=>c.id===cameraId)||null,rules=camera?.rules||[],schedules=site?.schedules||[],canManage=studio?.can_manage===true;
  const featureState=key=>["after_hours","boundary_monitoring","site_health"].includes(key)?featureAvailability(featureScope,siteId,cameraId,key):"coming";
  const available=key=>featureCanActivate(featureState(key));
  const statusFor=r=>!r.enabled?"Paused":!camera?.analytics_enabled?"Camera monitoring off":available(r.analytic_key)?"Enabled":(featureLabels[featureState(r.analytic_key)]||"Coming soon");
  const analyticsByKey=useMemo(()=>{const map={};for(const a of catalog?.analytics||[])map[a.key]=a;return map;},[catalog]);
  const recommended=useMemo(()=>{const sitePack=catalog?.packs?.[site?.site_type]||[],purposePack=catalog?.purpose_recommendations?.[camera?.purpose]||[];if(!purposePack.length)return sitePack;if(!sitePack.length)return purposePack;const intersection=purposePack.filter((key)=>sitePack.includes(key));return intersection.length?intersection:purposePack;},[catalog,site?.site_type,camera?.purpose]);

  const loadSnapshot=useCallback(async()=>{const revision=++requestRevision.current;if(!cameraId||!camera?.has_config_snapshot){setSnapshot(null);setSnapshotCapturedAt(null);return false;}const{data,error}=await supabase().rpc("wl_camera_config_snapshot",{p_camera_id:cameraId});if(revision!==requestRevision.current)return false;if(error){setError(say(error));return false;}if(data?.image_b64&&(data.camera_id!==cameraId||!Number.isFinite(Date.parse(data.captured_at)))){setSnapshot(null);setSnapshotCapturedAt(null);setError("Camera or image time could not be confirmed.");return false;}if(data?.image_b64){setSnapshot(`data:${data.content_type||"image/jpeg"};base64,${data.image_b64}`);setSnapshotCapturedAt(data.captured_at||null);return true;}return false;},[cameraId,camera?.has_config_snapshot]);
  useEffect(()=>{loadSnapshot();return()=>{requestRevision.current++}},[loadSnapshot]);

  async function setSiteType(value){if(!canManage)return;setBusy(true);setNote("");const{error}=await supabase().rpc("wl_set_site_type",{p_site_id:siteId,p_site_type:value});if(error)setError(say(error));else{setNote("Location type updated. WatchLog refreshed the suggestions for this site.");await load();}setBusy(false);}
  async function saveCameraProfile(patch={}){if(!camera||!canManage)return;setBusy(true);setNote("");const{error}=await supabase().rpc("wl_set_camera_profile",{p_camera_id:camera.id,p_name:patch.name??camera.name,p_purpose:patch.purpose??camera.purpose??"custom",p_enabled:patch.enabled??camera.analytics_enabled??true});if(error)setError(say(error));else{setNote("Camera settings updated.");await load();}setBusy(false);}
  async function requestSnapshot(){if(!camera||!canManage)return;const previous=snapshotCapturedAt,wasRefresh=!!snapshot;setBusy(true);setNote("");setError("");const{error}=await supabase().rpc("wl_request_config_snapshot",{p_camera_id:camera.id});if(error){setError(say(error));setBusy(false);return;}setNote(wasRefresh?"A fresh camera image has been requested. Waiting for the site connection…":"Camera image requested. Waiting for the site connection…");for(let attempt=0;attempt<6;attempt++){await sleep(2500);const{data,error:snapError}=await supabase().rpc("wl_camera_config_snapshot",{p_camera_id:camera.id});if(snapError){setError(say(snapError));break;}const isNew=data?.image_b64&&(!previous||data.captured_at!==previous);if(isNew){setSnapshot(`data:${data.content_type||"image/jpeg"};base64,${data.image_b64}`);setSnapshotCapturedAt(data.captured_at||null);if(wasRefresh)setRule((r)=>r?({...r,points:[]}):r);setNote(wasRefresh?"Fresh camera image received. Redraw any line or area against this view.":"Camera image received. Draw the line or area WatchLog should use.");await load();setBusy(false);return;}}setNote("The camera image is still on its way. You can check again in a moment.");await load();setBusy(false);}

  function startAnalytic(key){if(!canManage||!available(key))return;const a=analyticsByKey[key];if(!a)return;const r=blankRule();r.analyticKey=key;r.name=LABELS[key]||a.label||"Activity rule";r.ruleType=a.rule_type;r.classes=a.classes||[];if(key==="after_hours")r.promoteIncident=true;setRule(r);setError("");setNote("");}
  function startPrimitive(prim){if(!canManage||!prim||!available(prim.key))return;const r=blankRule();r.analyticKey=prim.key;r.name=LABELS[prim.key]||prim.label||"Activity rule";r.ruleType=prim.rule_type;r.classes=classesFor(ruleMeta(prim.rule_type,prim.key).classMode);if(prim.key==="after_hours")r.promoteIncident=true;setRule(r);setError("");setNote("");}
  function editRule(existing){if(!canManage)return;const direction=existing.direction||{};setRule({id:existing.id,analyticKey:existing.analytic_key||"custom",name:existing.name,ruleType:existing.rule_type,classes:existing.object_classes||[],points:existing.geometry?.points||[],scheduleId:existing.schedule_id||"",dwellSeconds:existing.dwell_seconds||60,sampleSeconds:Number(existing.sample_seconds||2),inLabel:direction.negative_to_positive||"in",outLabel:direction.positive_to_negative||"out",severity:existing.severity||"measurement",promoteIncident:!!existing.promote_incident,confidenceMin:existing.confidence_min??"",cooldownSeconds:existing.cooldown_seconds??"",sensitive:!!existing.sensitive,reviewRequired:!!existing.review_required,actions:Array.isArray(existing.actions)?existing.actions.map((a)=>a.type||a):[],occupancyMin:existing.occupancy_min??"",occupancyMax:existing.occupancy_max??""});setError("");setNote("");}
  async function createBusinessSchedule(){if(!site||!canManage)return;setBusy(true);const{data,error}=await supabase().rpc("wl_upsert_monitoring_schedule",{p_id:null,p_site_id:site.id,p_name:"Business hours",p_timezone:site.timezone||"Asia/Karachi",p_schedule:scheduleJson(businessStart,businessEnd),p_enabled:true});if(error)setError(say(error));else{setNote("Business hours created.");await load();if(data?.id)setRule((r)=>r?({...r,scheduleId:data.id}):r);}setBusy(false);}
  function sceneClick(e){if(!rule||!svgRef.current||!canManage)return;if(!snapshot){setError("Request a current camera image before drawing a line or area.");return;}if(ruleMeta(rule.ruleType,rule.analyticKey).geometry==="none")return;setError("");const box=svgRef.current.getBoundingClientRect(),p=[Math.max(0,Math.min(1,(e.clientX-box.left)/box.width)),Math.max(0,Math.min(1,(e.clientY-box.top)/box.height))];setRule((r)=>{if(!r)return r;if(r.ruleType==="line_crossing")return{...r,points:r.points.length>=2?[p]:[...r.points,p]};return{...r,points:r.points.length>=8?r.points:[...r.points,p]};});}

  const purposeOptions=catalog?.purposes||[],siteTypes=catalog?.site_types||[],primitives=studio?.primitives||[],meta=rule?ruleMeta(rule.ruleType,rule.analyticKey):null,needsScene=!!meta&&meta.geometry!=="none",canChooseClasses=!!meta&&meta.classMode==="any",allowedClasses=meta?classesFor(meta.classMode):[];
  const siteCaps=site?.runtime_capabilities||[],hasExtended=siteCaps.includes("operations_extended_primitives"),hasStill=siteCaps.includes("operations_evidence_still"),hasClip=siteCaps.includes("operations_evidence_clip");
  const ruleNeedsUpgrade=!!rule&&needsExtendedRuntime(rule.analyticKey)&&!hasExtended;
  const ruleNeedsPause=!!rule&&(ruleNeedsUpgrade||!available(rule.analyticKey));

  async function saveRule(){if(!rule||!camera||!canManage||featureState(rule.analyticKey)==="unknown"||(!rule.id&&!available(rule.analyticKey)))return;const ruleMetaInfo=ruleMeta(rule.ruleType,rule.analyticKey);const needsArea=ruleMetaInfo.geometry!=="none",minPoints=ruleMetaInfo.geometry==="line"?2:3;if(needsArea&&!rule.id&&!snapshot){setError("Request a current camera image before adding this activity rule.");return;}if(needsArea&&rule.points.length<minPoints){setError(minPoints===2?"Draw two points for the crossing line.":"Draw at least three points around the area.");return;}if(ruleMetaInfo.controls.includes("schedule")&&!rule.scheduleId){setError("Choose a schedule for this rule first.");return;}if(ruleMetaInfo.controls.includes("occupancy")&&rule.occupancyMin===""&&rule.occupancyMax===""){setError("Set a minimum, a maximum, or both.");return;}if(ruleMetaInfo.controls.includes("occupancy_min")&&!(Number(rule.occupancyMin)>=1)){setError("Set a minimum queue length of at least 1.");return;}if((ruleMetaInfo.controls.includes("duration")||ruleMetaInfo.controls.includes("dwell"))&&!(Number(rule.dwellSeconds)>=1)){setError("Set how long before this should count.");return;}if(!rule.classes.length){setError("Choose at least one type of activity to watch for.");return;}setBusy(true);setError("");setNote("");const geometry=needsArea?{type:ruleMetaInfo.geometry,points:rule.points}:{},direction=rule.ruleType==="line_crossing"?{negative_to_positive:rule.inLabel||"in",positive_to_negative:rule.outLabel||"out"}:rule.ruleType==="schedule_activity"?{schedule_mode:ruleMetaInfo.scheduleMode||"inside"}:{};const usesDwell=ruleMetaInfo.controls.includes("dwell")||ruleMetaInfo.controls.includes("duration"),occMin=ruleMetaInfo.controls.includes("occupancy")||ruleMetaInfo.controls.includes("occupancy_min"),occMax=ruleMetaInfo.controls.includes("occupancy");const{data:upserted,error}=await supabase().rpc("wl_upsert_monitoring_rule_v2",{p_id:rule.id,p_camera_id:camera.id,p_analytic_key:rule.analyticKey,p_name:rule.name,p_rule_type:rule.ruleType,p_object_classes:rule.classes,p_geometry:geometry,p_direction:direction,p_schedule_id:rule.scheduleId||null,p_dwell_seconds:usesDwell?Number(rule.dwellSeconds||60):null,p_sample_seconds:Number(rule.sampleSeconds||2),p_enabled:!ruleNeedsPause,p_severity:rule.severity,p_promote_incident:!!rule.promoteIncident,p_occupancy_min:occMin&&rule.occupancyMin!==""?Number(rule.occupancyMin):null,p_occupancy_max:occMax&&rule.occupancyMax!==""?Number(rule.occupancyMax):null});if(error){if(error.code==="42501"){setFeatureRefresh(n=>n+1);setError("This rule could not be saved. Check your access and current service availability.");}else setError(say(error));setBusy(false);return;}const ruleId=upserted?.id||rule.id;if(ruleId){const cm=(rule.confidenceMin===""||rule.confidenceMin==null)?null:Number(rule.confidenceMin);const cd=(rule.cooldownSeconds===""||rule.cooldownSeconds==null)?null:Number(rule.cooldownSeconds);const{error:ge}=await supabase().rpc("wl_set_rule_governance",{p_rule_id:ruleId,p_confidence_min:cm,p_cooldown_seconds:cd,p_actions:(rule.actions||[]).map((t)=>({type:t})),p_evidence_json:{},p_sensitive:!!rule.sensitive,p_review_required:!!rule.reviewRequired});if(ge&&!/function|schema cache|does not exist/i.test(ge.message||"")){setError(say(ge));setBusy(false);return;}}setNote(ruleNeedsPause?"Saved as paused. Confirm service availability before activating this rule.":"Activity rule saved. WatchLog will begin using it at this site shortly.");setRule(null);await load();setBusy(false);}
  async function deleteRule(id){if(!canManage||!confirm("Remove this activity rule? Existing history will stay in your account."))return;setBusy(true);const{error}=await supabase().rpc("wl_delete_monitoring_rule",{p_rule_id:id});if(error)setError(say(error));else{setNote("Activity rule removed.");await load();}setBusy(false);}
  function toggleClass(cls){setRule((r)=>!r?r:({...r,classes:r.classes.includes(cls)?r.classes.filter((x)=>x!==cls):[...r.classes,cls]}));}

  const ruleClassWords=(r)=>(r.object_classes||[]).map((x)=>x==="person"?"people":x==="car"?"cars":x==="motorcycle"?"motorcycles":"activity").join(", ");
  const suggestions=recommended.filter((key)=>analyticsByKey[key]);

  return <OwnerPage active="Analytics" email={email} siteId={siteId}
    kicker={["Insights",site?.name]}
    title="Activity Rules"
    actions={sites.length>1?<select aria-label="Choose site" value={siteId} disabled={busy} onChange={e=>changeContext(e.target.value,"")}><option disabled value="">Choose site</option>{sites.map((s,i)=><option key={s.id} value={s.id}>{s.name?.trim()||"Site "+(i+1)}</option>)}</select>:null}>
    <nav className="ow-tabs" aria-label="Insights sections"><a className="ow-tab" href={"/analytics/?site="+encodeURIComponent(siteId)}>Overview</a><a className="ow-tab active" aria-current="page" href={"/analytics/studio/?"+new URLSearchParams({site:siteId,camera:cameraId})}>Activity Rules</a><a className="ow-tab" href={"/analytics/schedules/?site="+encodeURIComponent(siteId)}>Schedules</a></nav>
    {error&&<Notice tone="bad">{error}</Notice>}
    {note&&<Notice tone="ok">{note}</Notice>}
    {site&&canManage&&<nav className="ow-next" aria-label="Review camera service"><a href={"/analytics/cameras/?site="+encodeURIComponent(siteId)}>Camera plan</a><a href={"/settings/?site="+encodeURIComponent(siteId)+"#service-proposals"}>Review pricing and proposals</a><a href={"/analytics/?site="+encodeURIComponent(siteId)}>Check observed results</a></nav>}
    {site&&<div className="ow-note" role="status">{checkingFeatures?"Checking camera service access…":!scopedFeatures(featureScope,siteId)?"Feature availability could not be confirmed. New activity rules are disabled until it is available.":featureScope.managed?"Activity features are specific to each camera and your current service.":"Existing service remains unchanged. Purchased features have not been reconciled for this site."} <button className="ow-btn quiet small" onClick={()=>setFeatureRefresh(n=>n+1)}>Refresh availability</button></div>}
    {site?.site_type==="manufacturing"&&site.operations_runtime_enabled===false&&<Notice>Live rules are paused. Saved reports remain available. Confirm the approved views and service access before starting live rules. <a href={"/analytics/cameras/?site="+encodeURIComponent(site.id)}>Review cameras</a></Notice>}
    {studio&&!canManage&&<Notice>You have read-only access. An Owner or Admin can change camera purposes, schedules and activity rules.</Notice>}

    {!studio?(error?null:<Loading label="Loading activity rules"/>):!site?error?null:<Empty title="No site yet.">Add a site in Account before creating activity rules.</Empty>:<>
      <Section first title="Camera" note={(site.name?.trim()||"This site")+" · location type and what each camera watches"}>
        <div className={styles.form}>
          <label className="ow-field">Location type<select value={site.site_type||""} disabled={busy||!canManage||!siteTypes.length} onChange={(e)=>setSiteType(e.target.value)}>{!site.site_type&&<option value="" disabled>Not set</option>}{site.site_type&&!siteTypes.some(x=>x.key===site.site_type)&&<option disabled value={site.site_type}>{site.site_type==="manufacturing"?"Factory":"Current location type"}</option>}{siteTypes.map((x)=><option key={x.key} value={x.key}>{x.label}</option>)}</select></label>
          <label className="ow-field">Camera{cameras.length?<select value={cameraId} disabled={busy} onChange={e=>changeContext(siteId,e.target.value)}><option disabled value="">Choose camera</option>{cameras.map((c)=><option key={c.id} value={c.id}>{(c.name||`Camera ${c.channel}`)+(c.analytics_enabled?"":" · activity monitoring off")}</option>)}</select>:<small>No cameras are connected yet.</small>}</label>
          {camera&&<>
            <label className="ow-field">Camera name<input defaultValue={camera.name||""} key={camera.id+"-name"} disabled={!canManage} onBlur={(e)=>{if(e.target.value!==camera.name)saveCameraProfile({name:e.target.value});}}/></label>
            <label className="ow-field">What does this camera watch?<select value={camera.purpose||""} disabled={busy||!canManage} onChange={(e)=>saveCameraProfile({purpose:e.target.value})}>{!camera.purpose&&<option value="" disabled>Purpose not set</option>}{purposeOptions.map((p)=><option key={p.key} value={p.key}>{p.label}</option>)}</select></label>
            {canManage&&<label className={"ow-check "+styles.full}><input type="checkbox" checked={camera.analytics_enabled!==false} onChange={(e)=>saveCameraProfile({enabled:e.target.checked})}/> Activity monitoring on for this camera</label>}
          </>}
        </div>
      </Section>

      {camera?<>
        <Section title="What WatchLog is watching for" count={rules.length} note={camera.name||`Camera ${camera.channel}`}>
          {rules.length?<div className="ow-rows">{rules.map((r)=><Row key={r.id} tone={statusFor(r)==="Enabled"?"neutral":"warn"} title={r.name}
            meta={[LABELS[r.analytic_key]||METHOD_LABELS[r.rule_type]||"Activity rule",ruleClassWords(r)]}
            action={<><span className={"ow-pill"+(statusFor(r)==="Enabled"?"":" warn")}>{statusFor(r)}</span>{canManage&&<><button className="ow-btn quiet small" type="button" onClick={()=>editRule(r)}>Edit</button><button className="ow-btn danger small" type="button" onClick={()=>deleteRule(r.id)}>Remove</button></>}</>}/>)}</div>
          :<Empty title="No activity rules have been set up for this camera yet.">Activity on this camera is not measured until a rule is added.</Empty>}
        </Section>

        {rule&&canManage&&<Section title={rule.id?"Edit activity rule":`Add ${rule.name}`} note="Choose what WatchLog should watch for and how it should respond.">
          <div className="ow-panel">
            {ruleNeedsPause&&!ruleNeedsUpgrade&&<Notice tone="warn">{featureState(rule.analyticKey)==="unknown"?"Refresh feature availability before saving this rule.":"This feature is not available for this camera. Saving an existing rule will pause it."}</Notice>}
            {ruleNeedsUpgrade&&<div style={{marginBottom:14}}><Notice tone="warn"><span><b>WatchLog update required.</b> You can save this rule now, but it will remain paused until this site has the required WatchLog update.</span></Notice></div>}
            <div className={styles.form}>
              <label className="ow-field">Rule name<input value={rule.name} onChange={(e)=>setRule({...rule,name:e.target.value})}/></label>
              <label className="ow-field">Check frequency<select value={rule.sampleSeconds} onChange={(e)=>setRule({...rule,sampleSeconds:Number(e.target.value)})}><option value={1}>Very frequent</option><option value={2}>Frequent</option><option value={5}>Balanced</option><option value={10}>Light</option></select></label>
              <fieldset className={"ow-field "+styles.full} style={{border:0,padding:0,margin:0}}><legend className="ow-label" style={{marginBottom:6}}>Watch for</legend><div className={styles.checks}>{["person","car","motorcycle"].map((cls)=>{if(!allowedClasses.includes(cls))return null;return <label className="ow-check" key={cls}><input type="checkbox" disabled={!canChooseClasses} checked={rule.classes.includes(cls)} onChange={()=>toggleClass(cls)}/>{cls==="person"?"People":cls==="car"?"Cars":"Motorcycles"}</label>;})}</div></fieldset>
              {meta?.controls.includes("direction")&&<><label className="ow-field">Direction A label<input value={rule.inLabel} onChange={(e)=>setRule({...rule,inLabel:e.target.value})}/></label><label className="ow-field">Direction B label<input value={rule.outLabel} onChange={(e)=>setRule({...rule,outLabel:e.target.value})}/></label></>}
              {(meta?.controls.includes("dwell")||meta?.controls.includes("duration"))&&<label className="ow-field">{rule.ruleType==="queue_wait"?"Wait time before it counts (seconds)":rule.ruleType==="zone_presence"?"Alert if empty for at least (seconds)":rule.ruleType==="zone_absence"?"Empty for at least (seconds)":"Minimum time in area (seconds)"}<input type="number" min="1" max="86400" value={rule.dwellSeconds} onChange={(e)=>setRule({...rule,dwellSeconds:e.target.value})}/></label>}
              {meta?.controls.includes("occupancy_min")&&<label className="ow-field">Minimum queue length<input type="number" min="1" max="100000" value={rule.occupancyMin} onChange={(e)=>setRule({...rule,occupancyMin:e.target.value})}/></label>}
              {meta?.controls.includes("occupancy")&&<><label className="ow-field">Minimum people (optional)<input type="number" min="0" max="100000" value={rule.occupancyMin} onChange={(e)=>setRule({...rule,occupancyMin:e.target.value})}/></label><label className="ow-field">Maximum people (optional)<input type="number" min="0" max="100000" value={rule.occupancyMax} onChange={(e)=>setRule({...rule,occupancyMax:e.target.value})}/></label></>}
              <label className="ow-field">{meta?.controls.includes("schedule")?"Which schedule?":"When should this apply?"}<select value={rule.scheduleId} onChange={(e)=>setRule({...rule,scheduleId:e.target.value})}><option value="">{meta?.controls.includes("schedule")?"Choose a schedule":"All day"}</option>{schedules.map((s)=><option key={s.id} value={s.id}>{s.name}</option>)}</select><small>Times use this site’s local time. <a href="/analytics/schedules/">Manage schedules</a></small></label>
              {meta?.controls.includes("schedule")&&!schedules.length&&<div className={styles.full}><div className="ow-label" style={{marginBottom:8}}>Create business hours</div><div className={styles.inline}><label className="ow-field">Starts<input type="time" value={businessStart} onChange={(e)=>setBusinessStart(e.target.value)}/></label><label className="ow-field">Ends<input type="time" value={businessEnd} onChange={(e)=>setBusinessEnd(e.target.value)}/></label><button type="button" className="ow-btn quiet small" disabled={busy} onClick={createBusinessSchedule}>Create Monday to Friday hours</button></div></div>}
              <fieldset className={"ow-field "+styles.full} style={{border:0,padding:0,margin:0}}><legend className="ow-label" style={{marginBottom:6}}>Incidents</legend><label className="ow-check"><input type="checkbox" checked={rule.promoteIncident} onChange={(e)=>setRule({...rule,promoteIncident:e.target.checked,severity:e.target.checked?"incident":"measurement"})}/>Create an incident when this needs review</label></fieldset>
            </div>

            <details className="ow-details" style={{marginTop:16}}>
              <summary>Review and evidence</summary>
              <div>
                <div className={styles.checks}>
                  <label className={"ow-check "+styles.inline+" "+styles.full}>Minimum match confidence <input type="number" min="0" max="1" step="0.05" value={rule.confidenceMin} onChange={(e)=>setRule({...rule,confidenceMin:e.target.value})}/> <span className="ow-muted">0–1, leave blank to use all matches</span></label>
                  <label className={"ow-check "+styles.inline+" "+styles.full}>Do not repeat for <input type="number" min="0" max="86400" value={rule.cooldownSeconds} onChange={(e)=>setRule({...rule,cooldownSeconds:e.target.value})}/> <span className="ow-muted">seconds, leave blank for no delay</span></label>
                  <label className="ow-check"><input type="checkbox" checked={rule.sensitive} onChange={(e)=>setRule({...rule,sensitive:e.target.checked})}/> Sensitive activity — apply stricter review rules</label>
                  <label className="ow-check"><input type="checkbox" checked={rule.reviewRequired} onChange={(e)=>setRule({...rule,reviewRequired:e.target.checked})}/> Require review before escalation</label>
                </div>
                <div className="ow-label" style={{margin:"14px 0 8px"}}>When this happens</div>
                <div className={styles.checks}>{["capture_still","request_footage","mark_review","include_in_report"].map((a)=>{const evUnsupported=(a==="capture_still"&&!hasStill)||(a==="request_footage"&&!hasClip);return <label className="ow-check" key={a}><input type="checkbox" disabled={evUnsupported} checked={!evUnsupported&&(rule.actions||[]).includes(a)} onChange={()=>setRule((r)=>({...r,actions:(r.actions||[]).includes(a)?r.actions.filter((x)=>x!==a):[...(r.actions||[]),a]}))}/>{ACTION_LABELS[a]||"Take action"}{evUnsupported?" — WatchLog update required":""}</label>;})}</div>
              </div>
            </details>

            {needsScene&&<div style={{marginTop:16}}>
              <div className="ow-sec-head" style={{marginBottom:8}}><div><h2>Choose the line or area</h2><p>{rule.ruleType==="line_crossing"?"Draw the line people or vehicles should cross.":"Draw the part of the camera view WatchLog should use."}</p></div></div>
              <div className={styles.scene}>{snapshot?<img width={640} height={360} src={snapshot} alt={`Current view from ${camera.name||"camera"}`}/>:<div className={styles.sceneEmpty}><div><b>Current camera image needed.</b><br/>Request an image before drawing the line or area.</div></div>}<svg ref={svgRef} viewBox="0 0 100 100" preserveAspectRatio="none" onPointerDown={sceneClick} aria-label="Activity rule area editor">{rule.ruleType==="line_crossing"&&rule.points.length===2&&<line x1={rule.points[0][0]*100} y1={rule.points[0][1]*100} x2={rule.points[1][0]*100} y2={rule.points[1][1]*100} stroke="#8B6BFF" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/>}{rule.ruleType!=="line_crossing"&&rule.points.length===2&&<polyline points={pointString(rule.points)} fill="none" stroke="#72D4FF" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/>}{rule.ruleType!=="line_crossing"&&rule.points.length>=3&&<polygon points={pointString(rule.points)} fill="rgba(91,33,255,.16)" stroke="#72D4FF" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/>}{rule.points.map((p,i)=><circle key={i} cx={p[0]*100} cy={p[1]*100} r="1.2" fill="#8B6BFF" stroke="#07111F" strokeWidth=".4"/>)}</svg><div className={styles.sceneHelp}>{snapshot?(rule.ruleType==="line_crossing"?"Click two points across the path.":"Click 3 to 8 points around the area."):"Request a current camera image to continue."}</div></div>
              <div className={styles.bar}><span className="ow-muted" style={{fontSize:12.5}}>{snapshotCapturedAt?`Camera image from ${siteDateTime(snapshotCapturedAt,site?.timezone)} · `:""}{rule.points.length} point{rule.points.length===1?"":"s"}</span><div className={styles.inline}><button type="button" className="ow-btn quiet small" disabled={busy} aria-busy={busy} onClick={requestSnapshot}>{busy?"Waiting for image…":snapshot?"Refresh camera image":camera.snapshot_requested?"Check camera image":"Request camera image"}</button><button type="button" className="ow-btn quiet small" disabled={!rule.points.length} onClick={()=>setRule({...rule,points:[]})}>Clear line / area</button></div></div>
            </div>}

            <div className={styles.inline} style={{marginTop:18}}><button type="button" className="ow-btn" disabled={busy||featureState(rule.analyticKey)==="unknown"||(!rule.id&&!available(rule.analyticKey))} aria-busy={busy} onClick={saveRule}>{busy?"Saving…":ruleNeedsPause?"Save (paused)":"Save activity rule"}</button><button type="button" className="ow-btn quiet" onClick={()=>setRule(null)}>Cancel</button></div>
          </div>
        </Section>}

        <Section title="Suggested for this camera" count={suggestions.length||null} note="Based on the location type and what this camera watches.">
          <div className="ow-rows">
            {suggestions.map((key)=><Row key={key} compact tone="neutral" title={LABELS[key]||analyticsByKey[key]?.label} body={analyticsByKey[key]?.note||"Add this rule"} meta={[(featureLabels[featureState(key)]||"Coming soon")]}
              action={canManage?<button type="button" className="ow-btn quiet small" disabled={!camera.analytics_enabled||!available(key)} onClick={()=>startAnalytic(key)}>Add</button>:null}/>)}
            <Row compact tone="neutral" title="System Health" body="Always included. WatchLog separately watches site connectivity, quiet cameras and camera-system issues." meta={["Always on"]}/>
          </div>
          {canManage&&!camera.analytics_enabled&&<p className="ow-muted" style={{fontSize:12.5,marginTop:8}}>Turn on activity monitoring for this camera to add rules.</p>}
        </Section>

        {!!primitives.length&&<Section title="Build a custom rule" note="Only the settings needed for that activity are shown.">
          <div className="ow-rows">{primitives.map((p)=><Row key={p.key} compact tone="neutral" title={LABELS[p.key]||METHOD_LABELS[p.rule_type]||p.label}
            meta={[(featureLabels[featureState(p.key)]||"Coming soon"),needsExtendedRuntime(p.key)&&!hasExtended?"WatchLog update required":p.geometry==="line"?"Crossing line":p.geometry==="polygon"?"Camera area":"Schedule"]}
            action={canManage?<button type="button" className="ow-btn quiet small" disabled={!camera.analytics_enabled||!available(p.key)} onClick={()=>startPrimitive(p)}>Add</button>:null}/>)}</div>
        </Section>}
      </>:<Empty title="Choose a connected camera to create activity rules."/>}
    </>}
  </OwnerPage>;
}
