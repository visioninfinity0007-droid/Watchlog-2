"use client";

import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {rememberSite,selectedSiteId,withSite} from "../site-context";
import {OwnerPage,SiteSelect,Lead,Status,Empty,Loading,Notice} from "../owner/ui";
import styles from "./review.module.css";
import {ZoomImage} from "../owner/evidence";

function human(v){return String(v||"Incident").replace(/^analytic_/,"").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase())}
// 0199: incident kinds in the owner's words.
const TITLES={after_hours_presence:"Someone on site after hours",restricted_area_activity:"Someone in a restricted area",crowd:"A crowd gathered",object_removed:"An item was removed",object_left:"An item was left behind",zone_entry:"Someone entered a watched area",schedule_activity:"Activity outside the set times",line_crossing:"Someone crossed a counting line",dwell:"Someone stayed a long time"};
export function incidentTitle(t){return TITLES[t]||human(t)}
export function incidentText(r){
  const cam=r?.camera||"this site";
  switch(r?.incident_type){
    case"after_hours_presence":return"Seen at "+cam+" after working hours.";
    case"restricted_area_activity":return"Seen at "+cam+", a restricted area, after working hours.";
    case"crowd":return"Several people together at "+cam+".";
    case"object_removed":return"The camera at "+cam+" noticed an item being removed.";
    case"object_left":return"The camera at "+cam+" noticed an item left behind.";
    default:return"Something at "+cam+" needs a look.";
  }
}
// 0199: how the review settled an incident, and one reviewed moment, in plain words.
export function settledLine(review){
  const n=(review?.moments||[]).length;
  if(!review)return null;
  if(review.settled==="high")return{tone:"bad",title:"Check now",body:"WatchLog's review marked this as serious."};
  if(review.settled==="medium")return{tone:"warn",title:"Worth a look",body:"WatchLog's review found something you should check."};
  if(review.settled==="false_alarm")return{tone:"unknown",title:"False alarm",body:"WatchLog's review found nothing there."};
  if(review.settled==="normal")return{tone:"ok",title:"Checked: normal activity",body:"WatchLog's review found nothing that needs your action."};
  if(!n)return{tone:"unknown",title:"Being checked",body:"WatchLog checks new activity within about 15 minutes and tells you only if it needs your attention."};
  return null;
}
// 0228: recorder channel numbers ("Armory Room (ch 6)") mean nothing to an owner
const noCh=s=>String(s||"").replace(/\s*\(ch\s*\d+\)/gi,"");
export function momentTitle(m){
  if(m?.title)return noCh(m.title);
  if(m?.verdict==="false_alarm")return"Nothing there";
  if(m?.verdict==="unclear")return"Could not be confirmed";
  if(m?.attention==="high")return"Check now";
  if(m?.attention==="medium")return"Worth a look";
  return"Normal activity";
}
export function momentText(m){
  if(m?.note)return noCh(m.note);
  if(m?.verdict==="false_alarm")return"The camera view showed nobody; a light change or movement set it off.";
  if(m?.verdict==="unclear")return"The camera view was too dark or unclear to tell.";
  const p=Number(m?.people);
  return p>0?(p===1?"1 person was seen.":p+" people were seen."):"Seen and checked.";
}
function momentTone(m){return m?.attention==="high"?"bad":m?.attention==="medium"?"warn":m?.verdict==="false_alarm"||m?.verdict==="unclear"?"unknown":"ok"}
function when(v,timeZone){if(!v)return"Not recorded";try{return new Intl.DateTimeFormat("en-PK",{timeZone:timeZone||"Asia/Karachi",day:"numeric",month:"short",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(v))+" · site time"}catch{return String(v)}}
function duration(v){const n=Math.max(0,Math.round(Number(v||0)));if(!n)return"Under a minute";if(n<60)return n+"s";const m=Math.floor(n/60),s=n%60;return s?m+"m "+s+"s":m+"m"}
function severityTone(v){const x=String(v||"").toLowerCase();return x==="critical"?"bad":x==="warning"||x==="high"?"warn":"info"}
function reviewTone(v){const x=String(v||"open").toLowerCase();return x==="resolved"?"ok":x==="dismissed"||x==="candidate"?"unknown":"warn"}
// 0202: a new incident is "being checked" until WatchLog's review has looked at it; it is not counted as needing review.
function isChecking(r){return String(r?.review_status||"").toLowerCase()==="candidate"}
function statusLabel(v){const x=String(v||"open").toLowerCase();return x==="candidate"?"Being checked":human(x)}
function needsReview(r){return !isChecking(r)&&(Boolean(r?.review_required)||["open","acknowledged"].includes(String(r?.review_status||"").toLowerCase()))}
// 0205 audit: alerts WatchLog's review already closed say what the review found, not "Seen at ...".
export function isClosed(r){return !needsReview(r)&&!isChecking(r)}
export function closedTitle(r){
  if(r?.detail?.auto_closed==="not_checked_3_days")return incidentTitle(r?.incident_type)+" · closed without a check";
  return String(r?.review_status||"").toLowerCase()==="dismissed"?"False alarm":incidentTitle(r?.incident_type)}
export function closedText(r){
  const x=String(r?.review_status||"").toLowerCase(),cam=r?.camera||"this site";
  // 0226: closed by WatchLog, not by a check
  if(r?.detail?.auto_closed==="not_checked_3_days")return"Nobody checked this at "+cam+" within 3 days, so it left Attention. Open it to look at what was seen.";
  if(r?.detail?.auto_closed==="outside_current_rules")return"Closed: with the current working days and the 30 minutes after closing, this at "+cam+" is not after hours.";
  if(x==="dismissed")return"Checked at "+cam+": nobody there. A light change or movement set off the alert.";
  if(x==="resolved")return"Checked at "+cam+": nothing that needs your action.";
  return"Checked at "+cam+".";
}
function summaryText(r){const s=r?.summary||{};return noCh(s.headline||s.summary||s.description||r?.detail?.summary||r?.detail?.description||incidentText(r))}
function evidenceLabel(r){
  const s=r?.summary||{},footage=String(s.footage_status||"").toLowerCase();
  if(footage==="ready")return"Evidence ready";
  if(footage==="retrieving")return"Retrieving evidence";
  if(footage==="incomplete")return"Evidence incomplete";
  if(footage==="not_available")return"Video not available";
  const life=String(r?.lifecycle_state||"").toLowerCase();
  if(life==="active"||life==="escalated")return"Incident active";
  if(life==="evidence_processing")return"Preparing evidence";
  if(life==="report_ready")return"Review ready";
  return human(life||"Recorded");
}
function evidenceLabelTone(r){const x=evidenceLabel(r);return x==="Evidence ready"||x==="Review ready"?"verified":x==="Evidence incomplete"||x==="Incident active"?"warn":"unknown"}
function evidenceState(v){const x=String(v||"").toLowerCase();return x==="ready"?"verified":x==="failed"?"bad":"unknown"}
function bytesLabel(value){const n=Number(value||0);if(!n)return"";if(n<1024*1024)return Math.round(n/1024)+" KB";return(n/1024/1024).toFixed(1)+" MB"}
function decodeB64(value){const raw=atob(value||"");const out=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);return out}
async function digestHex(blob){const digest=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());return Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join("")}
function showDetail(){try{if(window.matchMedia("(max-width:1100px)").matches)document.getElementById("incident-detail")?.scrollIntoView({block:"start",behavior:"smooth"})}catch{}}

function ReviewBlock({review,views,loadView,tz}){
  const line=settledLine(review);
  const moments=review?.moments||[];
  if(review===null)return <section className={styles.block} aria-label="What WatchLog's review saw"><h3>What WatchLog's review saw</h3><p className="ow-muted">Loading the review…</p></section>;
  return <section className={styles.block} aria-label="What WatchLog's review saw">
    <h3>What WatchLog's review saw</h3>
    {line&&<div className={"ow-row compact "+styles.reviewLead}><i className={"ow-row-tick "+line.tone} aria-hidden="true"/><div className="ow-row-main"><h3>{line.title}</h3><p>{line.body}</p></div></div>}
    {moments.length>0&&<div className="ow-rows">{moments.slice(0,6).map(m=><div className="ow-row compact" key={m.id}>
      <i className={"ow-row-tick "+momentTone(m)} aria-hidden="true"/>
      <div className="ow-row-main">
        <h3>{momentTitle(m)}</h3>
        <p>{momentText(m)}</p>
        <div className="ow-row-meta"><span>{m.camera||"Camera"}</span><span>{when(m.started_at,tz)}</span></div>
        {views[m.id]&&views[m.id]!=="loading"&&views[m.id]!=="none"&&<ZoomImage className={styles.evidenceImg} src={views[m.id]} alt={"Camera view at "+(m.camera||"the site")} caption={m.camera||undefined}/>}
        {views[m.id]==="none"&&<p className="ow-muted" style={{fontSize:12.5}}>The camera view is no longer available.</p>}
      </div>
      <div className="ow-row-act">{m.has_view&&!views[m.id]&&<button type="button" className="ow-btn small quiet" onClick={()=>loadView(m)}>Show camera view</button>}{views[m.id]==="loading"&&<span className="ow-muted" style={{fontSize:12.5}}>Loading…</span>}</div>
    </div>)}</div>}
    {moments.length>6&&<p className="ow-muted" style={{fontSize:12.5,marginTop:6}}>{moments.length-6} earlier checks of this incident are not shown.</p>}
  </section>;
}

function CustomerTicketStatus({siteId}){
  const [state,setState]=useState({site:"",rows:null,error:false});
  useEffect(()=>{let cancelled=false;if(!siteId)return;setState({site:siteId,rows:null,error:false});
    supabase().rpc("wl_my_ticket_status",{p_site:siteId}).then(({data,error})=>{
      if(!cancelled)setState({site:siteId,rows:error?null:(data||[]),error:!!error});
    });return()=>{cancelled=true;};
  },[siteId]);
  if(!siteId)return null;
  const same=state.site===siteId,rows=same?state.rows:null;
  return <section aria-label="Service ticket status" className={styles.block}><h2>Service ticket status</h2>
    {same&&state.error?<p className="ow-muted">Ticket status is unavailable.</p>:rows===null?<p role="status">Loading ticket status...</p>:rows.length===0?<p className="ow-muted">No service tickets are listed for this site.</p>:<div className="ow-rows">{rows.map(t=><div className="ow-row compact" key={t.id}><div className="ow-row-main"><h3>Service ticket #{t.id}</h3><p>{t.state==="under_review"?"Resolution under review":t.state==="closed"?"Closed":t.state==="cancelled"?"Cancelled":"Open"}</p>{t.resolution&&<p>{t.resolution}</p>}<div className="ow-row-meta"><span>Updated {when(t.updated_at,"Asia/Karachi")}</span></div></div></div>)}</div>}
  </section>;
}

export default function CustomerIncidents(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[siteId,setSiteId]=useState("");
  const[role,setRole]=useState("viewer");
  const[days,setDays]=useState(7);
  const[rows,setRows]=useState(null);
  const[showClosed,setShowClosed]=useState(false);
  const[selected,setSelected]=useState(null);
  const[detail,setDetail]=useState(null);
  const[images,setImages]=useState({});
  const[busy,setBusy]=useState("");
  const[note,setNote]=useState("");
  const[error,setError]=useState("");
  const[review,setReview]=useState(null);
  const[views,setViews]=useState({});
  const[moment,setMoment]=useState(null);
  const rowRevision=useRef(0);
  const [returnFilter,setReturnFilter]=useState("");
  const [missing,setMissing]=useState(false);
  function selectIncident(row){
    if(busy)return;
    setMissing(false);setMoment(null);setError("");setNote("");
    if(row.id!==selected?.id){setDetail(null);setReview(null);setSelected(row)}
    const q=new URLSearchParams(location.search);
    q.set("site",siteId);q.set("incident",row.id);q.delete("moment");
    history.replaceState(null,"","/incidents/?"+q.toString());showDetail();
  }

  const loadRows=useCallback(async(id,windowDays,keepId=null,exact=false)=>{
    if(!id)return null;
    const revision=++rowRevision.current;setViews({});setImages({});
    setRows(null);setSelected(null);setDetail(null);setReview(null);setError("");
    const r=await Promise.resolve(supabase().rpc("wl_operations_incidents_v2",{p_site_id:id,p_days:windowDays,p_review_status:null})).catch(error=>({error}));
    if(revision!==rowRevision.current)return null;
    if(r.error||!Array.isArray(r.data)||r.data.some(x=>!x?.id||x.site_id!==id)){setError(r.error?say(r.error):"Security information could not be confirmed.");setRows([]);return null}
    const list=r.data;
    setRows(list);
    const kept=keepId&&list.find(x=>String(x.id)===String(keepId));
    const next=kept||(exact?null:list.find(needsReview)||list[0]||null);
    setSelected(next);
    return kept||null;
  },[]);

  useEffect(()=>{(async()=>{
    const g=await requireTenant();if(!g)return;
    setEmail(g.session.user.email||"");
    const [siteResult,roleResult]=await Promise.all([supabase().rpc("wl_sites"),supabase().rpc("wl_my_role")]);
    if(siteResult.error||!Array.isArray(siteResult.data)){setRows([]);setError(siteResult.error?say(siteResult.error):"Site information could not be confirmed.");return}
    const list=siteResult.data||[];
    setSites(list);setRole(roleResult.error?"viewer":(roleResult.data||"viewer"));
    const requested=new URLSearchParams(location.search).get("site")||selectedSiteId()||list[0]?.id||"";
    if(new URLSearchParams(location.search).get("site")&&!list.some(x=>String(x.id)===String(requested))){setRows([]);setError("Requested site unavailable. Choose an assigned site.");return}
    const id=list.some(x=>String(x.id)===String(requested))?requested:(list[0]?.id||"");
    setSiteId(id);
    if(!id){setRows([]);setError("No site is available for incident review.");return}
    rememberSite(id,list.find(x=>String(x.id)===String(id))?.name||"");
    const q=new URLSearchParams(location.search);
    const attention=q.get("attention");
    if(["all","security","monitoring","reports","staff"].includes(attention))setReturnFilter(attention);
    const initial=++rowRevision.current;
    let want=q.get("incident"),standalone=false;
    const momentId=q.get("moment");
    if(!want&&momentId){
      const m=await supabase().rpc("wl_my_moment_detail",{p_moment_id:Number(momentId)});
      if(initial!==rowRevision.current)return;
      if(!m.error&&m.data?.site_id===id&&String(m.data.id)===momentId){if(m.data.incident_id)want=String(m.data.incident_id);else{standalone=true;setMoment(m.data)}}
    }
    const linked=!!(want||momentId),requestedDays=Number(q.get("days")),period=linked?30:[1,7,30].includes(requestedDays)?requestedDays:days;
    setDays(period);
    const found=await loadRows(id,period,want,linked);
    if(initial+1!==rowRevision.current)return;
    if(linked&&!found&&!standalone)setMissing(true);
    if(found||standalone)setTimeout(()=>{if(initial+1!==rowRevision.current)return;document.querySelector("[aria-pressed=true]")?.scrollIntoView({block:"nearest"});showDetail()},300);
  })().catch(()=>{setRows([]);setError("Incident details could not be confirmed. Try again.")});return()=>{rowRevision.current++}},[loadRows]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(()=>{setDetail(null);if(!selected?.id)return;let live=true;(async()=>{
    const r=await supabase().rpc("wl_operations_incident_detail",{p_incident_id:selected.id});
    if(!live)return;
    if(r.error){setError(say(r.error));return}
    if(r.data?.incident?.site_id!==siteId||String(r.data.incident.id)!==String(selected.id)){setError("Incident details could not be confirmed for this site.");return}
    setDetail(r.data);
  })();return()=>{live=false}},[selected?.id,siteId]);

  async function loadView(m){
    if(!m?.id||views[m.id])return;
    const revision=rowRevision.current;
    setViews(v=>({...v,[m.id]:"loading"}));
    const r=await supabase().rpc("wl_my_moment_view",{p_moment_id:m.id});
    if(revision!==rowRevision.current)return;
    setViews(v=>({...v,[m.id]:r.data?.image_b64?"data:"+(r.data.content_type||"image/jpeg")+";base64,"+r.data.image_b64:"none"}));
  }
  useEffect(()=>{if(!selected?.id){setReview(null);return}let live=true;(async()=>{
    setReview(null);
    const r=await supabase().rpc("wl_my_incident_review",{p_incident_id:selected.id});
    if(!live)return;
    const data=r.error||String(r.data?.incident_id)!==String(selected.id)?null:r.data;
    setReview(data);
    const first=(data?.moments||[]).find(m=>m.has_view);
    if(first)loadView(first);
  })();return()=>{live=false}},[selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(moment?.has_view)loadView(moment)},[moment?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function changeDays(value){
    if(!siteId)return;
    const q=new URLSearchParams(location.search);q.delete("moment");q.delete("incident");q.set("days",value);
    history.replaceState(null,"","/incidents/?"+q.toString());
    setMissing(false);setMoment(null);setDays(value);setNote("");await loadRows(siteId,value,selected?.id)
  }
  async function chooseSite(id){
    setMissing(false);setReturnFilter("");setSiteId(id);setDetail(null);setImages({});setMoment(null);setReview(null);setViews({});setNote("");
    const row=sites.find(x=>String(x.id)===String(id));
    rememberSite(id,row?.name||"");
    history.replaceState(null,"","/incidents/?site="+encodeURIComponent(id));
    await loadRows(id,days);
  }

  async function act(fn,reason){
    if(!selected?.id||!["owner","admin"].includes(role))return;
    setBusy(fn);setError("");setNote("");
    const args=reason===undefined?{p_id:selected.id}:{p_id:selected.id,p_reason:reason};
    const revision=rowRevision.current;
    const r=await Promise.resolve(supabase().rpc(fn,args)).catch(error=>({error}));
    if(revision!==rowRevision.current){setBusy("");return}
    setBusy("");
    if(r.error){setError(say(r.error));return}
    setNote(fn.includes("acknowledge")?"Incident acknowledged.":fn.includes("dismiss")?"Incident dismissed.":"Incident resolved.");
    await loadRows(siteId,days,selected.id);
  }

  async function viewStill(row){
    setBusy("still:"+row.id);setNote("");
    const revision=rowRevision.current;
    const r=await supabase().rpc("wl_operations_incident_still_image",{p_still_id:row.id});
    setBusy("");
    if(revision!==rowRevision.current)return;
    if(r.error){setError(say(r.error));return}
    if(r.data?.image_b64)setImages(current=>({...current,[row.id]:"data:"+(r.data.content_type||"image/jpeg")+";base64,"+r.data.image_b64}));
    else setNote("This camera view is no longer available.");
  }

  async function downloadClip(clip){
    if(!clip?.request_id||clip.status!=="ready")return;
    const revision=rowRevision.current;
    setBusy("clip:"+clip.request_id);setNote("Preparing evidence footage…");
    try{
      const parts=[];
      for(let seq=0;seq<Number(clip.chunks||0);seq++){
        const r=await supabase().rpc("wl_incident_clip_chunk",{p_request_id:clip.request_id,p_sequence_no:seq});
        if(revision!==rowRevision.current)return;
        if(r.error||!r.data?.data_b64)throw new Error("Footage data is incomplete.");
        parts.push(decodeB64(r.data.data_b64));
      }
      if(!parts.length)throw new Error("No footage data is available.");
      const blob=new Blob(parts,{type:clip.content_type||"application/octet-stream"});
      if(Number(clip.bytes||0)>0&&blob.size!==Number(clip.bytes))throw new Error("Footage size check failed.");
      if(!clip.sha256||await digestHex(blob)!==clip.sha256)throw new Error("Footage integrity check failed.");
      if(revision!==rowRevision.current)return;
      const url=URL.createObjectURL(blob),a=document.createElement("a");
      a.href=url;a.download="WatchLog-incident-"+selected.id+"."+(clip.file_extension||"dav");
      document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      setNote("Evidence footage downloaded. The temporary WatchLog copy expires automatically.");
    }catch{
      if(revision===rowRevision.current)setNote("WatchLog could not prepare this footage download. Request it again if needed.");
    }finally{setBusy("")}
  }

  const site=sites.find(s=>String(s.id)===String(siteId));
  const tz=site?.timezone;
  const lifecycle=detail?.lifecycle||[];
  const evidence=detail?.evidence||{stills:[],clips:[]};
  const queue=useMemo(()=>rows?.filter(needsReview)||[],[rows]);
  const reviewCount=queue.length;
  const urgentCount=useMemo(()=>queue.filter(x=>String(x.severity||"").toLowerCase()==="critical").length,[queue]);
  const canManage=role==="owner"||role==="admin";
  const actionable=selected&&["candidate","open","acknowledged"].includes(String(selected.review_status||"").toLowerCase());
  const canAcknowledge=selected&&["candidate","open"].includes(String(selected.review_status||"").toLowerCase());
  const periodLabel=days===1?"last 24 hours":"last "+days+" days";

  // Exception queue first, then what is being checked; what the review closed is folded away.
  const ordered=useMemo(()=>(rows||[]).filter(r=>!isClosed(r)).sort((a,b)=>(needsReview(a)?0:1)-(needsReview(b)?0:1)),[rows]);
  const closed=useMemo(()=>(rows||[]).filter(isClosed),[rows]);
  const checkingCount=useMemo(()=>(rows||[]).filter(isChecking).length,[rows]);
  const closedOpen=showClosed||closed.some(r=>r.id===selected?.id);

  function item(r,done){
    const isSel=selected?.id===r.id;
    return <button type="button" key={r.id} className={styles.item+(done?" "+styles.done:"")} aria-pressed={isSel} onClick={()=>selectIncident(r)}>
      <i className={styles.tick+" "+(styles[needsReview(r)?severityTone(r.severity):"unknown"]||"")} aria-hidden="true"/>
      <span className={styles.itemMain}>
        <span className={styles.itemTitle}>{done?closedTitle(r):incidentTitle(r.incident_type)}</span>
        <span className={styles.itemMeta}><span>{r.camera||"Site"}</span><span>{when(r.started_at||r.opened_at,tz)}</span></span>
        <span className={styles.itemSummary}>{done?closedText(r):summaryText(r)}</span>
      </span>
      <span className={styles.itemSide}><Status tone={reviewTone(r.review_status)}>{done&&String(r.review_status).toLowerCase()==="resolved"?"Checked":statusLabel(r.review_status||"Open")}</Status></span>
    </button>;
  }

  let lead=null;
  if(rows&&rows.length){
    if(reviewCount){
      const first=queue[0];
      lead={tone:urgentCount?"bad":"warn",title:reviewCount+" incident"+(reviewCount===1?" needs":"s need")+" review",body:"Start with "+incidentTitle(first.incident_type)+" at "+(first.camera||"this site")+" · "+when(first.started_at||first.opened_at,tz)};
    }else{
      lead={tone:"unknown",title:"No listed incident needs review",body:"WatchLog checked "+closed.length+" alert"+(closed.length===1?"":"s")+" in the "+periodLabel+(checkingCount?" and is checking "+checkingCount+" more":"")+". None needs your action."};
    }
  }

  return <OwnerPage active="Incidents" email={email} siteId={siteId}
    kicker={["Incident review",site?.name]}
    title={"Security review for "+(site?.name||"this site")}
    actions={<>
      <SiteSelect sites={sites} value={siteId} onChange={chooseSite}/>
      <select aria-label="Review period" value={days} onChange={e=>changeDays(Number(e.target.value))}><option value={1}>24 hours</option><option value={7}>7 days</option><option value={30}>30 days</option></select>
    </>}>
    {returnFilter&&siteId&&<a className="ow-btn quiet small" href={withSite("/notifications/?filter="+returnFilter,siteId)}>Return to alerts</a>}
    {missing&&!error&&<Notice>The requested item was not found for this site in the last 30 days. Choose another incident from the list.</Notice>}
    {error&&<Notice tone="bad">{error} <button type="button" className="ow-btn quiet small" onClick={()=>location.reload()}>Retry incident review</button></Notice>}
    {note&&<Notice>{note}</Notice>}
    <CustomerTicketStatus key={siteId} siteId={siteId}/>
    {rows===null?<Loading label="Checking recent incidents"/>:rows.length===0&&error?<Empty title="Security information is unavailable.">Check monitoring coverage and try again.</Empty> :rows.length===0&&!moment?<Empty title={"No incidents listed in the "+periodLabel+"."} action={<a className="ow-btn quiet small" href={withSite("/site-health/",siteId)}>Check monitoring coverage</a>}>Check monitoring coverage before treating this as a complete security picture.</Empty>:<>
      {lead&&<Lead tone={lead.tone} title={lead.title} body={lead.body}/>}
      <section className={styles.layout}>
        <div className={styles.queue}>
          <div className="ow-sec-head"><div><h2>Needs review<em>{reviewCount}</em></h2><p>{[checkingCount?checkingCount+" being checked":null,closed.length+" checked and closed by WatchLog"].filter(Boolean).join(" · ")} · {periodLabel}</p></div></div>
          {ordered.length?<div className={styles.list}>{ordered.map(r=>item(r,false))}</div>:<p className="ow-muted" style={{padding:"10px 0"}}>Nothing waiting for you.</p>}
          {closed.length>0&&<div className={styles.closedWrap}>
            <button type="button" className={styles.closedToggle} aria-expanded={closedOpen} onClick={()=>setShowClosed(!closedOpen)}>
              {closedOpen?"Hide":"Show"} {closed.length} alert{closed.length===1?"":"s"} WatchLog checked and closed
            </button>
            {closedOpen&&<div className={styles.list}>{closed.map(r=>item(r,true))}</div>}
          </div>}
        </div>

        <article className={styles.detail} id="incident-detail" aria-live="polite">{selected?<>
          <div className={styles.detailHead}>
            <h2>{isClosed(selected)?closedTitle(selected):incidentTitle(selected.incident_type)}</h2>
            <div className={styles.badges}>
              {needsReview(selected)&&<Status tone={severityTone(selected.severity)}>{human(selected.severity||"Recorded")}</Status>}
              <Status tone={reviewTone(selected.review_status)}>{statusLabel(selected.review_status||"Open")}</Status>
              <Status tone={evidenceLabelTone(selected)}>{evidenceLabel(selected)}</Status>
            </div>
          </div>
          <dl className={styles.facts}>
            <div><dt>Camera</dt><dd>{selected.camera||"Site-wide"}</dd></div>
            <div><dt>Started</dt><dd>{when(selected.started_at||selected.opened_at,tz)}</dd></div>
            <div><dt>Duration</dt><dd>{duration(selected.duration_seconds)}</dd></div>
          </dl>
          <p className={styles.summary}>{isClosed(selected)?closedText(selected):summaryText(selected)}</p>
          <ReviewBlock review={review} views={views} loadView={loadView} tz={tz}/>

          {actionable&&<section className={styles.block} aria-label="Management action">
            <h3>Management action</h3>
            <p>Review the site, time and evidence before recording an outcome. Acknowledgment records review. Resolve only after confirming the outcome.</p>
            {canManage?<div className={styles.buttons}>
              {canAcknowledge&&<button type="button" className="ow-btn small" disabled={!!busy} aria-busy={busy==="wl_acknowledge_operations_incident"} onClick={()=>act("wl_acknowledge_operations_incident")}>Acknowledge</button>}
              <button type="button" className={"ow-btn small"+(canAcknowledge?" quiet":"")} disabled={!!busy} aria-busy={busy==="wl_resolve_operations_incident"} onClick={()=>act("wl_resolve_operations_incident")}>Resolve</button>
              <button type="button" className="ow-btn small danger" disabled={!!busy} aria-busy={busy==="wl_dismiss_operations_incident"} onClick={()=>{const why=window.prompt("Why are you dismissing this incident?");if(why!==null)act("wl_dismiss_operations_incident",why)}}>Dismiss</button>
            </div>:<p className="ow-muted" style={{marginTop:6}}>Owner or Admin access is required to update the incident.</p>}
          </section>}

          <section className={styles.block} aria-label="Supporting evidence">
            <h3>Supporting evidence</h3>
            {(evidence.stills||[]).length||(evidence.clips||[]).length?<div className="ow-rows">
              {(evidence.stills||[]).map(still=><div className="ow-row compact" key={"still:"+still.id}>
                <i className={"ow-row-tick "+evidenceState(still.status)} aria-hidden="true"/>
                <div className="ow-row-main"><h3>Camera view</h3>
                  <div className="ow-row-meta"><span>{still.captured_at?when(still.captured_at,tz):"Capture time not available"}</span><span><Status tone={evidenceState(still.status)}>{human(still.status)}</Status></span></div>
                  {images[still.id]&&<ZoomImage className={styles.evidenceImg} src={images[still.id]} alt="Camera view for this incident"/>}
                </div>
                <div className="ow-row-act">{images[still.id]?null:still.status==="ready"&&still.has_image?<button type="button" className="ow-btn small quiet" disabled={busy==="still:"+still.id} aria-busy={busy==="still:"+still.id} onClick={()=>viewStill(still)}>{busy==="still:"+still.id?"Loading…":"Show camera view"}</button>:<span className="ow-muted" style={{fontSize:12.5}}>{still.error?"View unavailable":"No camera view"}</span>}</div>
              </div>)}
              {(evidence.clips||[]).map(clip=><div className="ow-row compact" key={"clip:"+clip.request_id}>
                <i className={"ow-row-tick "+evidenceState(clip.status)} aria-hidden="true"/>
                <div className="ow-row-main"><h3>Evidence footage</h3>
                  <div className="ow-row-meta"><span>{clip.start_at&&clip.end_at?when(clip.start_at,tz)+" – "+when(clip.end_at,tz):"Requested footage window"}</span><span><Status tone={evidenceState(clip.status)}>{human(clip.status)}</Status></span></div>
                  {clip.status!=="ready"&&<p>{clip.status==="failed"?"This footage request could not be completed.":clip.status==="unsupported"?"This camera system did not provide footage for this request.":"The footage appears here when the request is ready."}</p>}
                </div>
                <div className="ow-row-act">{clip.status==="ready"&&<button type="button" className="ow-btn small quiet" disabled={busy==="clip:"+clip.request_id} aria-busy={busy==="clip:"+clip.request_id} onClick={()=>downloadClip(clip)}>{busy==="clip:"+clip.request_id?"Preparing…":"Download "+(bytesLabel(clip.bytes)||"footage")}</button>}</div>
              </div>)}
            </div>:<p className="ow-muted">{(review?.moments||[]).some(m=>m.has_view)?"No recording has been requested for this incident. The camera view WatchLog checked is shown above.":"No recording has been requested for this incident."}</p>}
          </section>

          <details className="ow-details" style={{marginTop:20}}>
            <summary>Incident lifecycle{lifecycle.length?" · "+lifecycle.length+" step"+(lifecycle.length===1?"":"s"):""}</summary>
            <div>{lifecycle.length?<div className="ow-rows">{lifecycle.map((x,i)=><div className="ow-row compact" key={String(x.event)+"-"+String(x.at)+"-"+i}><i className="ow-row-tick info" aria-hidden="true"/><div className="ow-row-main"><h3>{human(x.event)}</h3><div className="ow-row-meta"><span>{when(x.at,tz)}</span></div></div></div>)}</div>:<p className="ow-muted">No additional lifecycle steps are recorded for this incident yet.</p>}</div>
          </details>

          <div className={styles.foot}>
            <a className="ow-btn quiet small" href={withSite("/ai/?prompt="+encodeURIComponent("Explain this incident: "+incidentTitle(selected.incident_type)+" at "+(selected.camera||"this site")+". Tell me what matters and what action is appropriate."),siteId)}>Ask WatchLog</a>
            <a href={withSite("/incidents/evidence/",siteId)}>Open camera evidence</a>
          </div>
        </>:moment?<>
          <div className={styles.detailHead}><h2>{momentTitle(moment)}</h2></div>
          <dl className={styles.facts}>
            <div><dt>Camera</dt><dd>{moment.camera||"Site-wide"}</dd></div>
            <div><dt>Seen</dt><dd>{when(moment.started_at,tz)}</dd></div>
          </dl>
          <ReviewBlock review={{moments:[moment]}} views={views} loadView={loadView} tz={tz}/>
        </>:<Empty title="Select an incident to review it."/>}</article>
      </section>
    </>}
  </OwnerPage>;
}
