"use client";
import {useEffect,useState,useRef} from "react";
import {supabase} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {invalidCalendarLink,freshView,rememberSite,selectedSiteId} from "../site-context";
import {OwnerPage,SiteSelect,Section,Summary,Notice,Empty,Loading} from "../owner/ui";
import {calendarDate,siteDateTime} from "../time";
import DailyBrief from "./daily-brief";
import StaffAttendanceRegister from "./staff-attendance-register";

const CATEGORIES={visitor:"Visitor",temporary_worker:"Temporary worker",contractor:"Contractor",recruitment:"Recruitment visitor",other:"Other approved visit"};
const STATUS={provisional:"Provisional",awaiting_close:"Awaiting day close",not_closed:"Historical day · not closed",closed:"Closed register"};
const dateText=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||"")?d:null;
function confirmedRegister(data,site,date){
  if(data?.site_id!==site||data.schema!=="visit-day-v1"||!dateText(data.date)||(date&&data.date!==date)||
    !Array.isArray(data.records)||!Object.hasOwn(STATUS,data.status)||typeof data.can_register!=="boolean"||typeof data.can_close!=="boolean"||
    (data.can_register&&data.active_date!==data.date)||(data.status==="closed"&&(data.can_register||data.can_close||!["reviewed","incomplete"].includes(data.completeness))))return false;
  const seen=new Set();
  for(const row of data.records){
    if(!row?.id||("site_id" in row&&row.site_id!==site)||("date" in row&&row.date!==data.date)||seen.has(row.id)||!Object.hasOwn(CATEGORIES,row.category)||!Number.isFinite(Date.parse(row.arrived_at))||
       (row.departed_at!==null&&!(Date.parse(row.departed_at)>=Date.parse(row.arrived_at))))return false;
    seen.add(row.id);
  }
  return seen.size===data.recorded_visits&&data.open_visits===data.records.filter(r=>!r.departed_at).length&&
    !(data.status==="closed"&&data.completeness==="reviewed"&&data.open_visits);
}
function matchesChange(rpc,args,receipt,current){
  if(rpc==="wl_close_visit_day")return [receipt,current].every(day=>day.status==="closed"&&day.completeness===args.p_completeness);
  const row=current.records.find(v=>v.id===receipt?.id);
  if(!row)return false;
  if(rpc==="wl_register_visit")return receipt.date===args.p_expected_date&&typeof receipt.duplicate==="boolean"&&row.category===args.p_category;
  return rpc==="wl_depart_visit"&&row.id===args.p_visit&&typeof receipt.changed==="boolean"&&
    Number.isFinite(Date.parse(row.departed_at))&&Date.parse(row.departed_at)===Date.parse(receipt.departed_at);
}
export default function VisitRegister(){
  const [email,setEmail]=useState(""),[role,setRole]=useState(null),[sites,setSites]=useState([]),[siteId,setSiteId]=useState("");
  const [day,setDay]=useState(null),[data,setData]=useState(null),[error,setError]=useState(""),[note,setNote]=useState("");
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0),[category,setCategory]=useState("visitor");
  const request=useRef(null),sending=useRef(false);
  const [pendingOnly,setPendingOnly]=useState(false);
  const [factory,setFactory]=useState(false);
  const [brief,toggleBrief]=useState(false),[revision,revise]=useState(0);
  const [showAttendance,setShowAttendance]=useState(false);
  const site=sites.find(s=>s.id===siteId),manager=role==="owner"||role==="admin";
  useEffect(()=>{let cancelled=false;(async()=>{try{const guard=await requireTenant();if(!guard||cancelled)return;setEmail(guard.session.user.email||"");
    const [me,ss]=await Promise.all([supabase().rpc("wl_my_role"),supabase().rpc("wl_sites")]);
    if(cancelled)return;if(me.error||ss.error||!Array.isArray(ss.data)){setError("Account or site access could not be verified.");setLoading(false);return;}
    setRole(me.data);setSites(ss.data);const q=new URLSearchParams(location.search),want=q.get("site")||selectedSiteId();
    const explicitSites=q.getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!ss.data.some(s=>s.id===want))){setError("Requested site unavailable. Choose an assigned site.");setLoading(false);return}
    if(invalidCalendarLink(q)){setError("The requested register date is invalid or repeated.");setLoading(false);return}
    const preview=q.getAll("overview").length===1&&q.get("overview")==="factory"&&explicitSites.length===1;
    setFactory(preview);toggleBrief(preview||q.get("brief")==="1");setSiteId(ss.data.some(s=>s.id===want)?want:ss.data[0]?.id||"");setDay(dateText(q.get("date")));setLoading(false);
  }catch{if(!cancelled){setError("Account access could not be loaded.");setLoading(false);}}})();return()=>{cancelled=true;};},[]);
  useEffect(()=>{let cancelled=false;setData(null);if(!siteId||!manager)return;setLoading(true);setError("");
    supabase().rpc("wl_my_visit_day",{p_site:siteId,p_date:day}).then(({data,error})=>{
      if(cancelled)return;if(error||!confirmedRegister(data,siteId,day)){setError("This day's register could not be confirmed.");}
      else setData(data);setLoading(false);
    }).catch(()=>{if(!cancelled){setError("This day's register could not be loaded.");setLoading(false);}});
    return()=>{cancelled=true;};
  },[siteId,day,manager,refresh]);
  const scope=data?.site_id===siteId&&(!day||data.date===day)?data:null;
  useEffect(()=>{if(scope&&["#staff-source","#recorded-visits"].includes(location.hash))document.getElementById(location.hash.slice(1))?.scrollIntoView()},[scope]);
  const href=tab=>"/people/?site="+encodeURIComponent(siteId)+"&tab="+tab+((day||scope?.date)?"&date="+encodeURIComponent(day||scope.date):"");
  function selectSite(id){if(busy||id===siteId)return;setLoading(true);setPendingOnly(false);setShowAttendance(false);setFactory(false);toggleBrief(false);setCategory("visitor");setSiteId(id);setDay(null);setData(null);setNote("");request.current=null;rememberSite(id,sites.find(s=>s.id===id)?.name||"");history.replaceState(null,"","/people/?site="+encodeURIComponent(id));}
  function selectDay(d){if(busy||d===day)return;setLoading(true);setPendingOnly(false);setShowAttendance(false);setCategory(request.current?.date===d?request.current.category:"visitor");setDay(d);setData(null);setNote("");const q=new URLSearchParams(location.search);if(d)q.set("date",d);else q.delete("date");history.replaceState(null,"","/people/?"+q.toString());}
  async function mutate(rpc,args,message,onSuccess){
    if(busy||sending.current||!manager||!scope||args.p_site!==siteId)return;
    sending.current=true;setBusy(true);setError("");setNote("");
    try{
      const r=await supabase().rpc(rpc,args);
      if(r.error||!r.data||(rpc==="wl_close_visit_day"&&!confirmedRegister(r.data,siteId,scope.date)))throw Error();
      const check=await supabase().rpc("wl_my_visit_day",{p_site:siteId,p_date:scope.date});
      if(check.error||!confirmedRegister(check.data,siteId,scope.date)||!matchesChange(rpc,args,r.data,check.data))throw Error();
      setData(check.data);onSuccess?.(r.data);
      setNote(r.data.duplicate?"This arrival was already recorded. No duplicate was added.":r.data.changed===false?"Departure was already recorded.":message);
    }catch{
      setError("The change could not be confirmed. Refresh the register and check the entry before retrying.");setData(null);
    }finally{sending.current=false;setBusy(false);}
  }
  function register(e){e.preventDefault();if(request.current?.date===scope?.date&&request.current.category!==category)return;if(!scope?.can_register||!Object.hasOwn(CATEGORIES,category))return;
    if(!request.current||request.current.site!==siteId||request.current.category!==category||request.current.date!==scope.date)request.current={site:siteId,category,date:scope.date,id:crypto.randomUUID()};
    mutate("wl_register_visit",{p_site:siteId,p_request:request.current.id,p_category:category,p_expected_date:scope.date},"Visit recorded.",()=>{request.current=null;});
  }
  function close(completeness){if(!scope?.can_close||(completeness==="reviewed"&&scope.open_visits>0))return;
    if(!confirm("Close this date's visit register as "+(completeness==="reviewed"?"reviewed":"incomplete")+"? The recorded day cannot be edited here afterward."))return;
    mutate("wl_close_visit_day",{p_site:siteId,p_date:scope.date,p_completeness:completeness},"Visit register closed.");}
  const count=key=>typeof scope?.[key]==="number"?String(scope[key]):"Not available";
  return <OwnerPage active="People" email={email} siteId={siteId} kicker={["People",site?.name]} title={(factory&&manager?"Factory overview · ":"People at ")+(site?.name||"this site")}
    actions={<SiteSelect sites={sites} value={siteId} onChange={selectSite}/>}>
    <nav className="ow-tabs" aria-label="People views"><a className="ow-tab active" aria-current="page" href={href("daily")}>Daily register</a><a className="ow-tab" href={href("people")}>Approved recognition settings</a><a className="ow-tab" href={href("today")}>Camera observations</a></nav>
    {error&&<Notice tone="bad">{error} {!siteId&&<a href={freshView("/people/")}>Open the current register</a>}</Notice>}{note&&<Notice>{note}</Notice>}
    {role!==null&&!manager?<Notice>Only an owner or administrator can view and manage the visit register.</Notice>:loading&&!scope?<Loading label="Loading daily register"/>:!siteId?error?null:<Empty title="Choose a site."/>:<>
      <Section first title={factory?"Choose a business date":"Daily People register"} note="One date at a time. Entries are recorded by authorized staff, not inferred from camera views.">
        <div className="ow-filter" aria-label="Choose register date"><button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>selectDay(null)}>Current business date</button>
        <label className="ow-field">Business date<input type="date" value={day||scope?.date||""} disabled={busy} onChange={e=>dateText(e.target.value)&&selectDay(e.target.value)}/></label>
        <button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh register</button></div>
        {scope&&!factory&&<><p><strong>{calendarDate(scope.date)} · {STATUS[scope.status]||"Status unavailable"}</strong>{scope.status==="closed"?" · "+(scope.completeness==="reviewed"?"Records reviewed":"Incomplete records"):""}</p>
        {scope.calendar_state!=="scheduled"&&<Notice>Operating hours are not confirmed for this date. Entries are shown by the recorded date; this is not a confirmed operating-day report.</Notice>}
        <Summary items={[{value:count("recorded_visits"),label:"Recorded visits"},{value:count("open_visits"),label:"Departures not recorded"},{value:"Separate source",label:"Staff attendance"}]}/>
        <p className="ow-muted">These counts describe entries in the register, not unique people, actual occupancy or complete attendance. Camera coverage and staff attendance are separate.</p>
        <div className="ow-rows">{Object.entries(CATEGORIES).map(([key,label])=><div key={key} style={{display:"flex",justifyContent:"space-between",gap:12}}><span>{label}</span><strong>{scope.records.filter(r=>r.category===key).length}</strong></div>)}</div></>}
      </Section>
      {scope&&<>
      {!factory&&<button className="ow-btn" type="button" aria-expanded={brief} onClick={()=>toggleBrief(v=>!v)}>{brief?"Hide daily brief":"Open daily brief"}</button>}
      {brief&&<DailyBrief validate={confirmedRegister} siteName={site?.name} factory={factory} key={siteId+scope.date} day={scope} categories={CATEGORIES} revision={revision}/>}
      {factory&&<h2>Visit register · {STATUS[scope.status]}</h2>}
      <nav className="ow-next" aria-label="Daily register actions">
        {scope.can_register&&<a href="#register-arrival">Register an arrival</a>}<a href="#recorded-visits">Recorded visits</a><a href="#register-closing">Daily closing</a>
        <a href={"/reports/?view=yesterday&site="+encodeURIComponent(siteId)+"&date="+encodeURIComponent(scope.date)}>Report for {scope.date}</a></nav>
      <Section id="register-arrival" title="Register a visit" note="No face photos, names, contact details or identity documents are collected here.">
        {scope.can_register?<form className="ow-form" onSubmit={register}><label className="ow-field">Visit category<select disabled={busy||Boolean(request.current?.site===siteId&&request.current.date===scope.date)} value={category} onChange={e=>setCategory(e.target.value)}>{Object.entries(CATEGORIES).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><div><button type="submit" className="ow-btn" disabled={busy}>{request.current?.site===siteId&&request.current.date===scope.date&&request.current.category===category?"Retry same arrival":"Record arrival"}</button></div></form>:<p className="ow-muted">Arrivals can only be recorded for the current unclosed register. {scope.active_date&&scope.active_date!==scope.date&&<button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>selectDay(scope.active_date)}>Go to active register</button>}</p>}
      </Section>
      {!busy&&request.current?.site===siteId&&request.current.date===scope.date&&<Notice>Previous arrival unconfirmed. Check the register first. Retry the same category to reuse its reference, or start a different arrival after checking. <button type="button" className="ow-btn quiet small" onClick={()=>{request.current=null;setNote("Ready for a new arrival.");setRefresh(n=>n+1)}}>Start a new arrival</button></Notice>}
      <Section id="recorded-visits" title="Recorded visits" count={scope.records.length} note="Departure times must be recorded by an authorized operator. Missing departures remain unconfirmed.">
        {scope.records.length>0&&<button type="button" className="ow-btn quiet" aria-pressed={pendingOnly} onClick={()=>setPendingOnly(v=>!v)}>{pendingOnly?"Show all visits":"Show missing departures"}</button>}
        {scope.records.length?pendingOnly&&!scope.records.some(r=>!r.departed_at)?<p role="status">Every listed visit has a departure.</p>:<div className="ow-scroll-x ow-register"><table className="ow-table"><thead><tr><th>Visit reference</th><th>Category</th><th>Recorded arrival</th><th>Recorded departure</th><th>Action</th></tr></thead><tbody>{scope.records.filter(r=>!pendingOnly||!r.departed_at).map(r=><tr key={r.id}><td data-label="Visit reference">{r.id}</td><td data-label="Category">{CATEGORIES[r.category]||"Other visit"}</td><td data-label="Recorded arrival">{siteDateTime(r.arrived_at,scope.timezone)}</td><td data-label="Recorded departure">{r.departed_at?siteDateTime(r.departed_at,scope.timezone):"Not recorded"}</td><td data-label="Action">{!r.departed_at&&scope.status!=="closed"&&<button className="ow-btn quiet small" disabled={busy} onClick={()=>mutate("wl_depart_visit",{p_site:siteId,p_visit:r.id},"Departure recorded.")}>Record departure</button>}</td></tr>)}</tbody></table></div>:<Empty title="No visit records for this date.">This does not establish that nobody visited.</Empty>}
      </Section>
      <Section id="register-closing" title="Daily closing" note="Closing applies to this register only. It does not certify attendance or camera coverage.">
        {scope.can_close&&scope.open_visits>0&&<Notice>Record the missing departures before closing as reviewed, or close as incomplete to retain the gaps.</Notice>}
        {scope.status==="closed"?<p>Closed {siteDateTime(scope.closed_at,scope.timezone)} · {scope.completeness==="reviewed"?"Records reviewed":"Incomplete records retained"}</p>:scope.can_close?<div className="ow-form-row ow-form-inline"><button className="ow-btn" disabled={busy||scope.open_visits>0} onClick={()=>close("reviewed")}>Close reviewed register</button><button className="ow-btn quiet" disabled={busy} onClick={()=>close("incomplete")}>Close as incomplete</button></div>:<p className="ow-muted">Day closing is available after the operating window has ended, or after the date ends if the schedule is unconfirmed.</p>}
      </Section>
      <div id="staff-source"><Section title="Staff attendance">{manager&&<p><a href={"/analytics/cameras/?site="+encodeURIComponent(siteId)+"&use=attendance"}>Find clock-in cameras</a> for supporting context only.</p>}<p>Validated staff attendance requires an authorized attendance source. It is not supplied by this register.</p><button type="button" className="ow-btn quiet" onClick={()=>setShowAttendance(v=>!v)}>{showAttendance?"Hide attendance source":"Manage attendance source"}</button></Section></div>
      <Section title="Area activity" note="Camera observations cannot confirm attendance or unique visitor totals."><a className="ow-link" href={"/analytics/?days=1&site="+encodeURIComponent(siteId)}>Latest completed day in Insights</a></Section>
      {showAttendance&&manager&&<StaffAttendanceRegister onChange={()=>revise(v=>v+1)} key={siteId+":"+scope.date} siteId={siteId} date={scope.date} role={role}/>}
      </>}
    </>}
  </OwnerPage>;
}
