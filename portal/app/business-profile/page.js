"use client";
import {useEffect,useState,useRef} from "react";
import {supabase} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {selectedSiteId,rememberSite,withSite} from "../site-context";
import {OwnerPage,Notice,Loading} from "../owner/ui";
import s from "./discovery.module.css";

const TYPES=[["office","Office"],["school","School / education"],["restaurant","Restaurant"],["retail","Retail"],["factory","Factory"],["warehouse","Warehouse / logistics"],["clinic","Clinic"],["dark_store","Dark store"],["security_company","Security company"],["site_association","Site association"],["other","Other"]];
const DAYS=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const FIELDS=[
 ["services","Your business","What does this location do, and who does it serve?"],
 ["priorities","Management priorities","What are the two or three questions you want WatchLog to help answer?"],
 ["layout","Important areas","Which areas of this location matter most to you?"],
 ["people","Staff operations","Which staffing patterns or team routines are important to understand?"],
 ["visitors","Customers and visitors","What would you like to understand about customer or visitor activity?"],
 ["safety","Safety and security","Which situations or areas should receive special attention?"],
 ["reporting","Reports","What information would make your daily and monthly reports useful?"],
 ["integrations","Business systems","Which existing business systems, such as attendance or POS, would you like to connect?"],
 ["success","Success criteria","How will you know that WatchLog is helping your business?"]
];
const PRIORITIES={dark_store:"Which packing and dispatch observations and authorized reconciliation matter?",security_company:"Which guard-post coverage and observable equipment requirements matter?",site_association:"Which common-area conditions and service exceptions matter?",office:"Which office routines, attendance patterns or access concerns matter most?",school:"Which school operations, arrival patterns or staff attendance concerns matter most?",restaurant:"Which customer, table and service patterns would help you manage this restaurant?",retail:"Which customer traffic, shop-floor and service patterns matter most?",factory:"Which production-area routines, staffing patterns or safety concerns matter most?",warehouse:"Which loading, storage, dispatch or access patterns matter most?",clinic:"Which reception, waiting-area and operating patterns matter most?"};
const TOPICS={
 dark_store:{layout:"Which packing, dispatch, receiving and handover zones are authorized?",integrations:"Which authorized inventory or order systems should be connected? Do not enter credentials."},
 security_company:{layout:"Which guard posts and equipment areas have approved camera coverage?",people:"Which post coverage schedules and observable equipment requirements should be reviewed? Do not provide individual identities.",safety:"Which visible exceptions require human review?"},
 site_association:{layout:"Which common areas and collection points have written monitoring permission?",safety:"Which common-area incidents and coverage gaps should be escalated?"},
 office:{layout:"Which reception, workplace, meeting or shared areas should your reports help you understand?",people:"Which staff-presence or working-day patterns are useful, without providing names?",integrations:"Do you have an attendance or HR system you would like to connect?"},
 school:{layout:"Which gates, classrooms and shared facilities should your reports cover?",people:"What teacher-presence or staff attendance information matters? Please do not provide student identities.",reporting:"Which arrival, dismissal, facility or safety summaries should appear in your school report?",integrations:"Is there an authorized staff attendance register you want to connect?"},
 restaurant:{layout:"Describe your dining areas, tables, kitchen and service counter.",people:"Which service-team routines or handoff patterns would be helpful to understand?",visitors:"Which dining demand, seating and service patterns would help you manage the restaurant?",integrations:"Do you use a POS system? Describe the information you want to connect, without credentials."},
 retail:{layout:"Which entrances, sales areas, product zones and checkout areas matter?",visitors:"Which trading hours, visitor traffic and checkout demand would help you make decisions?",integrations:"Do you use a POS or inventory system you want to connect?"},
 factory:{layout:"Which production, assembly, packing, materials and dispatch areas matter?",people:"Describe the shift patterns, scheduled breaks and team routines you want to understand.",safety:"Which production zones or recurring safety concerns should be reviewed?",integrations:"Do you use a machinery monitoring, MES or ERP system?"},
 warehouse:{layout:"Which gates, receiving areas, loading docks and dispatch zones matter?",visitors:"Which vehicle entry, exit, dock dwell and receiving patterns are most useful?",integrations:"Do you use a warehouse, dispatch or weighbridge system?"},
 clinic:{layout:"Which reception and public waiting areas matter? Do not include patient information.",people:"Which general staff and reception routines matter? Do not include identities or medical information.",visitors:"Which aggregate reception patterns would help you manage this location? Do not include patient details."}
};
const guided=(industry,field)=>field[0]==="priorities"?PRIORITIES[industry]||field[2]:TOPICS[industry]?.[field[0]]||field[2];
const OPTIONS={
 services:["Manufacturing","Assembly and packing","Warehouse storage","Loading and dispatch"],
 priorities:["Compare entrance and exit activity","Review missed camera coverage","Check visitor registration","Review vehicle movement"],
 layout:["Staff entrance","Visitor reception","Vehicle gate","Parking area","Production floor","Loading bay","Warehouse aisles"],
 people:["Day shift","Night shift","Rotating shifts","Scheduled breaks","Overnight handover"],
 visitors:["Visitor arrivals and departures","Contractors","Recruitment visits","Delivery vehicles","Parking activity"],
 safety:["Restricted areas","After-hours access","Review coverage gaps"],
 reporting:["Show unavailable periods","Summarise gate activity","Flag items for follow-up","Compare with the visit register"],
 integrations:["Manual register","Attendance system","Gate log","Warehouse records"],
 success:["Compare against a manual count","Review missed events","Confirm corrections with a supervisor"]
};
function ProfileChoices({topic,answer,onChange,disabled}){
 const lines=answer.split("\n");
 return <fieldset style={{border:0,padding:0,margin:"12px 0",minWidth:0}}>
  <legend>Choose what applies or write your own answer</legend>
  <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBlock:10}}>
   {OPTIONS[topic].map(label=>{
     const selected=lines.includes(label);
     const next=selected?lines.filter(l=>l!==label).join("\n"):[answer,label].filter(Boolean).join("\n");
     return <button type="button" key={label} className={selected?"ow-btn":"ow-btn quiet"} style={{whiteSpace:"normal",minHeight:44}} aria-pressed={selected} disabled={disabled||next.length>1800} onClick={()=>onChange(next)}>{label}</button>
   })}
  </div>
  <small>Suggestions only. Edit the answer below before saving. These choices do not turn on monitoring or change billing.</small>
 </fieldset>
}
const initial=(r)=>{const c=r.context||{},a=r.approved||{},d=r.draft||{};return {industry:c.site_type||"",open_time:(c.open_time||"").slice(0,5),close_time:(c.close_time||"").slice(0,5),working_days:c.captured?c.working_days||[]:[],schedule_confirmed:!!a.approved_at,answers:a.answers||{},skipped:a.skipped||[],...d}};
const next=(p)=>{if(!p.industry)return 0;if(!p.schedule_confirmed)return 1;const i=FIELDS.findIndex(([k])=>!p.answers[k]&&!p.skipped.includes(k));return i<0?FIELDS.length+2:i+2};
export default function BusinessProfile(){
 const [email,setEmail]=useState(""),[sites,setSites]=useState([]),[site,setSite]=useState(""),[data,setData]=useState(null),[profile,setProfile]=useState(null),[step,setStep]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(""),[question,setQuestion]=useState(""),[answer,setAnswer]=useState(""),[editing,setEditing]=useState(false);
 const loadVersion=useRef(0),questionVersion=useRef(0),answerStarted=useRef(false);
 const [questionMode,setQuestionMode]=useState("guided");
 const last=FIELDS.length+2,field=FIELDS[step-2],approved=!!data?.approved?.approved_at;
 async function load(id){
  const version=++loadVersion.current;questionVersion.current++;setError("");setData(null);setProfile(null);
  try{const r=await supabase().rpc("wl_my_business_discovery",{p_site_id:id});if(version!==loadVersion.current)return;if(r.error||String(r.data?.site_id)!==String(id))throw r.error||Error("Site mismatch");const p=initial(r.data);setData(r.data);setProfile(p);setStep(next(p));setEditing(!r.data.approved?.approved_at||Object.keys(r.data.draft||{}).length>0);setSite(id);rememberSite(id,r.data.site_name);const url=new URL(location.href);url.searchParams.set("site",id);history.replaceState(history.state,"",url);}catch{if(version===loadVersion.current)setError("Your business profile could not be loaded. Retry or return to setup.");}
 }
 useEffect(()=>{let alive=true;(async()=>{const guard=await requireTenant();if(!guard||!alive)return;setEmail(guard.session.user.email||"");const r=await supabase().rpc("wl_sites");if(!alive)return;if(r.error){setError("Your sites could not be loaded.");return;}const list=r.data||[];if(!Array.isArray(list)||list.some(x=>!x?.id)||new Set(list.map(x=>x.id)).size!==list.length){setError("Site list unavailable. Reopen setup.");return}
 setSites(list);const requested=new URLSearchParams(location.search).getAll("site");
 if(requested.length&&(requested.length!==1||!list.some(x=>x.id===requested[0]))){setError("This site is unavailable. Choose an assigned site in Settings.");return}
 const id=requested[0]||list.find(x=>x.id===selectedSiteId())?.id||list[0]?.id;if(id)await load(id);else setError("Add a site before creating a business profile.");})();return()=>{alive=false;loadVersion.current++;questionVersion.current++};},[]);
 async function personalise(id,f,version){
  try{const r=await supabase().functions.invoke("watchlog-ai",{body:{task:"business_discovery",prompt:"Help with the business profile",site_id:id,field:f[0]}});if(version!==questionVersion.current)return;
   if(answerStarted.current){setQuestionMode("guided");return;}
   if(!r.error&&r.data?.mode==="personalised"&&typeof r.data.question==="string"){setQuestion(r.data.question);setQuestionMode("ai");}
   else setQuestionMode("guided");
  }catch{if(version===questionVersion.current)setQuestionMode("guided");}
 }
 useEffect(()=>{
  const version=++questionVersion.current;
  if(!field||!profile||!data?.can_edit||!editing)return;
  const k=field[0];answerStarted.current=!!profile.answers[k];setAnswer(profile.answers[k]||"");setQuestion(guided(profile.industry,field));setQuestionMode("guided");
  // Saved answers are not sent to a provider. One category/topic request per new question.
  if(!["factory","warehouse"].includes(profile.industry)&&!profile.answers[k]&&!profile.skipped.includes(k)){setQuestionMode("preparing");void personalise(site,field,version);}
  return()=>{questionVersion.current++};
 },[step,site,editing,profile?.industry]);
 function tailor(){if(!field||busy||questionMode==="preparing")return;const v=++questionVersion.current;setQuestionMode("preparing");void personalise(site,field,v);}
 async function save(p,advance,approve=false){if(busy||!data?.can_edit||data.site_id!==site)return;setBusy(true);setError("");try{const r=await supabase().rpc("wl_save_business_discovery",{p_site_id:site,p_expected_revision:data.revision,p_profile:p,p_approve:approve});if(r.error||String(r.data?.site_id)!==String(site))throw r.error||Error("Site mismatch");
 const received=initial(r.data);
 if(r.data.revision!==data.revision+1||r.data.can_edit!==true||!received.answers||
    Object.keys(p.answers).some(k=>received.answers[k]!==p.answers[k])||
    Object.keys(received.answers).length!==Object.keys(p.answers).length||
    p.skipped.length!==received.skipped?.length||p.skipped.some(k=>!received.skipped.includes(k))||
    (!approve&&received.industry!==p.industry)||
    (approve&&(!r.data.approved?.approved_at||r.data.approved.revision!==r.data.revision||Object.keys(r.data.draft||{}).length))||
    (p.schedule_confirmed&&(received.open_time!==p.open_time||received.close_time!==p.close_time||[...received.working_days].sort().join()!==[...p.working_days].sort().join())))throw Error("Unconfirmed profile");
 setData(r.data);setProfile(received);questionVersion.current++;setStep(advance);if(approve)setEditing(false);}catch(e){setError(e?.code==="40001"?"This profile changed in another session. Reopen it before continuing.":"The saved profile could not be confirmed. Reload and check the answers before trying again.");}finally{setBusy(false)}}
 function reply(skip=false){const k=field[0],a={...profile.answers},sk=profile.skipped.filter(x=>x!==k);if(skip){delete a[k];sk.push(k)}else a[k]=answer.trim();return save({...profile,answers:a,skipped:sk},step+1);}
 function jump(i){questionVersion.current++;setStep(i);setError("")}
 const validSchedule=profile?.open_time&&profile?.close_time&&profile.open_time!==profile.close_time&&profile.working_days.length>0;
 const ready=profile?.industry&&validSchedule&&profile.schedule_confirmed&&profile.answers.priorities?.trim();
 return <OwnerPage active="Business Profile" email={email} siteId={site} kicker={["Business setup",data?.company]} title="Your business profile" actions={<a className="ow-btn quiet" href={withSite("/home/",site)}>Back to Home</a>}>
 {error&&<Notice tone="bad">{error} <button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>location.reload()}>Reload profile</button></Notice>}
 {!profile&&!error&&<Loading label="Opening your business profile"/>}
 {!profile&&error&&<a className="ow-btn" href="/settings/">Return to account settings</a>}
 {profile&&<div className={s.grid}>
 <section className={s.panel}>
 <div className={s.header}><div className={s.avatar} aria-hidden="true">W</div><div><strong>WatchLog guide</strong><small>{data.site_name} · {data.timezone}</small></div><span className={s.saved}>{editing&&data.can_edit&&Object.keys(data.draft||{}).length?"Draft in progress":approved?"Confirmed profile":"Guided discovery"}</span></div>
 {editing&&data.can_edit&&step>=2&&Object.keys(data.draft||{}).length>0&&<section aria-label="Saved setup progress">
  <h3>Review your saved draft</h3>
  <p>{TYPES.find(x=>x[0]===profile.industry)?.[1]||"Type unconfirmed"} · {profile.working_days.map(d=>DAYS[d-1]).join(", ")} · {profile.open_time}–{profile.close_time}{profile.close_time<profile.open_time?" next day":""} · {data.timezone}</p>
  <p>{Object.keys(profile.answers).length} answered · {profile.skipped.length} skipped · {FIELDS.filter(([key])=>!profile.answers[key]&&!profile.skipped.includes(key)).length} remaining. Draft hours do not change reports until approval.</p>
  <div className={s.actions}>
    <button type="button" className="ow-btn quiet small" disabled={busy||!!field&&answer!==(profile.answers[field[0]]||"")} onClick={()=>jump(1)}>Check draft hours</button>
    {FIELDS.map(([key,label],i)=>profile.skipped.includes(key)&&field?.[0]!==key?<button key={key} type="button" className="ow-btn quiet small" disabled={busy||!!field&&answer!==(profile.answers[field[0]]||"")} onClick={()=>jump(i+2)}>Revisit {label}</button>:null)}
  </div>
  {field&&answer!==(profile.answers[field[0]]||"")&&<p role="status">Save your current answer before revisiting another topic.</p>}
 </section>}
 {(!editing||!data.can_edit)?<>
 <h2>{approved?"Your business profile is confirmed":"Business profile not yet confirmed"}</h2><p>We use the approved details to understand your operating context. They are your stated priorities, not measured results.</p>
 <dl className={s.summary}><dt>Business type</dt><dd>{TYPES.find(x=>x[0]===profile.industry)?.[1]||"Not set"}</dd><dt>Working days</dt><dd>{profile.working_days.map(d=>DAYS[d-1]).join(", ")||"Not set"}</dd><dt>Working hours</dt><dd>{profile.open_time&&profile.close_time?profile.open_time+" – "+profile.close_time+(profile.close_time<profile.open_time?" next day":""):"Not set"}</dd>{FIELDS.map(([k,label])=><div className={s.summaryrow} key={k}><dt>{label}</dt><dd>{profile.answers[k]||"Not provided"}</dd></div>)}</dl>
 <div className={s.actions}>{data.can_edit&&<button className="ow-btn quiet" onClick={()=>{setEditing(true);setStep(0)}}>Edit profile</button>}<a className="ow-btn quiet" href={withSite("/settings/",site)}>Review service proposals</a><a className="ow-btn" href={withSite("/setup/",site)}>Continue camera setup</a></div>
 </>:<>
 <div className={s.progress} role="progressbar" aria-label="Discovery progress" aria-valuemin={0} aria-valuemax={last} aria-valuenow={step}><span style={{width:Math.round(step/last*100)+"%"}}/></div>
 <div className={s.eyebrow}>STEP {Math.min(step+1,last+1)} OF {last+1}</div>
 {step===0?<><h2>Tell me about your business.</h2><p>I'll adapt your setup to the kind of business you operate.</p><div className={s.types}>{TYPES.map(([k,l])=><button type="button" disabled={busy} className={profile.industry===k?s.selected:""} aria-pressed={profile.industry===k} key={k} onClick={()=>setProfile({...profile,industry:k})}>{l}</button>)}</div><div className={s.actions}><button className="ow-btn" disabled={!profile.industry||busy} onClick={()=>save(profile,1)}>Continue</button></div></>:
 step===1?<><h2>When is this location normally open?</h2><p>Confirm your local operating hours so reports use the correct business day.</p><div className={s.hours}>{[["open_time","Opening time"],["close_time","Closing time"]].map(([k,l])=><label key={k}>{l}<input type="time" value={profile[k]} disabled={busy} onChange={e=>setProfile({...profile,[k]:e.target.value,schedule_confirmed:false})}/></label>)}</div>{validSchedule&&profile.close_time<profile.open_time&&<p className={s.hint}>Your business day ends the following morning.</p>}<p>Working days</p><div className={s.days}>{DAYS.map((d,i)=><button type="button" key={d} aria-pressed={profile.working_days.includes(i+1)} className={profile.working_days.includes(i+1)?s.selected:""} disabled={busy} onClick={()=>setProfile({...profile,schedule_confirmed:false,working_days:profile.working_days.includes(i+1)?profile.working_days.filter(x=>x!==i+1):[...profile.working_days,i+1].sort((a,b)=>a-b)})}>{d}</button>)}</div><p className={s.hint}>For 24-hour or irregular schedules, contact support to confirm the correct reporting window.</p><div className={s.actions}><button className="ow-btn quiet" disabled={busy} onClick={()=>jump(0)}>Back</button><button className="ow-btn" disabled={!validSchedule||busy} onClick={()=>save({...profile,schedule_confirmed:true},2)}>Confirm hours</button></div></>:
 field?<>{Object.keys(profile.answers).length>0&&<details className={s.history}><summary>What I know so far ({Object.keys(profile.answers).length} answers)</summary>{FIELDS.filter(([k])=>profile.answers[k]).map(([k,label])=><div key={k}><small>{label}</small><p>{profile.answers[k]}</p></div>)}</details>}<p className={s.topic}>{field[1]}</p><h2>{question||guided(profile.industry,field)}</h2><p className={s.hint} role="status">{questionMode==="ai"?"AI-personalised question":questionMode==="preparing"?"Personalising this question; you can answer now.":"Guided question for your business type"}</p><p>Answer in your own words. Please do not include names, passwords or private personal information.</p>{["factory","warehouse"].includes(profile.industry)&&<ProfileChoices topic={field[0]} answer={answer} disabled={busy} onChange={value=>{answerStarted.current=true;setAnswer(value)}}/>}<textarea aria-label={field[1]} maxLength={1800} value={answer} disabled={busy} onChange={e=>{answerStarted.current=!!e.target.value;setAnswer(e.target.value)}} placeholder="Tell WatchLog what matters here..." rows={5}/><button type="button" className="ow-btn quiet" disabled={busy||questionMode==="preparing"||!!answer.trim()} onClick={tailor}>Try another question</button><div className={s.actions}><button className="ow-btn quiet" disabled={busy} onClick={()=>jump(step-1)}>Back</button>{field[0]!=="priorities"&&<button className="ow-btn quiet" disabled={busy} onClick={()=>reply(true)}>Skip for now</button>}<button className="ow-btn" disabled={!answer.trim()||busy} onClick={()=>reply()}>{busy?"Saving...":"Save and continue"}</button></div></>:
 <><h2>Review your business profile</h2><p>Only confirm details that are accurate. Approval updates your business context, not camera settings or analytics availability.</p><dl className={s.summary}><dt>Business type</dt><dd>{TYPES.find(x=>x[0]===profile.industry)?.[1]} <button className="ow-btn quiet" onClick={()=>jump(0)}>Edit</button></dd><dt>Working days</dt><dd>{profile.working_days.map(d=>DAYS[d-1]).join(", ")}</dd><dt>Hours</dt><dd>{profile.open_time} – {profile.close_time}{profile.close_time<profile.open_time?" next day":""} <button className="ow-btn quiet" onClick={()=>jump(1)}>Edit</button></dd>{FIELDS.map(([k,label],i)=><div className={s.summaryrow} key={k}><dt>{label}</dt><dd>{profile.answers[k]||"Not provided"} <button className="ow-btn quiet" onClick={()=>jump(i+2)}>Edit</button></dd></div>)}</dl><div className={s.actions}><button className="ow-btn quiet" disabled={busy} onClick={()=>jump(step-1)}>Back</button><button className="ow-btn" disabled={!ready||busy} onClick={()=>save(profile,last,true)}>Approve business profile</button></div></>}
 <p className={s.hint} role="status">{busy?"Working...":"Completed answers are saved as you continue. You can return later."}</p></>}
 </section><aside className={s.rail}><h3>Location</h3><label className={s.siteLabel}>Choose site<select disabled={busy} value={site} onChange={e=>load(e.target.value)}>{sites.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><h3>What happens next</h3><ol><li>Confirm your business context</li><li>Connect your camera system</li><li>Review camera roles and available intelligence</li><li>Approve your monitoring setup</li></ol><p>WatchLog will only report metrics that are supported and verified for your location.</p><a className="ow-btn quiet" href={withSite("/setup/",site)}>Open setup</a></aside></div>}
 </OwnerPage>;
}
