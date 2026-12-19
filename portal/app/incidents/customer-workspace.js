"use client";

import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {invalidCalendarLink,freshView,rememberSite,selectedSiteId,withSite} from "../site-context";
import {OwnerPage,SiteSelect,Lead,Status,Empty,Loading,Notice} from "../owner/ui";
import styles from "./review.module.css";
import IncidentMedia from "./incident-media";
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
  if(review?.unavailable)return{tone:"unknown",title:"Review unavailable",body:"The review record could not be verified."};
  if(!review)return null;
  if(review.settled==="high")return{tone:"bad",title:"Check now",body:"WatchLog's review marked this as serious."};
  if(review.settled==="medium")return{tone:"warn",title:"Worth a look",body:"WatchLog's review found something you should check."};
  if(review.settled==="false_alarm")return{tone:"unknown",title:"False alarm",body:"WatchLog's review found nothing there."};
  if(review.settled==="normal")return{tone:"ok",title:"Checked: normal activity",body:"WatchLog's review found nothing that needs your action."};
  if(!n)return{tone:"unknown",title:"No completed review",body:"Use the saved evidence below to assess this incident."};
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
function incidentTime(row,tz){
  if(Number.isFinite(Date.parse(row.started_at)))return when(row.started_at,tz);
  if(Number.isFinite(Date.parse(row.opened_at)))return "Opened "+when(row.opened_at,tz);
  return "Time not recorded";
}
function duration(v){if(v==null||v===""||!Number.isFinite(Number(v))||Number(v)<0)return "Unknown";const n=Math.round(Number(v));if(!n)return"Under a second";if(n<60)return n+"s";const m=Math.floor(n/60),s=n%60;return s?m+"m "+s+"s":m+"m"}
function severityTone(v){const x=String(v||"").toLowerCase();return x==="critical"?"bad":x==="warning"||x==="high"?"warn":"info"}
function reviewTone(v){const x=String(v||"open").toLowerCase();return x==="resolved"?"ok":x==="dismissed"||x==="candidate"?"unknown":"warn"}
// 0202: a new incident is "being checked" until WatchLog's review has looked at it; it is not counted as needing review.
function isChecking(r){return String(r?.review_status||"").toLowerCase()==="candidate"}
function statusLabel(v){const x=String(v||"open").toLowerCase();return x==="candidate"?"Awaiting review":human(x)}
function needsReview(r){return !isChecking(r)&&(Boolean(r?.review_required)||["open","acknowledged"].includes(String(r?.review_status||"").toLowerCase()))}
// 0205 audit: alerts WatchLog's review already closed say what the review found, not "Seen at ...".
export function isClosed(r){return !needsReview(r)&&!isChecking(r)}
export function closedTitle(r){
  if(r?.detail?.auto_closed==="not_checked_3_days")return incidentTitle(r?.incident_type)+" · closed without a check";
  return String(r?.review_status||"").toLowerCase()==="dismissed"?"Dismissed incident":incidentTitle(r?.incident_type)}
export function closedText(r){
  const x=String(r?.review_status||"").toLowerCase(),cam=r?.camera||"this site";
  // 0226: closed by WatchLog, not by a check
  if(r?.detail?.auto_closed==="not_checked_3_days")return"Nobody checked this at "+cam+" within 3 days, so it left Attention. Open it to look at what was seen.";
  if(r?.detail?.auto_closed==="outside_current_rules")return"Closed: with the current working days and the 30 minutes after closing, this at "+cam+" is not after hours.";
  if(x==="dismissed")return"Dismissed at "+cam+". Check the evidence and history for the reason.";
  if(x==="resolved")return"Marked resolved at "+cam+".";
  return"Closed at "+cam+".";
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
  if(life==="report_ready")return"Activity ended";
  return human(life||"Recorded");
}
function evidenceLabelTone(r){const x=evidenceLabel(r);return x==="Evidence ready"?"verified":x==="Evidence incomplete"||x==="Incident active"?"warn":"unknown"}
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
        {views[m.id]&&views[m.id]!=="loading"&&views[m.id]!=="none"&&<ZoomImage className={styles.evidenceImg} src={views[m.id].src} alt={"Camera view at "+(m.camera||"the site")} caption={(m.camera||"Camera")+" · "+when(views[m.id].at,tz)}/>}
        {views[m.id]==="none"&&<p className="ow-muted" style={{fontSize:12.5}}>This image or its capture time could not be verified. <button type="button" className="ow-btn quiet small" onClick={()=>loadView(m)}>Retry camera view</button></p>}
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

  const[busy,setBusy]=useState("");
  const[note,setNote]=useState("");
  const[error,setError]=useState("");
  const[review,setReview]=useState(null);
  const[views,setViews]=useState({});
  const[moment,setMoment]=useState(null);
  const rowRevision=useRef(0);
  const [returnFilter,setReturnFilter]=useState("");
  const [scope,setScope]=useState(null);
  const [reportDay,setReportDay]=useState("");
  const [missing,setMissing]=useState(false);
  function selectIncident(row){
    if(busy)return;
    setMissing(false);setMoment(null);setError("");setNote("");
    if(row.id!==selected?.id){rowRevision.current++;setViews({});setDetail(null);setReview(null);setSelected(row)}
    const q=new URLSearchParams(location.search);
    q.set("site",siteId);q.set("incident",row.id);q.delete("moment");
    history.replaceState(null,"","/incidents/?"+q.toString());showDetail();
  }

  const loadRows=useCallback(async(id,windowDays,keepId=null,exact=false,day="",zone="",route=null,receipt=null)=>{
    if(!id)return null;
    const revision=++rowRevision.current;setViews({});
    setRows(null);setSelected(null);setDetail(null);setReview(null);setError("");
    const r=await Promise.resolve(supabase().rpc("wl_operations_incidents_v2",{p_site_id:id,p_days:windowDays,p_review_status:null})).catch(error=>({error}));
    if(revision!==rowRevision.current)return null;
    if(r.error||!Array.isArray(r.data)||r.data.some(x=>!x?.id||x.site_id!==id)){setError(r.error?say(r.error):"Security information could not be confirmed.");setRows([]);return null}
    let list=r.data;
    if(receipt){
      const target=list.filter(x=>String(x.id)===String(keepId));
      if(target.length===1&&target[0].review_status===receipt.status&&target[0].camera_id===receipt.camera)setNote(receipt.message);
      else setError("The incident change could not be confirmed. Refresh and check its status before trying again.");
    }
    if(route)list=list.filter(x=>["open","acknowledged"].includes(x.review_status)&&(!route.camera||route.camera===x.camera_id));
    if(day){
      try{
        if(!zone)throw Error();
        const fmt=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"});
        list=list.filter(row=>{
          const from=row.started_at||row.opened_at,to=row.ended_at||row.last_activity_at||from;
          return !!from&&fmt.format(new Date(from))<=day&&fmt.format(new Date(to))>=day;
        });
      }catch{setRows([]);setError("The site time for this report could not be confirmed.");return null}
    }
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
    const explicitSites=new URLSearchParams(location.search).getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!list.some(x=>String(x.id)===String(requested)))){setRows([]);setError("Requested site unavailable. Choose an assigned site.");return}
    const id=list.some(x=>String(x.id)===String(requested))?requested:(list[0]?.id||"");
    setSiteId(id);
    if(!id){setRows([]);setError("No site is available for incident review.");return}
    rememberSite(id,list.find(x=>String(x.id)===String(id))?.name||"");
    const q=new URLSearchParams(location.search);
    const scoped=q.has("queue")||q.has("camera");
    if(scoped&&(q.get("queue")!=="unresolved"||q.getAll("queue").length!==1||q.get("site")!==id||
      q.has("reportDay")||q.has("moment")||q.has("days")||
      q.has("camera")&&(q.getAll("camera").length!==1||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(q.get("camera"))))){
      setRows([]);setError("This alert link is incomplete or ambiguous. Return to the equipment list.");return
    }
    const route=scoped?{camera:q.get("camera")}:null;
    setScope(route);
    const attention=q.get("attention");
    if(["all","security","monitoring","reports","staff"].includes(attention))setReturnFilter(attention);
    const initial=++rowRevision.current;
    let want=q.get("incident"),standalone=false;
    const momentId=q.get("moment");
    if(["incident","moment"].some(k=>q.has(k)&&(q.getAll(k).length!==1||!q.get(k).trim()))||
       (q.has("moment")&&(q.has("incident")||q.has("reportDay")||!/^\d+$/.test(momentId)||!Number.isSafeInteger(Number(momentId))||Number(momentId)<1))||
       invalidCalendarLink(q,"reportDay")){
      setRows([]);setError("The link does not identify a single incident or report day. Check the original link.");return
    }
    if(!want&&momentId){
      const m=await supabase().rpc("wl_my_moment_detail",{p_moment_id:Number(momentId)});
      if(initial!==rowRevision.current)return;
      if(!m.error&&m.data?.site_id===id&&String(m.data.id)===momentId){if(m.data.incident_id)want=String(m.data.incident_id);else{standalone=true;setMoment(m.data)}}
    }
    const raw=q.get("reportDay");
    const day=q.get("site")===id&&q.getAll("site").length===1&&q.getAll("reportDay").length===1&&/^\d{4}-\d{2}-\d{2}$/.test(raw)&&!momentId?raw:"";
    if(raw&&!day){setRows([]);setError("The report link could not be verified.");return}
    setReportDay(day);
    const linked=!!(want||momentId),requestedDays=Number(q.get("days")),period=day||route?90:linked?30:[1,7,30].includes(requestedDays)?requestedDays:days;
    setDays(period);
    const found=await loadRows(id,period,want,linked||!!day||!!route,day,list.find(x=>x.id===id)?.timezone,route);
    if(initial+1!==rowRevision.current)return;
    if(linked&&!found&&!standalone)setMissing(true);
    if(found||standalone)setTimeout(()=>{if(initial+1!==rowRevision.current)return;document.querySelector("[aria-pressed=true]")?.scrollIntoView({block:"nearest"});showDetail()},300);
  })().catch(()=>{setRows([]);setError("Incident details could not be confirmed. Try again.")});return()=>{rowRevision.current++}},[loadRows]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(()=>{setDetail(null);if(!selected?.id)return;let live=true;(async()=>{
    const r=await supabase().rpc("wl_operations_incident_detail",{p_incident_id:selected.id});
    if(!live)return;
    if(r.error){setError(say(r.error));return}
    if(r.data?.incident?.site_id!==siteId||String(r.data.incident.id)!==String(selected.id)||r.data.incident.camera_id!==selected.camera_id||r.data.incident.status&&r.data.incident.status!==selected.review_status){setError("Incident details could not be confirmed for this site.");return}
    setDetail(r.data);
  })();return()=>{live=false}},[selected,siteId]);

  async function loadView(m){
    if(!m?.id||!m.has_view||views[m.id]&&views[m.id]!=="none")return;
    const revision=rowRevision.current;
    setViews(v=>({...v,[m.id]:"loading"}));
    const r=await Promise.resolve(supabase().rpc("wl_my_moment_view",{p_moment_id:m.id})).catch(error=>({error}));
    if(revision!==rowRevision.current)return;
    const d=r.data,at=Date.parse(d?.captured_at);
    const valid=!r.error&&String(d?.moment_id)===String(m.id)&&d?.image_b64&&
      ["image/jpeg","image/png","image/webp"].includes(d.content_type)&&
      at>=Date.parse(m.started_at)&&at<=Date.parse(m.ended_at||m.started_at);
    setViews(v=>({...v,[m.id]:valid?{src:"data:"+d.content_type+";base64,"+d.image_b64,at:d.captured_at}:"none"}));
  }
  useEffect(()=>{if(!selected?.id){setReview(null);return}let live=true;(async()=>{
    setReview(null);
    const r=await supabase().rpc("wl_my_incident_review",{p_incident_id:selected.id});
    if(!live)return;
    const data=r.error||String(r.data?.incident_id)!==String(selected.id)?null:r.data;
    setReview(data||{unavailable:true});

  })();return()=>{live=false}},[selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps


  async function changeDays(value){
    if(!siteId)return;
    const q=new URLSearchParams(location.search);q.delete("moment");q.delete("incident");q.delete("reportDay");setReportDay("");q.set("days",value);
    history.replaceState(null,"","/incidents/?"+q.toString());
    setMissing(false);setMoment(null);setDays(value);setNote("");await loadRows(siteId,value,selected?.id)
  }
  async function chooseSite(id){
    setMissing(false);setReturnFilter("");setReportDay("");setScope(null);if(reportDay||scope)setDays(7);setSiteId(id);setDetail(null);setMoment(null);setReview(null);setViews({});setNote("");
    const row=sites.find(x=>String(x.id)===String(id));
    rememberSite(id,row?.name||"");
    history.replaceState(null,"","/incidents/?site="+encodeURIComponent(id));
    await loadRows(id,reportDay||scope?7:days);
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
    const status=fn.includes("acknowledge")?"acknowledged":fn.includes("dismiss")?"dismissed":"resolved";
    const result=r.data;
    if(result?.site_id!==siteId||String(result.id)!==String(selected.id)||result.status!==status||result.camera_id!==selected.camera_id){
      setError("The action receipt did not match this incident. Refresh and check its status before trying again.");return
    }
    await loadRows(siteId,days,selected.id,true,reportDay,sites.find(x=>x.id===siteId)?.timezone,scope,{status,camera:selected.camera_id,message:"Incident "+status+"."});
  }

  const site=sites.find(s=>String(s.id)===String(siteId));
  const tz=site?.timezone;
  const lifecycle=detail?.lifecycle||[];
  const evidence=detail?.evidence||{stills:[],clips:[]};
  const queue=useMemo(()=>rows?.filter(needsReview)||[],[rows]);
  const reviewCount=queue.length;
  const urgentCount=useMemo(()=>queue.filter(x=>String(x.severity||"").toLowerCase()==="critical").length,[queue]);
  const canManage=role==="owner"||role==="admin";
  const actionable=detail&&selected&&["candidate","open","acknowledged"].includes(String(selected.review_status||"").toLowerCase());
  const canAcknowledge=selected&&["candidate","open"].includes(String(selected.review_status||"").toLowerCase());
  const periodLabel=reportDay?"report for "+reportDay:days===1?"last 24 hours":"last "+days+" days";

  // Exception queue first, then what is being checked; what the review closed is folded away.
  const ordered=useMemo(()=>(rows||[]).filter(r=>!isClosed(r)).sort((a,b)=>(needsReview(a)?0:1)-(needsReview(b)?0:1)),[rows]);
  const closed=useMemo(()=>(rows||[]).filter(isClosed),[rows]);
  const checkingCount=useMemo(()=>(rows||[]).filter(isChecking).length,[rows]);
  const closedOpen=showClosed||closed.some(r=>r.id===selected?.id);

  function item(r,done){
    const isSel=selected?.id===r.id;
    return <button type="button" key={r.id} disabled={!!busy} className={styles.item+(done?" "+styles.done:"")} aria-pressed={isSel} onClick={()=>selectIncident(r)}>
      <i className={styles.tick+" "+(styles[needsReview(r)?severityTone(r.severity):"unknown"]||"")} aria-hidden="true"/>
      <span className={styles.itemMain}>
        <span className={styles.itemTitle}>{done?closedTitle(r):incidentTitle(r.incident_type)}</span>
        <span className={styles.itemMeta}><span>{r.camera||"Site"}</span><span>{incidentTime(r,tz)}</span></span>
        <span className={styles.itemSummary}>{done?closedText(r):summaryText(r)}</span>
      </span>
      <span className={styles.itemSide}><Status tone={reviewTone(r.review_status)}>{done&&String(r.review_status).toLowerCase()==="resolved"?"Resolved":statusLabel(r.review_status||"Open")}</Status></span>
    </button>;
  }

  let lead=null;
  if(rows&&rows.length){
    if(reviewCount){
      const first=queue[0];
      lead={tone:urgentCount?"bad":"warn",title:reviewCount+" incident"+(reviewCount===1?" needs":"s need")+" review",body:"Start with "+incidentTitle(first.incident_type)+" at "+(first.camera||"this site")+" · "+incidentTime(first,tz)};
    }else{
      lead={tone:"unknown",title:"No listed incident needs review",body:closed.length+" closed alert"+(closed.length===1?"":"s")+" in the "+periodLabel+(checkingCount?" and "+checkingCount+" awaiting review":"")+". None needs your action."};
    }
  }

  return <OwnerPage active="Incidents" email={email} siteId={siteId}
    kicker={["Incident review",site?.name]}
    title={"Security review for "+(site?.name||"this site")}
    actions={<>
      <SiteSelect sites={sites} value={siteId} onChange={chooseSite}/>
      {!scope&&<select aria-label="Review period" value={days} onChange={e=>changeDays(Number(e.target.value))}>{reportDay&&<option value={90}>Report date</option>}<option value={1}>24 hours</option><option value={7}>7 days</option><option value={30}>30 days</option></select>}
    </>}>
    {scope&&siteId&&<Notice>Unresolved incidents · {scope.camera?rows?.[0]?.camera||"selected camera":"all site cameras and site alerts"} · open or acknowledged in the last 90 days by opening date. Equipment totals include older incidents. Reading an alert does not resolve it. <a href={withSite("/incidents/",siteId)}>Show all recent incidents</a> · <a href={withSite("/site-health/",siteId)}>Site health</a></Notice>}
    {reportDay&&siteId&&<Notice>Report date {reportDay} · site time. Only incidents from the last 90 days can appear. Select the matching incident to check its evidence. <a href={withSite("/reports/?view=yesterday&date="+reportDay,siteId)}>Return to report</a></Notice>}
    {returnFilter&&siteId&&<a className="ow-btn quiet small" href={withSite("/notifications/?filter="+returnFilter,siteId)}>Return to alerts</a>}
    {missing&&!error&&<Notice>The requested item was not found for this site {scope?"in this unresolved list":reportDay?"on this report date":"in the last 30 days"}. Choose another incident from the list.</Notice>}
    {error&&<Notice tone="bad">{error} <button type="button" className="ow-btn quiet small" onClick={()=>location.reload()}>Retry incident review</button> <a href={freshView("/incidents/")}>Open incident list</a></Notice>}
    {note&&<Notice>{note}</Notice>}
    <CustomerTicketStatus key={siteId} siteId={siteId}/>
    {rows===null?<Loading label="Checking recent incidents"/>:rows.length===0&&error?<Empty title="Security information is unavailable.">Check monitoring coverage and try again.</Empty> :rows.length===0&&!moment?<Empty title={scope?"No matching unresolved incidents in the last 90 days.":"No incidents listed in the "+periodLabel+"."} action={<a className="ow-btn quiet small" href={withSite("/site-health/",siteId)}>Check monitoring coverage</a>}>Check monitoring coverage before treating this as a complete security picture.</Empty>:<>
      {lead&&<Lead tone={lead.tone} title={lead.title} body={lead.body}/>}
      <section className={styles.layout}>
        <div className={styles.queue}>
          <div className="ow-sec-head"><div><h2>Needs review<em>{reviewCount}</em></h2><p>{[checkingCount?checkingCount+" awaiting review":null,closed.length+" closed"].filter(Boolean).join(" · ")} · {periodLabel}</p></div></div>
          {ordered.length?<div className={styles.list}>{ordered.map(r=>item(r,false))}</div>:<p className="ow-muted" style={{padding:"10px 0"}}>Nothing waiting for you.</p>}
          {closed.length>0&&<div className={styles.closedWrap}>
            <button type="button" className={styles.closedToggle} aria-expanded={closedOpen} onClick={()=>setShowClosed(!closedOpen)}>
              {closedOpen?"Hide":"Show"} {closed.length} alert{closed.length===1?"":"s"} in closed history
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
            <div><dt>{Number.isFinite(Date.parse(selected.started_at))?"Started":"Start time unknown"}</dt><dd>{incidentTime(selected,tz)}</dd></div>
            <div><dt>Duration</dt><dd>{duration(Number.isFinite(Date.parse(selected.started_at))?selected.duration_seconds:null)}</dd></div>
          </dl>
          <p className={styles.summary}>{isClosed(selected)?closedText(selected):summaryText(selected)}</p>
          <ReviewBlock review={review} views={views} loadView={loadView} tz={tz}/>

          <section className={styles.block} aria-label="Supporting evidence">
            <h3>Supporting evidence</h3>
            <IncidentMedia key={siteId+":"+selected.id} site={siteId} id={selected.id} camera={selected.camera_id} tz={tz} stills={evidence.stills||[]}/>
          </section>

          {actionable&&<section className={styles.block} aria-label="Management action">
            <h3>Management action</h3>
            <p>Review the site, time and evidence before recording an outcome. Acknowledgment records review. Resolve only after confirming the outcome.</p>
            {canManage?<div className={styles.buttons}>
              {canAcknowledge&&<button type="button" className="ow-btn small" disabled={!!busy} aria-busy={busy==="wl_acknowledge_operations_incident"} onClick={()=>act("wl_acknowledge_operations_incident")}>Acknowledge</button>}
              <button type="button" className={"ow-btn small"+(canAcknowledge?" quiet":"")} disabled={!!busy} aria-busy={busy==="wl_resolve_operations_incident"} onClick={()=>act("wl_resolve_operations_incident")}>Resolve</button>
              <button type="button" className="ow-btn small danger" disabled={!!busy} aria-busy={busy==="wl_dismiss_operations_incident"} onClick={()=>{const why=window.prompt("Why are you dismissing this incident?");if(why!==null)act("wl_dismiss_operations_incident",why)}}>Dismiss</button>
            </div>:<p className="ow-muted" style={{marginTop:6}}>Owner or Admin access is required to update the incident.</p>}
          </section>}

          <details className="ow-details" style={{marginTop:20}}>
            <summary>Incident lifecycle{lifecycle.length?" · "+lifecycle.length+" step"+(lifecycle.length===1?"":"s"):""}</summary>
            <div>{lifecycle.length?<div className="ow-rows">{lifecycle.map((x,i)=><div className="ow-row compact" key={String(x.event)+"-"+String(x.at)+"-"+i}><i className="ow-row-tick info" aria-hidden="true"/><div className="ow-row-main"><h3>{human(x.event)}</h3><div className="ow-row-meta"><span>{when(x.at,tz)}</span></div></div></div>)}</div>:<p className="ow-muted">No additional lifecycle steps are recorded for this incident yet.</p>}</div>
          </details>

          <div className={styles.foot}>
            <a className="ow-btn quiet small" href={withSite("/ai/?prompt="+encodeURIComponent("Explain this incident: "+incidentTitle(selected.incident_type)+" at "+(selected.camera||"this site")+". Tell me what matters and what action is appropriate."),siteId)}>Ask WatchLog</a>
            <a href={withSite("/incidents/evidence/",siteId)}>Browse site evidence</a>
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
