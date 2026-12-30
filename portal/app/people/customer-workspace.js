"use client";
import {approvedHours} from "./approved-hours.mjs";
import {sameSite,scopedRows,siteChoices} from "../owner/site-response.mjs";
// People module (migration 0211): identifying people, attendance, headcount, productivity.
// Owners and admins only. Faces are matched by WatchLog's own people worker against this tenant's
// enrolled people; nobody is named without recorded consent, and everyone else is "Visitor".
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {invalidCalendarLink,freshView,rememberSite,selectedSiteId} from "../site-context";
import {OwnerPage,SiteSelect,Lead,Section,Row,Status,Empty,Loading,Notice,Summary,Bars} from "../owner/ui";
import {fileToJpegB64} from "../../lib/face-photo";
import {siteDateTime,calendarDate,clock12} from "../time";

const TABS=[["people","People"],["today","Staff observed"],["productivity","Presence history"],["checks","Check names"]];
const LEVELS=[["looser","Looser"],["standard","Standard"],["stricter","Stricter"],["strictest","Strictest"]];

export function localDate(timeZone,offsetDays=0){
  const d=new Date(Date.now()+offsetDays*86400000);
  try{return new Intl.DateTimeFormat("en-CA",{timeZone:timeZone||"Asia/Karachi",year:"numeric",month:"2-digit",day:"2-digit"}).format(d)}
  catch{return d.toISOString().slice(0,10)}
}
export function minutesLabel(m){
  const n=Math.max(0,Math.round(Number(m)||0));if(!n)return"—";
  const h=Math.floor(n/60),r=n%60;return h?(r?h+" h "+r+" min":h+" h"):r+" min";
}
export function attendanceNote(p){
  if(!p.present)return"Not seen";
  return "Recognised";
}
export function nextLevel(current,direction){
  const order=["looser","standard","stricter","strictest"],i=Math.max(0,order.indexOf(current||"standard"));
  return order[Math.max(0,Math.min(order.length-1,i+(direction==="stricter"?1:-1)))];
}
// Text for the sign at each entrance (the plan: signage text supplied to the tenant).
export const SIGN_TEXT="This site uses CCTV with staff recognition. Our cameras recognise members of staff who have agreed to it, to record when they are recognised, not to establish attendance. Visitors who are not enrolled with consent are not identified. Please ask at reception if you have any questions.";
export function monthLine(p,att){
  if(p?.days_present_month==null||att?.month_working_days==null)return"—";
  return p.days_present_month+" of "+att.month_working_days+(Number(att.month_working_days)===1?" day":" days");
}
// Self-enrolment (0215): the link staff open, and the WhatsApp message that carries it.
export function joinUrl(token,origin){return (origin||"")+"/join/?t="+token}
export function whatsappHref(url,company){
  return "https://wa.me/?text="+encodeURIComponent("Please add your details and photos to "+(company||"our")+" staff list: "+url);
}
export function waitingLine(p){
  const n=Number(p.photos||0),ok=Number(p.photos_enrolled||0),checking=Number(p.photos_checking||0);
  const photos=checking?(n+(n===1?" photo":" photos")+", being checked"):ok?(ok+" of "+n+(n===1?" photo shows":" photos show")+" a clear face"):"No photo shows a clear face — ask for others";
  return [p.role==="staff"?"Staff":"Regular visitor",p.employee_ref?("ID "+p.employee_ref):null,p.phone||null,photos].filter(Boolean).join(" · ");
}
export function photoProblem(p){
  const n=Number(p.photos_problem||0);if(!n)return null;
  return n===1?"1 photo had no clear single face — add another":n+" photos had no clear single face — add others";
}

// Accuracy (0213): what the owner's checks say, in owner words.
export function accuracyLead(a){
  if(!a)return null;
  const n=Number(a.names_checked||0),w=Number(a.names_wrong||0);
  if(a.gate==="failed")return{tone:"bad",title:"Some names were wrong",
    body:w+" of "+n+" names you checked "+(w===1?"was":"were")+" wrong. Make recognition stricter so WatchLog names someone only when it is surer."};
  if(a.gate==="passed")return{tone:"ok",title:"Recognition is reliable at this site",
    body:n+" names checked in the last "+a.days+" days, "+(w?w+" wrong.":"none wrong.")};
  const need=Number(a.names_needed??200);
  return{tone:"unknown",title:"Check a few names each day",
    body:(n?n+(n===1?" name":" names")+" checked so far. ":"")+"After "+(need>=200?"200":need+" more")+" checked names WatchLog can tell you how reliable recognition is here."};
}
export function suggestionText(a){
  if(!a)return null;
  if(a.suggest==="stricter")return"Suggested: make recognition stricter.";
  if(a.suggest==="more_photos")return a.staff_missed+" of "+a.visitors_checked+" visitors you checked were your staff. Add more photos of them, from different angles and in different light.";
  if(a.suggest==="looser")return"Almost every unsure sighting was right. Recognition can be a little looser, so fewer need your check.";
  return null;
}
// The face outline on a camera view: face box [x,y,w,h] in pixels of the view, as percentages.
export function faceBoxStyle(box,size){
  if(!Array.isArray(box)||box.length!==4||!size||!size[0]||!size[1])return null;
  const pct=(v,d)=>Math.max(0,Math.min(100,v/d*100)).toFixed(2)+"%";
  return{left:pct(box[0],size[0]),top:pct(box[1],size[1]),width:pct(box[2],size[0]),height:pct(box[3],size[1])};
}
function FaceView({view}){
  const[size,setSize]=useState(null);
  if(!view||view==="loading")return <span className="ow-muted">Loading camera view…</span>;
  if(view==="none")return <span className="ow-muted">This camera view is no longer available.</span>;
  const box=faceBoxStyle(view.box,size);
  return <span style={{position:"relative",display:"inline-block",width:"100%",maxWidth:360}}>
    <img width={640} height={360} src={view.src} alt="Camera view of this sighting" style={{width:"100%",display:"block",borderRadius:6}} onLoad={e=>setSize([e.currentTarget.naturalWidth,e.currentTarget.naturalHeight])}/>
    {box&&<span aria-hidden="true" style={{position:"absolute",...box,border:"2px solid #f5b400",borderRadius:4,boxShadow:"0 0 0 1px rgba(0,0,0,.4)"}}/>}
  </span>;
}

function CheckList({title,note,rows,render,first,ctx}){
  const{views,showView,checkSighting,others,busy,canManage,tz}=ctx;
  if(!rows?.length)return null;
  return <Section first={first} title={title} count={rows.length} note={note}>
    <div className="ow-rows">{rows.map(s=><div key={s.id} style={{display:"grid",gap:8}}>
      <Row tone={s.status==="visitor"?"unknown":"warn"} title={s.status==="visitor"?"Visitor":(s.status==="possible"?"Possibly ":"")+(s.person||"someone on your list")}
        body={(s.camera||"Camera")+" · "+new Date(s.seen_at).toLocaleTimeString("en-PK",{timeZone:tz,hour:"numeric",minute:"2-digit"})
          +(s.basis==="body"&&s.anchor_seen_at?" · no clear face; looks like when recognised by face"+(s.anchor_camera?" at "+s.anchor_camera:"")+", "+new Date(s.anchor_seen_at).toLocaleTimeString("en-PK",{timeZone:tz,hour:"numeric",minute:"2-digit"}):"")}
        action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          {s.has_view&&!views[s.id]&&<button type="button" className="ow-btn quiet small" onClick={()=>showView(s)}>Show camera view</button>}
          {render(s)}
          <select aria-label="It is someone else on the list" value="" disabled={busy==="s:"+s.id} onChange={e=>{if(e.target.value)checkSighting(s,e.target.value)}}>
            <option value="">{s.status==="visitor"?"It is…":"Someone else…"}</option>
            {others.filter(p=>p.id!==s.person_id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></span>:null}/>
      {views[s.id]&&<FaceView view={views[s.id]}/>}
    </div>)}</div>
  </Section>;
}

export const MAX_PHOTOS=8;
export function photoCountLabel(n){return n?(n+(n===1?" photo chosen":" photos chosen")+(n<3?" — 3 to 5 work best":"")):"No photos chosen yet"}
// Face photos chosen in the Add a person form, with a preview of each.
function PhotoPicker({files,onChange,disabled}){
  const urls=useMemo(()=>files.map(f=>{try{return URL.createObjectURL(f)}catch{return""}}),[files]);
  useEffect(()=>()=>urls.forEach(u=>{try{URL.revokeObjectURL(u)}catch{}}),[urls]);
  return <div style={{display:"grid",gap:8}}>
    <span style={{fontSize:12.5,fontWeight:550}}>Face photos</span>
    <span className="ow-muted" style={{fontSize:13}}>Clear photos of the person's face: looking towards the camera, in good light, one person in each photo. A phone photo is fine. 3 to 5 photos from slightly different angles work best.</span>
    <div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
      <label className="ow-btn small" style={{cursor:disabled?"default":"pointer"}}>Choose face photos
        <input id="person-photos" type="file" accept="image/*" multiple hidden disabled={disabled}
          onChange={e=>{onChange([...files,...e.target.files].slice(0,MAX_PHOTOS));e.target.value=""}}/></label>
      <span className="ow-muted" style={{fontSize:13}}>{photoCountLabel(files.length)}</span>
    </div>
    {files.length>0&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{files.map((f,i)=><span key={i} style={{position:"relative",display:"inline-block"}}>
      <img width={72} height={72} src={urls[i]} alt={"Face photo "+(i+1)} style={{width:72,height:72,objectFit:"cover",borderRadius:8,display:"block"}}/>
      <button type="button" aria-label={"Remove photo "+(i+1)} disabled={disabled} onClick={()=>onChange(files.filter((_,j)=>j!==i))}
        style={{position:"absolute",top:2,right:2,width:22,height:22,borderRadius:11,border:0,background:"rgba(0,0,0,.6)",color:"#fff",cursor:"pointer",lineHeight:"22px",padding:0}}>×</button>
    </span>)}</div>}
  </div>;
}

function hourLabel12(h){const n=Number(h);return Number.isFinite(n)?((n%12||12)+(n<12?"am":"pm")):String(h)}
function DayBar({day,setDay,tz,id}){
  const today=localDate(tz),yday=localDate(tz,-1);
  return <div className="ow-filter" role="group" aria-label="Choose a day">
    <button type="button" className={"ow-pc-tab"+(day===today?" on":"")} aria-pressed={day===today} onClick={()=>setDay(today)}>Today</button>
    <button type="button" className={"ow-pc-tab"+(day===yday?" on":"")} aria-pressed={day===yday} onClick={()=>setDay(yday)}>Yesterday</button>
    <label className="ow-field">Day<input id={id} type="date" value={day} max={today} onChange={e=>e.target.value&&setDay(e.target.value)}/></label>
  </div>;
}
function RangeBar({range,setRange,period,setPeriod,tz}){
  const today=localDate(tz);
  const preset=n=>{setPeriod(n);setRange({from:localDate(tz,-(n-1)),to:today})};
  return <div className="ow-filter" role="group" aria-label="Choose a period">
    {[[1,"Today"],[7,"Last 7 days"],[30,"Last 30 days"]].map(([n,l])=><button key={n} type="button" className={"ow-pc-tab"+(period===n?" on":"")} aria-pressed={period===n} onClick={()=>preset(n)}>{l}</button>)}
    <label className="ow-field">From<input type="date" value={range.from} max={range.to||today} onChange={e=>{setPeriod(0);setRange(r=>({...r,from:e.target.value}))}}/></label>
    <label className="ow-field">To<input type="date" value={range.to} min={range.from} max={today} onChange={e=>{setPeriod(0);setRange(r=>({...r,to:e.target.value}))}}/></label>
  </div>;
}
// How much the cameras let WatchLog recognise, so missing names read as "faces not visible", not "absent".
function verifiedRecognition(rec,id){
  if(!sameSite(rec,id)||!scopedRows(rec.cameras,id)||!scopedRows(rec.people,id))return false;
  const count=x=>Number.isSafeInteger(x)&&x>=0;
  return ["views","faces_clear","faces_small","named","named_body","visitors","unsure"].every(k=>count(rec[k]))&&
    rec.named+rec.visitors+rec.unsure<=rec.faces_clear&&rec.cameras.every(c=>["views","faces_clear","faces_small","named","named_body"].every(k=>count(c[k]))&&c.named<=c.faces_clear);
}
function RecognitionPanel({rec,label}){
  if(!rec)return null;
  const n=v=>v.toLocaleString("en-PK");
  const cams=(rec.cameras||[]).filter(c=>Number(c.views)>0);
  const top=cams.filter(c=>Number(c.named)>0);
  return <Section title="What the cameras could see" note={label+" · repeated sightings can include the same person across several cameras"}>
    {rec.faces_clear>0?<p className="ow-pc-head">{n(rec.faces_clear)} clear face sightings · {n(rec.named)} face matches · {n(rec.visitors)} unidentified · {n(rec.unsure)} uncertain. A match is a suggestion until checked.</p>
      :<p role="status">{rec.views>0?"Images were saved, but no clear face sightings were recorded.":"No saved camera views for this period."} People counts are unavailable.</p>}
    {rec.faces_small>0&&<p className="ow-muted">{n(rec.faces_small)} additional sightings lacked enough detail for a face match.</p>}
    {Number(rec.named_body)>0&&<p className="ow-pc-head" style={{fontSize:14.5,marginTop:6}}>Where no face was clear, {n(rec.named_body)} more {Number(rec.named_body)===1?"sighting was":"sightings were"} named because the person looked the same as when recognised by face that day. Check them in Check names.</p>}
    {top.length>0&&top.length<cams.length&&<p className="ow-muted">Face matches came from {top.map(c=>c.camera).join(", ")}. Check the other views before drawing conclusions about activity.</p>}
    {cams.length>0&&<details className="ow-details" style={{marginTop:10}}><summary>By camera</summary><div className="ow-scroll-x"><table className="ow-table">
      <thead><tr><th>Camera</th><th>Faces clear enough</th><th>Named by face</th><th>Named without a clear face</th><th>Insufficient detail</th></tr></thead>
      <tbody>{cams.map((c,index)=><tr key={index}><td><b>{c.camera}</b></td><td>{n(c.faces_clear)}</td><td>{n(c.named)}</td><td>{n(c.named_body)}</td><td>{n(c.faces_small)}</td></tr>)}</tbody></table></div></details>}
  </Section>;
}

export default function CustomerPeople(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const requests=useRef({site:0,today:0,productivity:0,checks:0});
  const[siteId,setSiteId]=useState("");
  const[role,setRole]=useState(null);
  const[empty,setEmpty]=useState(false);
  const[cameras,setCameras]=useState([]);
  const[settings,setSettings]=useState(null);
  const[people,setPeople]=useState(null);
  const[tab,setTab]=useState("people");
  const[day,setDay]=useState("");
  const[attendance,setAttendance]=useState(null);
  const[headcount,setHeadcount]=useState(null);
  const[possible,setPossible]=useState([]);
  const[checks,setChecks]=useState(null);
  const[accuracy,setAccuracy]=useState(null);
  const[views,setViews]=useState({});
  const[area,setArea]=useState(null);
  const[invites,setInvites]=useState([]);
  const[inviteForm,setInviteForm]=useState({role:"staff",days:14});
  const[addOpen,setAddOpen]=useState(false);
  const[sentPhotos,setSentPhotos]=useState({});
  const[period,setPeriod]=useState(7);
  const[range,setRange]=useState({from:"",to:""});
  const[dayRec,setDayRec]=useState(null);
  const[rangeRec,setRangeRec]=useState(null);
  const[productivity,setProductivity]=useState(null);
  const[signage,setSignage]=useState(false);
  const EMPTY_FORM={name:"",role:"staff",ref:"",cams:[],consent:false,note:"",photos:[]};
  const[form,setForm]=useState(EMPTY_FORM);
  const[busy,setBusy]=useState("");
  const[error,setError]=useState("");
  const[note,setNote]=useState("");

  const site=useMemo(()=>sites.find(s=>String(s.id)===String(siteId))||null,[sites,siteId]);
  const tz=site?.timezone||"Asia/Karachi";
  const canManage=role==="owner"||role==="admin";
  const cameraName=useCallback(id=>cameras.find(c=>String(c.id)===String(id))?.name||"Camera",[cameras]);

  useEffect(()=>{(async()=>{
    const g=await requireTenant();if(!g)return;
    setEmail(g.session.user.email||"");
    const me=await supabase().rpc("wl_my_role");if(me.error||!me.data){setError("People access could not be checked.");return}
    setRole(String(me.data).toLowerCase());
    const r=await supabase().rpc("wl_sites");if(r.error){setError(say(r.error));return}
    if(!siteChoices(r.data)){setError("Sites could not be verified.");return}
    const list=r.data;setSites(list);if(!list.length&&!new URLSearchParams(location.search).get("site")){setEmpty(true);return}
    const want=new URLSearchParams(location.search).get("site")||selectedSiteId()||list[0]?.id||"";
    const explicitSites=new URLSearchParams(location.search).getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!list.some(s=>String(s.id)===String(want)))){setError("Requested site unavailable. Choose an assigned site.");return}
    if(new URLSearchParams(location.search).getAll("tab").length>1){setError("Choose a single People view.");return}
    if(invalidCalendarLink(new URLSearchParams(location.search))){setError("The requested People date is invalid or repeated.");return}
    setSiteId(list.some(s=>String(s.id)===String(want))?want:(list[0]?.id||""));
  })().catch(()=>setError("People could not be loaded."))},[]);

  const loadSite=useCallback(async id=>{
    if(!id||!canManage)return;
    const generation=++requests.current.site;setSentPhotos({});setViews({});setError("");setPeople(null);setSettings(null);setInvites([]);setCameras([]);
    const sb=supabase();
    const [st,pp,ctx]=await Promise.all([sb.rpc("wl_my_people_settings",{p_site_id:id}),sb.rpc("wl_my_people",{p_site_id:id}),sb.rpc("wl_ai_context",{p_site_id:id})]);
    if(generation!==requests.current.site)return;
    if(st.error||st.data?.site_id!==id||typeof st.data.enabled!=="boolean"||pp.error||!scopedRows(pp.data,id)||ctx.error||!sameSite(ctx.data,id)||
      !scopedRows(ctx.data?.cameras,id)||(ctx.data.site?.id&&ctx.data.site.id!==id)){
      setError("People and camera settings could not be verified for this site.");return
    }
    if(st.data.enabled){
      const iv=await sb.rpc("wl_my_people_invites",{p_site_id:id});
      if(generation!==requests.current.site)return;
      if(iv.error||!scopedRows(iv.data,id)){setError("People invitations could not be verified for this site.");return}
      setInvites(iv.data);
    }
    setSettings(st.data);setPeople(pp.data);
    setCameras(((ctx.data?.cameras)||[]).filter(c=>c.monitor!==false&&c.id).map(c=>({id:c.id,name:c.name||("Camera "+c.channel)})));
    return {settings:st.data,people:pp.data};
  },[canManage]);
  useEffect(()=>{if(siteId){rememberSite(siteId,site?.name||"");let q=null;try{q=new URLSearchParams(location.search)}catch{}
    const wantDay=q&&/^\d{4}-\d{2}-\d{2}$/.test(q.get("date")||"")?q.get("date"):null;if(q&&["today","productivity","checks","people"].includes(q.get("tab")))setTab(q.get("tab"));
    setDay(wantDay||localDate(tz));setRange({from:localDate(tz,-6),to:localDate(tz)});setPeriod(7);loadSite(siteId).catch(()=>setError("People settings could not be loaded."))}},[siteId,loadSite]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(()=>{
    if(!siteId||!day||!settings||!canManage)return;
    const url=new URL(location.href);url.searchParams.set("site",siteId);url.searchParams.set("tab",tab);url.searchParams.set("date",day);
    history.replaceState(history.state,"",url);
  },[siteId,day,tab,settings,canManage]);

  const loadToday=useCallback(async()=>{
    const ticket=++requests.current.today;
    setError("");setAttendance(null);setHeadcount(null);setPossible([]);setDayRec(null);
    try{
    if(!siteId||!day)return;
    const sb=supabase();
    const [a,h,s,r,calendar]=await Promise.all([sb.rpc("wl_my_attendance",{p_site_id:siteId,p_date:day}),sb.rpc("wl_my_headcount",{p_site_id:siteId,p_date:day}),
                                     sb.rpc("wl_my_face_sightings",{p_site_id:siteId,p_date:day,p_status:"possible"}),
                                     sb.rpc("wl_my_people_recognition",{p_site_id:siteId,p_from:day,p_to:day}),
                                     sb.rpc("wl_my_business_day_v2",{p_site_id:siteId,p_date:day}).then(v=>v,()=>null)]);
    if(ticket!==requests.current.today)return;
    if(!verifiedRecognition(r.data,siteId)||!scopedRows(h.data?.hours,siteId)||!h.data.hours.every(x=>Number.isInteger(x.hour)&&x.hour>=0&&x.hour<24&&Number.isSafeInteger(x.staff)&&x.staff>=0)||new Set(h.data.hours.map(x=>x.hour)).size!==h.data.hours.length||![a,h,r].every(v=>sameSite(v.data,siteId))||!scopedRows(s.data,siteId)||a.error||!scopedRows(a.data?.people,siteId)||a.data.date!==day||h.error||h.data?.date!==day||s.error||!Array.isArray(s.data)||r.error||r.data?.from!==day||r.data?.to!==day){setError("Observations could not be verified for the selected day.");return}
    setAttendance({...a.data,approvedHours:approvedHours(calendar?.error?null:calendar?.data,siteId,day)});setHeadcount(h.data||null);setPossible((s.data||[]).filter(x=>!x.confirmed));setDayRec(r.error?null:r.data);
    }catch{if(ticket===requests.current.today)setError("Could not load the selected period.")}
  },[siteId,day]);
  const loadProductivity=useCallback(async()=>{
    const ticket=++requests.current.productivity;
    setError("");setProductivity(null);setRangeRec(null);
    try{
    if(!siteId)return;
    const from=range.from||localDate(tz,-6),to=range.to||localDate(tz);
    if(from>to){setError("The start date is after the end date.");return}
    const sb=supabase();
    const [r,rec]=await Promise.all([sb.rpc("wl_my_people_productivity",{p_site_id:siteId,p_from:from,p_to:to}),
                                     sb.rpc("wl_my_people_recognition",{p_site_id:siteId,p_from:from,p_to:to})]);
    if(ticket!==requests.current.productivity)return;
    if(!sameSite(r.data,siteId)||!verifiedRecognition(rec.data,siteId)||r.error||!scopedRows(r.data?.people,siteId)||r.data.from!==from||r.data?.to!==to||rec.error||rec.data?.from!==from||rec.data?.to!==to){setError("Presence history could not be verified for these dates.");return}
    setProductivity(r.data);setRangeRec(rec.error?null:rec.data);
    }catch{if(ticket===requests.current.productivity)setError("Could not load the selected period.")}
  },[siteId,range.from,range.to,tz]);
  const loadChecks=useCallback(async()=>{
    const ticket=++requests.current.checks;
    setError("");setChecks(null);setAccuracy(null);setViews({});
    try{
    if(!siteId||!day)return;
    const sb=supabase();
    const [c,a]=await Promise.all([sb.rpc("wl_my_people_checks",{p_site_id:siteId,p_date:day}),sb.rpc("wl_my_people_accuracy",{p_site_id:siteId,p_days:30})]);
    if(ticket!==requests.current.checks)return;
    if(c.error||!sameSite(c.data,siteId)||c.data?.date!==day||["possible","names","visitors"].some(k=>!scopedRows(c.data[k],siteId))||c.data.body!=null&&!scopedRows(c.data.body,siteId)){setError("Sightings could not be verified for this day.");return}
    setChecks({possible:[],names:[],visitors:[],body:[],...(c.data||{})});setAccuracy(a.error||!sameSite(a.data,siteId)?null:a.data);
    }catch{if(ticket===requests.current.checks)setError("Could not load the selected period.")}
  },[siteId,day]);
  async function showView(s){
    const ticket=requests.current.checks;
    if(views[s.id])return;
    setViews(v=>({...v,[s.id]:"loading"}));
    const r=await supabase().rpc("wl_my_face_view",{p_sighting_id:s.id}).then(r=>r,()=>({error:true}));
    if(ticket!==requests.current.checks)return;
    if(r.error){setViews(v=>({...v,[s.id]:null}));setError("Image unavailable. Try Show again.");return}
    setViews(v=>({...v,[s.id]:r.data?.image_b64?{src:"data:"+(r.data.content_type||"image/jpeg")+";base64,"+r.data.image_b64,box:r.data.face_box}:"none"}));
  }
  async function checkSighting(s,personId){
    const ticket=requests.current.checks;
    setBusy("s:"+s.id);setError("");
    const r=await supabase().rpc("wl_confirm_face_sighting",{p_sighting_id:s.id,p_person_id:personId}).then(r=>r,()=>({error:{message:"Refresh and check the sighting before trying again."}}));
    setBusy("");if(ticket!==requests.current.checks)return;if(r.error){setError(say(r.error));return}
    setChecks(c=>c&&({...c,possible:c.possible.filter(x=>x.id!==s.id),names:c.names.filter(x=>x.id!==s.id),visitors:c.visitors.filter(x=>x.id!==s.id),body:(c.body||[]).filter(x=>x.id!==s.id)}));
    const a=await supabase().rpc("wl_my_people_accuracy",{p_site_id:siteId,p_days:30}).then(r=>r,()=>({error:true}));if(ticket===requests.current.checks)setAccuracy(!a.error&&sameSite(a.data,siteId)?a.data:null);
  }
  const setStrictness=level=>act("strict",()=>supabase().rpc("wl_set_people_strictness",{p_site_id:siteId,p_level:level}),
    "Recognition is now "+(LEVELS.find(l=>l[0]===level)?.[1]||level).toLowerCase()+" at this site.",confirmed=>confirmed.settings.strictness===level);
  useEffect(()=>{if(tab==="today"&&settings?.enabled)loadToday();return()=>{requests.current.today++}},[tab,loadToday,settings]);
  useEffect(()=>{if(tab==="checks"&&settings?.enabled)loadChecks();return()=>{requests.current.checks++}},[tab,loadChecks,settings]);
  useEffect(()=>{if(tab==="productivity"&&settings?.enabled)loadProductivity();return()=>{requests.current.productivity++}},[tab,loadProductivity,settings]);

  async function act(label,fn,done,verify){
    if(busy)return;
    setBusy(label);setError("");setNote("");
    try{const r=await fn();if(r?.error){setError(say(r.error));return}const confirmed=await loadSite(siteId);if(!confirmed||verify&&!verify(confirmed)){setError("The updated state could not be confirmed. Reload People and check before repeating this action.");return}if(done)setNote(done)}
    catch(e){setError(e.message||"That did not work.")}
    finally{setBusy("")}
  }
  const setModule=on=>act("module",()=>supabase().rpc("wl_set_people_module",{p_site_id:siteId,p_enabled:on,p_signage_confirmed:signage}),
    on?"People recognition is on for this site.":"People recognition is off for this site.",confirmed=>confirmed.settings.enabled===on);
  async function addPerson(e){
    e.preventDefault();
    if(!form.photos.length){setError("Add at least one clear photo of "+(form.name||"the person")+"'s face.");return}
    if(!form.consent){setError("Record the person's consent before adding them.");return}
    const name=form.name,photos=form.photos;let created=false,added=0,failed="";
    await act("add",async()=>{
      const r=await supabase().rpc("wl_add_person",{p_display_name:name,p_role:form.role,p_employee_ref:form.ref||null,
        p_site_ids:null,p_work_camera_ids:form.cams,p_consent:true,p_consent_note:form.note||null});
      if(r.error)return r;
      created=true;
      for(const f of photos){
        try{const b64=await fileToJpegB64(f);const u=await supabase().rpc("wl_add_person_photo",{p_person_id:r.data,p_image_b64:b64});
          if(u.error){failed=say(u.error);break}added++}
        catch(err){failed=err.message||"A photo could not be read.";break}
      }
      setForm(EMPTY_FORM);setAddOpen(false);
      return null;
    },null);
    if(!created)return;
    if(failed)setError(name+" was added with "+added+(added===1?" photo":" photos")+". "+failed+" Add the other photos from their row below.");
    else setNote(name+" added with "+added+(added===1?" photo":" photos")+". WatchLog checks each photo within a minute; "+name+" then shows as ready to be recognised.");
  }
  async function addPhotos(person,files){
    const list=[...(files||[])].slice(0,8);if(!list.length)return;
    await act("photos:"+person.id,async()=>{
      for(const f of list){const b64=await fileToJpegB64(f);const r=await supabase().rpc("wl_add_person_photo",{p_person_id:person.id,p_image_b64:b64});if(r.error)return r}
      return null;
    },list.length+(list.length===1?" photo":" photos")+" added for "+person.name+". WatchLog checks each one within a minute.");
  }
  const createInvite=()=>act("invite",()=>supabase().rpc("wl_create_people_invite",{p_site_id:siteId,p_role:inviteForm.role,p_days:Number(inviteForm.days),p_label:null}),
    "Invite link ready. Copy it or share it on WhatsApp below.");
  const revokeInvite=i=>{if(window.confirm("Close this link? Anyone who has not used it yet will need a new one."))act("revoke:"+i.id,()=>supabase().rpc("wl_revoke_people_invite",{p_invite_id:i.id}),"Link closed.")};
  async function copyInvite(i){const url=joinUrl(i.token,location.origin);try{await navigator.clipboard.writeText(url);setNote("Link copied.")}catch{setNote(url)}}
  async function showSent(p){
    if(sentPhotos[p.id])return;
    setSentPhotos(x=>({...x,[p.id]:"loading"}));
    const generation=requests.current.site;
    const r=await supabase().rpc("wl_my_person_photos",{p_person_id:p.id}).then(r=>r,()=>({error:true}));
    if(generation!==requests.current.site)return;
    if(r.error||!Array.isArray(r.data)){setSentPhotos(x=>({...x,[p.id]:null}));setError("Could not load submitted photos. Try Show photos again.");return}
    setSentPhotos(x=>({...x,[p.id]:!r.data.length?"none":r.data.map(f=>({id:f.id,status:f.status,src:"data:"+(f.content_type||"image/jpeg")+";base64,"+f.image_b64}))}));
  }
  const approve=p=>act("review:"+p.id,()=>supabase().rpc("wl_review_self_enrolment",{p_person_id:p.id,p_approve:true,p_work_camera_ids:null}),
    p.name+" approved. Review their photos and work area before relying on matches.",confirmed=>confirmed.people.some(x=>x.id===p.id&&x.enrol_status==="approved"&&x.active===true));
  const reject=p=>{if(window.confirm("Reject "+p.name+"? What they sent, photos included, is deleted."))act("review:"+p.id,()=>supabase().rpc("wl_review_self_enrolment",{p_person_id:p.id,p_approve:false,p_work_camera_ids:null}),p.name+" removed from the approval queue.",confirmed=>!confirmed.people.some(x=>x.id===p.id))};
  const saveArea=()=>act("area:"+area.id,()=>supabase().rpc("wl_update_person",{p_person_id:area.id,p_work_camera_ids:area.cams}),
    "Work area saved.").then(()=>setArea(null));
  async function copySign(){try{await navigator.clipboard.writeText(SIGN_TEXT);setNote("Sign text copied.")}catch{setNote("Select the text and copy it.")}}
  const signBlock=<div style={{display:"grid",gap:8}}>
    <blockquote className="ow-quote">{SIGN_TEXT}</blockquote>
    <div><button type="button" className="ow-btn quiet small" onClick={copySign}>Copy sign text</button></div></div>;
  const removePerson=p=>{if(window.confirm("Remove "+p.name+"? Their photos, face data and sightings are deleted."))act("remove:"+p.id,()=>supabase().rpc("wl_remove_person",{p_person_id:p.id}),p.name+" removed.")};

  const waiting=(people||[]).filter(p=>p.enrol_status==="pending");
  const listed=(people||[]).filter(p=>p.enrol_status!=="pending");
  const others=listed.filter(p=>Number(p.templates)>0||p.role==="staff");
  const ctx={views,showView,checkSighting,others,busy,canManage,tz};
  const enabled=Boolean(settings?.enabled);
  const staff=listed.filter(p=>p.role==="staff");
  const ready=listed.filter(p=>Number(p.templates)>0).length;

  const approved=attendance?.approvedHours;
  const scheduled=Boolean(!approved&&attendance?.open&&attendance?.close);
  const rangeScheduled=productivity?.working_hours!=null;
  const summary=enabled&&people?<Summary items={[
    {value:String(listed.length),label:"People on the list"},
    {value:String(ready),label:"Ready to be recognised"},
    {value:staff.length&&headcount?.date===day&&headcount.is_today!==false&&headcount.staff_on_site_now!=null?String(headcount.staff_on_site_now):"—",label:"Staff observed recently",note:headcount&&headcount.is_today===false?"only shown for today":"recognised in the last hour"},
  ]}/>:null;

  return <OwnerPage active="People" email={email} siteId={siteId}
    kicker={["People",site?.name]} title={"People at "+(site?.name||"this site")}
    actions={<SiteSelect sites={sites} value={siteId} onChange={id=>{location.assign("/people/?site="+encodeURIComponent(id)+"&tab="+encodeURIComponent(tab))}}/>}
    summary={summary}>
    <nav className="ow-tabs" aria-label="People workspace"><a className="ow-tab" href={"/people/?site="+encodeURIComponent(siteId)+(day?"&date="+encodeURIComponent(day):"")}>Daily register</a><span className="ow-tab active">Camera observations and approved recognition</span></nav>
    <Notice>Camera observations are not validated attendance, hours worked or unique visitor records.</Notice>
    {error&&<Notice tone="bad">{error} <button type="button" className="ow-btn quiet small" onClick={()=>location.reload()}>Reload People</button> <a href={freshView("/people/?tab=today")}>Open today’s observations</a></Notice>}
    {note&&<Notice>{note}</Notice>}
    {role&&!canManage?<Notice>Only an owner or admin can see and manage people.</Notice>:empty?<Empty title="No assigned sites" action={<a href="/setup/">Open setup</a>}/>:!settings?error?null:<Loading label="Loading people"/>:!enabled?<>
      <Lead tone="unknown" title="Review staff observations and manage approved recognition"
        body="WatchLog recognises the people you add, from your cameras. You can review recorded staff observations and when people were recognised. People not recognised from the approved list remain unidentified."/>
      <Section first title="How it works">
        <ol style={{margin:0,paddingLeft:20,display:"grid",gap:6,maxWidth:640}}>
          <li>Put up the sign at each entrance and turn people recognition on below.</li>
          <li>Add each person: their name, 3 to 5 clear photos of their face, and their written consent.</li>
          <li>WatchLog recognises them on your cameras and shows recorded staff observations. People not recognised from the approved list remain unidentified.</li>
        </ol>
      </Section>
      <Section title="Turn on people recognition for this site">
        <div style={{display:"grid",gap:10,maxWidth:640}}>
          <p className="ow-muted" style={{margin:0}}>Before you turn it on, tell people at each entrance that WatchLog recognises staff (a sign at the door is enough). Only people who have given their written consent are added.</p>
          <p style={{margin:0,fontWeight:600}}>Text for the sign at each entrance</p>
          {signBlock}
          <label style={{display:"flex",gap:8,alignItems:"flex-start"}}><input id="people-signage" type="checkbox" checked={signage} onChange={e=>setSignage(e.target.checked)}/>
            <span>People are told at each entrance that WatchLog recognises staff.</span></label>
          <div><button type="button" className="ow-btn" disabled={!canManage||!signage||busy==="module"} aria-busy={busy==="module"} onClick={()=>setModule(true)}>Turn on</button></div>
        </div>
      </Section>
    </>:<>
      <div className="ow-tabs" role="tablist" aria-label="People views">{TABS.map(([k,l])=><button key={k} type="button" role="tab" aria-selected={tab===k} className="ow-tab" onClick={()=>setTab(k)}>{l}</button>)}</div>

      {tab==="people"&&<>
        {waiting.length>0&&<Section first title="Waiting for your approval" count={waiting.length} note="Sent by your staff through an invite link. Check the photos are really them, then approve or reject.">
          <div className="ow-rows">{waiting.map(p=><div key={p.id} style={{display:"grid",gap:8}}>
            <Row tone="warn" title={p.name} body={waitingLine(p)}
              meta={["Sent "+new Date(p.created_at).toLocaleString("en-PK",{timeZone:tz,day:"numeric",month:"short",hour:"numeric",minute:"2-digit"}),"Consent given on the link"]}
              action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
                {!sentPhotos[p.id]&&<button type="button" className="ow-btn quiet small" onClick={()=>showSent(p)}>Show photos</button>}
                <button type="button" className="ow-btn small" disabled={busy==="review:"+p.id} onClick={()=>approve(p)}>Approve</button>
                <button type="button" className="ow-btn quiet small danger" disabled={busy==="review:"+p.id} onClick={()=>reject(p)}>Reject</button></span>:null}/>
            {sentPhotos[p.id]==="loading"?<span className="ow-muted">Loading photos…</span>:sentPhotos[p.id]==="none"?<span className="ow-muted">The photos could not be loaded.</span>
              :Array.isArray(sentPhotos[p.id])&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{sentPhotos[p.id].map(f=><img width={72} height={72} key={f.id} src={f.src} alt={"Photo sent by "+p.name}
                title={f.status==="enrolled"?"Clear face":f.status==="pending"?"Being checked":"No clear single face"}
                style={{width:96,height:96,objectFit:"cover",borderRadius:8,outline:f.status==="enrolled"?"2px solid #1f9d55":f.status==="pending"?"none":"2px solid #d64545"}}/>)}</div>}
          </div>)}</div>
        </Section>}
        <Section first={!waiting.length} title="Invite your staff to add themselves" note="Send a link on WhatsApp or by email. Each person adds their name, face photos and consent on their phone; you approve them here.">
          <div style={{display:"grid",gap:10,maxWidth:640}}>
            <div className="ow-form-row ow-form-inline">
              <label className="ow-field">For<select id="invite-role" value={inviteForm.role} onChange={e=>setInviteForm({...inviteForm,role:e.target.value})}><option value="staff">Staff</option><option value="regular_visitor">Regular visitors</option></select></label>
              <label className="ow-field">Open for<select id="invite-days" value={inviteForm.days} onChange={e=>setInviteForm({...inviteForm,days:Number(e.target.value)})}><option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option></select></label>
              <button type="button" className="ow-btn" disabled={!canManage||busy==="invite"} aria-busy={busy==="invite"} onClick={createInvite}>Create invite link</button>
            </div>
            {invites.filter(i=>i.active).length>0&&<div className="ow-rows">{invites.filter(i=>i.active).map(i=><Row key={i.id} compact tone="ok"
              title={(i.role==="staff"?"Staff":"Regular visitors")+" link"}
              body={"Open until "+new Date(i.expires_at).toLocaleDateString("en-PK",{timeZone:tz,day:"numeric",month:"short"})+" · "+i.submitted+(Number(i.submitted)===1?" person sent":" people sent")+" their details"+(Number(i.waiting)?" · "+i.waiting+" waiting for you":"")}
              action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
                <button type="button" className="ow-btn small" onClick={()=>copyInvite(i)}>Copy link</button>
                <a className="ow-btn quiet small" href={whatsappHref(joinUrl(i.token,typeof location!=="undefined"?location.origin:""),site?.tenant_name||null)} target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>
                <button type="button" className="ow-btn quiet small danger" disabled={busy==="revoke:"+i.id} onClick={()=>revokeInvite(i)}>Close link</button></span>:null}/>)}</div>}
          </div>
        </Section>
        <Section title="Add a person" note="Name, face photos and their written consent. Staff and regular visitors."
          action={!addOpen&&listed.length>0?<button type="button" className="ow-btn quiet" disabled={!canManage} onClick={()=>setAddOpen(true)}>Add a person</button>:null}>
          {(addOpen||!listed.length)&&<form className="ow-form" onSubmit={addPerson}>
            <div className="ow-form-row">
              <label className="ow-field">Name<input id="person-name" required maxLength={80} autoComplete="off" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
              <label className="ow-field">Role<select id="person-role" value={form.role} onChange={e=>setForm({...form,role:e.target.value})}><option value="staff">Staff</option><option value="regular_visitor">Regular visitor</option></select></label>
              <label className="ow-field">Employee ID <small>optional</small><input id="person-ref" maxLength={40} autoComplete="off" value={form.ref} onChange={e=>setForm({...form,ref:e.target.value})}/></label>
            </div>
            {form.role==="staff"&&cameras.length>0&&<fieldset className="ow-fieldset"><legend>Work area <small>the cameras that show their desk, counter or workplace</small></legend>
              <div className="ow-checks">{cameras.map(c=><label key={c.id} className="ow-check"><input type="checkbox" checked={form.cams.includes(c.id)} onChange={e=>setForm({...form,cams:e.target.checked?[...form.cams,c.id]:form.cams.filter(x=>x!==c.id)})}/><span>{c.name}</span></label>)}</div></fieldset>}
            <PhotoPicker files={form.photos} disabled={!canManage||busy==="add"} onChange={photos=>setForm(f=>({...f,photos}))}/>
            <label className="ow-check"><input id="person-consent" type="checkbox" checked={form.consent} onChange={e=>setForm({...form,consent:e.target.checked})}/>
              <span>This person has given written consent to be recognised by WatchLog.</span></label>
            <label className="ow-field">Consent note <small>optional</small><input id="person-note" maxLength={300} placeholder="For example: signed form on file, 6 Nov" value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
            <div className="ow-form-actions"><button type="submit" className="ow-btn" disabled={!canManage||busy==="add"} aria-busy={busy==="add"}>{busy==="add"?"Adding…":"Add person"}</button>
              {listed.length>0&&<button type="button" className="ow-btn quiet" onClick={()=>setAddOpen(false)}>Cancel</button>}</div>
          </form>}
        </Section>
        <Section title="People on the list" count={listed.length||null} note="Each person needs at least one clear photo of their face before WatchLog can recognise them. Add more photos any time from their row; a person seen as a visitor can also be named on Check names.">
          {!listed.length?<Empty title="Nobody is on the list yet.">Add your staff above with 3 to 5 clear photos of each face.</Empty>
          :<div className="ow-rows">{listed.map(p=><Row key={p.id} tone={Number(p.templates)>0&&!(p.role==="staff"&&(!p.last_seen||Date.now()-new Date(p.last_seen).getTime()>7*864e5))?"ok":"warn"} title={p.name}
              body={[p.role==="staff"?"Staff":"Regular visitor",p.employee_ref?("ID "+p.employee_ref):null,
                     Number(p.templates)>0?"Ready to be recognised":"Needs a clear photo",photoProblem(p),
                     // 0223: on the list with photos, but no camera has recognised them for a week
                     Number(p.templates)>0&&p.role==="staff"&&(!p.last_seen||Date.now()-new Date(p.last_seen).getTime()>7*864e5)
                       ?"Not recognised in the last 7 days: add 2 or 3 photos taken by your cameras' entrance, in normal light":null].filter(Boolean).join(" · ")}
              meta={[p.photos+(Number(p.photos)===1?" photo":" photos"),p.last_seen?("Last recognised "+siteDateTime(p.last_seen,tz)):"Not recognised yet",
                     (p.work_camera_ids||[]).length?("Work area: "+p.work_camera_ids.map(cameraName).join(", ")):null].filter(Boolean)}
              action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
                <label className={Number(p.templates)>0?"ow-btn quiet small":"ow-btn small"} style={{cursor:"pointer"}}>{busy==="photos:"+p.id?"Adding…":"Add face photos"}<input type="file" accept="image/*" multiple hidden onChange={e=>{addPhotos(p,e.target.files);e.target.value=""}}/></label>
                {p.role==="staff"&&cameras.length>0&&<button type="button" className="ow-btn quiet small" onClick={()=>setArea(area?.id===p.id?null:{id:p.id,cams:[...(p.work_camera_ids||[])]})}>Work area</button>}
                <button type="button" className="ow-textbtn danger" disabled={busy==="remove:"+p.id} onClick={()=>removePerson(p)} aria-label={"Remove "+p.name}>Remove</button></span>:null}/>)}</div>}
          {area&&<fieldset style={{border:0,padding:"10px 0 0",margin:0,display:"grid",gap:8}}>
            <legend className="ow-muted" style={{fontSize:13}}>{"Work area for "+((people||[]).find(x=>x.id===area.id)?.name||"this person")+" — the cameras that show their desk, counter or workplace"}</legend>
            <div className="ow-checks">{cameras.map(c=><label key={c.id} className="ow-check"><input type="checkbox" checked={area.cams.includes(c.id)} onChange={e=>setArea({...area,cams:e.target.checked?[...area.cams,c.id]:area.cams.filter(x=>x!==c.id)})}/><span>{c.name}</span></label>)}</div>
            <div style={{display:"flex",gap:8}}><button type="button" className="ow-btn small" disabled={busy==="area:"+area.id} onClick={saveArea}>Save work area</button>
              <button type="button" className="ow-btn quiet small" onClick={()=>setArea(null)}>Cancel</button></div></fieldset>}
        </Section>
        <Section title="People recognition" note={site?.name}>
          <div className="ow-rows"><Row compact tone="ok" title="On for this site" body="Faces are matched only against your own list. People not recognised from the approved list remain unidentified."
            action={canManage?<button type="button" className="ow-btn quiet small" disabled={busy==="module"} onClick={()=>setModule(false)}>Turn off</button>:null}/></div>
          <div style={{marginTop:12,maxWidth:640}}><p style={{margin:"0 0 8px",fontWeight:600}}>Text for the sign at each entrance</p>{signBlock}</div>
        </Section>
      </>}

      {tab==="today"&&<>
        <DayBar day={day} setDay={setDay} tz={tz} id="people-day"/>
        {!attendance||attendance.date!==day?error?null:<Loading label="Loading staff observations"/>:<>
          {day===localDate(tz)&&!(attendance.people||[]).some(p=>p.present)&&dayRec?.last_named_day&&dayRec.last_named_day<day&&
            <Notice>Nobody has been recognised yet today. <button type="button" className="ow-link" onClick={()=>setDay(dayRec.last_named_day)}>Show {calendarDate(dayRec.last_named_day)}</button>, the last day someone was recognised.</Notice>}
          <Summary items={[
            {value:!staff.length?"No staff list":!dayRec?.named&&!dayRec?.named_body?"No matches":headcount?.staff_today==null?"Not available":String(headcount.staff_today),label:"Staff matches",note:"Distinct staff profiles"},
            {value:dayRec?.faces_clear?dayRec.visitors.toLocaleString("en-PK"):"Unavailable",label:"Unidentified sightings",note:"Repeated views can count again"},
            {value:approved||(scheduled?clock12(attendance.open)+"–"+clock12(attendance.close):"Unconfirmed"),label:"Working hours"},
          ]}/>
          <Section title="Review this day" note="Camera sightings cannot establish entry, exit, shift attendance or time on site. Compare the same date with records entered by your team.">
            {!scheduled&&<p role="status">{approved?"Site hours shown. Check the register for shift attendance.":"Operating hours are unconfirmed. Shift and after-hours results are unavailable."}</p>}
            <nav className="ow-next" aria-label="People follow-up">
              <a href={"/people/?site="+encodeURIComponent(siteId)+"&date="+day+"#recorded-visits"}>Compare recorded visits</a>
              <a href={"/reports/?view=yesterday&site="+encodeURIComponent(siteId)+"&date="+day}>Open report for {day}</a>
              {!scheduled&&<a href={"/settings/?site="+encodeURIComponent(siteId)+"&date="+day+"#operating-calendar"}>Review working hours</a>}
              <button type="button" className="ow-btn quiet small" onClick={loadToday}>Refresh observations</button>
            </nav>
          </Section>
          <RecognitionPanel rec={dayRec} label={calendarDate(day)}/>
          {possible.length>0&&<Section first title="Is this right?" count={possible.length} note="WatchLog was not sure who these were.">
            <div className="ow-rows"><Row compact tone="warn" title={possible.length+(possible.length===1?" sighting needs":" sightings need")+" your check"}
              body="See each camera view and confirm or correct. WatchLog learns the face."
              action={<button type="button" className="ow-btn small" onClick={()=>setTab("checks")}>Check names</button>}/></div>
          </Section>}
          <Section first={!possible.length} title={"Staff observations · "+calendarDate(day)} note={approved?"Site time · "+approved:!scheduled?"Site time · operating calendar unconfirmed":(attendance.working_day?"Working day":"Not a working day")+" · site time · from the moments WatchLog recognised each face"}>
            {!(attendance.people||[]).length?<Empty title="No staff on the list yet."><button type="button" className="ow-btn quiet" onClick={()=>setTab("people")}>Open employee list</button></Empty>
            :<div className="ow-scroll-x" role="region" aria-label="Staff observations" tabIndex={0}><table className="ow-table">
              <thead><tr><th>Name</th><th>First recognised</th><th>Last recognised</th><th>First-to-last sighting span</th><th>After closing</th><th>Times recognised</th><th>Days recognised this month</th><th>Status</th></tr></thead>
              <tbody>{attendance.people.map(p=>{const rp=(dayRec?.people||[]).find(x=>x.person_id===p.person_id);return <tr key={p.person_id}><td><b>{p.name}</b></td>
                <td>{p.arrived?clock12(p.arrived):"—"}</td><td>{p.left&&p.left!==p.arrived?clock12(p.left):p.arrived?"same moment":"—"}</td>
                <td>{!p.present?"—":Number(p.minutes_on_site)>0?minutesLabel(p.minutes_on_site):"seen once"}</td>
                <td>{scheduled&&p.present&&Number(p.minutes_after_close)>0?minutesLabel(p.minutes_after_close):"—"}</td>
                <td>{p.times??rp?.times??(p.present?"—":0)}</td><td>{scheduled?monthLine(p,attendance):"—"}</td>
                <td>{scheduled&&p.late_stay?<Status tone="warn">{attendance.working_day?"Seen after closing":"Non-working day"}</Status>:<Status tone={p.present?"ok":"unknown"}>{p.present?"Recognised":"Not recognised"}</Status>}</td></tr>})}</tbody></table></div>}
            <p className="ow-muted" style={{fontSize:12.5,marginTop:10,maxWidth:"72ch"}}>A missing match does not prove absence. The first and last sightings do not establish continuous presence.</p>
          </Section>
          <Section title="Staff matches by hour" note="Site time. A profile can appear in several hours. Missing hours have no recorded sightings.">
            {staff.length&&headcount.hours.some(h=>h.staff>0)?<Bars height={120} question="Matched staff profiles each hour" series={headcount.hours.map(h=>({label:hourLabel12(h.hour),value:h.staff,title:h.staff+" staff matches"}))}/>
            :<Empty title="No hourly staff matches to display."/>}
          </Section>
        </>}
      </>}

      {tab==="productivity"&&<>
        <RangeBar range={range} setRange={setRange} period={period} setPeriod={setPeriod} tz={tz}/>
        {!productivity?error?null:<Loading label="Loading presence history"/>:<>
        <Summary items={[
          {value:String((productivity.people||[]).filter(p=>Number(p.days_present)>0).length)+" of "+(productivity.people||[]).length,label:"Staff recognised"},
          {value:rangeScheduled?String(productivity.working_days):"Unconfirmed",label:"Working days"},
          rangeRec?{value:rangeRec.faces_clear?rangeRec.named.toLocaleString("en-PK"):"Unavailable",label:"Face matches"}:null,
        ].filter(Boolean)}/>
        <Section first title={"Staff · "+calendarDate(productivity.from)+" – "+calendarDate(productivity.to)} note={!rangeScheduled?"Shift comparisons unavailable for this range. Open Staff observed to check each day.":productivity.working_days+" working days · site time · built only from the moments WatchLog recognised a face"}>
          {!(productivity.people||[]).length?<Empty title="No staff on the list yet."/>
          :<div className="ow-scroll-x" role="region" aria-label="Presence history" tabIndex={0}><table className="ow-table">
            <thead><tr><th>Name</th><th>Days recognised</th><th>First-to-last sighting span</th><th>Span during working hours</th><th>Span outside working hours</th><th>Days seen outside hours</th><th>Times recognised</th><th>Last recognised</th></tr></thead>
            <tbody>{productivity.people.map(p=>{const rp=(rangeRec?.people||[]).find(x=>x.person_id===p.person_id);
              const times=p.sightings??rp?.times;const first=p.first_seen??rp?.first_seen,last=p.last_seen??rp?.last_seen;
              const mins=p.minutes_on_site??Math.round(Number(p.hours_on_site||0)*60);
              return <tr key={p.person_id}><td><b>{p.name}</b></td><td>{p.days_present}{rangeScheduled?" of "+productivity.working_days:""}</td>
              <td>{Number(p.days_present)>0?(Number(mins)>0?minutesLabel(mins):"seen once"):"—"}</td>
              <td>{rangeScheduled&&p.minutes_in_hours!=null?(Number(p.minutes_in_hours)>0?minutesLabel(p.minutes_in_hours):"—"):"—"}</td>
              <td>{rangeScheduled&&Number(p.after_hours_minutes)>0?minutesLabel(p.after_hours_minutes):"—"}</td>
              <td>{!rangeScheduled?"—":Number(p.late_stays)>0?<Status tone="warn">{p.late_stays+(p.late_stays===1?" day":" days")+(p.latest_stay?" · latest "+siteDateTime(p.latest_stay,tz):"")}</Status>:"None"}</td>
              <td>{times??"—"}</td><td>{last?siteDateTime(last,tz):"—"}</td></tr>})}</tbody></table></div>}
          <p className="ow-muted" style={{fontSize:12.5,marginTop:10,maxWidth:"72ch"}}>The first-to-last sighting span is not continuous presence or hours worked. Being seen outside working hours does not establish that someone stayed continuously.</p>
        </Section>
        <RecognitionPanel rec={rangeRec} label={calendarDate(productivity.from)+" – "+calendarDate(productivity.to)}/>
        </>}
      </>}

      {tab==="checks"&&<>
        <DayBar day={day} setDay={setDay} tz={tz} id="checks-day"/>
        {accuracy&&(()=>{const lead=accuracyLead(accuracy);return <Lead tone={lead.tone} title={lead.title} body={lead.body}/>})()}
        {accuracy&&<Summary items={[
          {value:String(accuracy.names_checked??0),label:"Names checked",note:"last "+accuracy.days+" days"},
          {value:String(accuracy.names_wrong??0),label:"Wrong names"},
          {value:String(accuracy.staff_missed??0),label:"Staff counted as visitors"},
          ...(Number(accuracy.body_checked)>0?[{value:Math.round(Number(accuracy.body_right_rate||0)*100)+"%",label:"Names without a clear face right",note:accuracy.body_checked+" checked"}]:[]),
        ]}/>}
        {!checks?error?null:<Loading label="Loading sightings to check"/>:<>
          {!checks.possible.length&&!checks.names.length&&!checks.visitors.length&&!checks.body?.length&&<Empty title="Nothing to check for this day."/>}
          <CheckList ctx={ctx} first title="Is this right?" note="WatchLog was not sure. Confirm or correct, and it learns the face." rows={checks.possible}
            render={s=><><button type="button" className="ow-btn small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,s.person_id)}>{"Yes, "+(s.person||"them")}</button>
              <button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Not on my list</button></>}/>
          <CheckList ctx={ctx} title="Named without a clear face" note="No clear face here. WatchLog named the person because they looked the same as someone it recognised by face that day, and unlike anyone seen elsewhere at that moment. Tell it when a name is wrong." rows={checks.body}
            render={s=><><button type="button" className="ow-btn small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,s.person_id)}>Right</button>
              <button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Not on my list</button></>}/>
          <CheckList ctx={ctx} title="Check these names" note="A few of this day's named sightings. Tell WatchLog when a name is wrong." rows={checks.names}
            render={s=><><button type="button" className="ow-btn small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,s.person_id)}>Right</button>
              <button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Not on my list</button></>}/>
          <CheckList ctx={ctx} title="Review unidentified sightings" note="These are camera suggestions. A sighting does not register a visit. Check whether the person is on the approved list." rows={checks.visitors}
            render={s=><button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Not on my list</button>}/>
        </>}
        <Section title="How sure WatchLog must be before naming someone" note={site?.name}>
          <div style={{display:"grid",gap:10,maxWidth:640}}>
            <label>Recognition<select id="people-strictness" value={settings?.strictness||"standard"} disabled={!canManage||busy==="strict"} onChange={e=>setStrictness(e.target.value)}>
              {LEVELS.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
            <p className="ow-muted" style={{margin:0}}>Stricter names fewer people but is wrong less often. Looser names more people and asks you to check fewer.</p>
            {suggestionText(accuracy)&&<Notice tone={accuracy?.suggest==="stricter"?"bad":undefined}>{suggestionText(accuracy)}
              {(accuracy.suggest==="stricter"||accuracy.suggest==="looser")&&canManage&&<> <button type="button" className="ow-btn small" disabled={busy==="strict"}
                onClick={()=>setStrictness(nextLevel(settings?.strictness,accuracy.suggest))}>{accuracy.suggest==="stricter"?"Make it stricter":"Make it looser"}</button></>}</Notice>}
          </div>
        </Section>
      </>}
    </>}
  </OwnerPage>;
}
