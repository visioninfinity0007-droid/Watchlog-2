"use client";
import {useEffect,useState} from "react";
import {requireTenant} from "../../shell";
import {supabase} from "../../../lib/supabase";
import {OwnerPage,Section,Lead,Notice,Loading,Empty,SiteSelect} from "../../owner/ui";
import {siteChoices} from "../../owner/site-response.mjs";
import {selectedSiteId} from "../../site-context";
import {buildPlan,ruleName,uses,planFilters,planUrl,statuses,recorderMap} from "./plan.mjs";
import s from "./plan.module.css";

function link(path,site,extra={}){return path+"?"+new URLSearchParams({site,...extra})}
const route="/analytics/cameras/";
export default function CameraPlan(){
 const [state,set]=useState(null),[version,reload]=useState(0);
 useEffect(()=>{
  let live=true;
  (async()=>{
   let email="",sites=[],site="";
   try{
    const auth=await requireTenant();if(!auth||!live)return;
    email=auth.session.user.email||"";
    const sb=supabase(),me=await sb.rpc("wl_my_role");
    if(!live)return;
    if(me.error)throw Error();
    if(!["owner","admin"].includes(me.data)){set({email,denied:true});return}
    const list=await sb.rpc("wl_sites");if(!live)return;
    if(list.error||!siteChoices(list.data))throw Error();
    sites=list.data;
    const q=new URLSearchParams(location.search),ids=q.getAll("site");
    if(ids.length&&(ids.length!==1||!sites.some(x=>x.id===ids[0]))){set({email,invalid:true});return}
    if(!sites.length){set({email,empty:true});return}
    site=ids[0]||sites.find(x=>x.id===selectedSiteId())?.id||sites[0].id;
    const [b,a]=await Promise.all([sb.rpc("wl_recorder_board",{p_site:site}),sb.rpc("wl_analytics_studio").then(x=>x,()=>null)]);
    if(!live)return;
    if(b.error)throw Error();
    const plan=buildPlan(b.data,a?.error?null:a?.data,site);
    set({email,sites,site,plan,initial:planFilters(q,plan.site.recorders,plan.rows)});
   }catch{if(live)set({email,failed:true})}
  })();
  return()=>{live=false};
 },[version]);
 const refresh=()=>{set(null);reload(n=>n+1)};
 return <OwnerPage active="Control Room" email={state?.email||""} siteId={state?.site||""} kicker={["Cameras",state?.plan?.site.site]} title="Camera plan"
  actions={state?.plan&&<SiteSelect sites={state.sites} value={state.site} onChange={id=>location.assign(link(route,id))}/>}>
  {!state?<Loading label="Checking cameras and access"/>:state.denied?<Notice>Only an owner or administrator can review camera assignments.</Notice>:
   state.invalid?<Empty title="This site is unavailable"><a href="/setup/">Choose an assigned site</a></Empty>:
   state.empty?<Empty title="No assigned site"><a href="/setup/">Open setup</a></Empty>:
   state.failed?<Notice tone="bad">The camera list could not be verified. <button className="ow-btn quiet small" onClick={refresh}>Retry camera plan</button></Notice>:
   !state.initial?<Notice>These camera filters are unavailable. <a href={planUrl(location.href,state.site,"all","","all",true)}>Reset filters</a></Notice>:
   <Inventory {...state} refresh={refresh}/>}
 </OwnerPage>
}

function Inventory({site,plan,initial,refresh}){
 const [use,select]=useState(initial.task),[query,search]=useState(""),[device,choose]=useState(initial.device),[filter,pick]=useState(initial.filter),[page,go]=useState(0);
 useEffect(()=>{
   const href=planUrl(location.href,site,use,device,filter);
   if(location.href!==href)history.replaceState(history.state,"",href);
 },[site,use,device,filter]);
 const {rows,hasSettings,unassigned}=plan;
 if(initial.focus)return <div className={s.plan}>
   <a className="ow-btn quiet" href={planUrl(location.href,site,use,"","all",true)}>All views · {uses[use][0]}</a>
   <Camera site={site} c={initial.focus} expanded/>
   <button className="ow-btn quiet" onClick={refresh}>Refresh plan</button>
 </div>;
 const suggested=rows.filter(c=>c.labels.includes("attendance")).sort((a,b)=>Number(b.clock)-Number(a.clock));
 const selected=rows.filter(c=>c.monitored).length;
 const current=rows.filter(c=>c.recent).length;
 const enabled=rows.filter(c=>c.rules?.some(r=>r.enabled)).length;
 const allKnown=hasSettings&&rows.every(c=>c.restricted||c.rules);
 const match=c=>!query.trim()||[c.name,c.device,"R"+c.number,"Channel "+c.channel,c.purpose,...c.labels.map(k=>uses[k][0])].join(" ").toLowerCase().includes(query.trim().toLowerCase());
 const visible=rows.filter(c=>(use==="all"||c.labels.includes(use))&&(!device||device===c.recorder)&&match(c)&&
  (filter==="all"||filter==="on"&&c.monitored||filter==="off"&&!c.monitored||filter==="recent"&&c.recent||filter==="rule"&&c.rules?.some(r=>r.enabled)||filter==="check"&&(c.staleSync||c.connected!==true||!c.recent||c.mismatch)));
 const reset=()=>{select("all");choose("");pick("all");search("");go(0)};
 if(use==="attendance")visible.sort((a,b)=>Number(b.clock)-Number(a.clock));
 const slice=visible.slice(page*10,(page+1)*10);
 function move(i){go(i);document.getElementById("plan-list")?.focus()}
 return <div className={s.plan}>
  <nav className="ow-next" aria-label="Camera plan links">
   <a href={link("/control-room/",site)}>Camera views</a><a href={link("/setup/",site,{step:"cameras"})}>Review selection</a>
   <a href={link("/people/",site)+"#staff-source"}>Staff attendance</a><a href={link("/people/",site,{brief:"1"})}>Daily People brief</a><a href={link("/reports/",site,{view:"yesterday"})}>Daily report</a>
  </nav>
  <Lead tone="unknown" title={rows.length?selected+" of "+rows.length+" mapped cameras selected":"No mapped cameras yet"}
    body={rows.length?"Choose a task. Confirm suggested views on site.":"Check the installation and recorder connections."}
    action={<button className="ow-btn quiet small" onClick={refresh}>Refresh plan</button>}/>
  {unassigned>0&&<Notice tone="warn">{unassigned} cameras have no active recorder link. <a href={link("/site-health/",site)}>Review connections</a></Notice>}
  {rows.length>0&&<>
   <div className={s.metrics}>
    <div><strong>{plan.site.recorders.length}</strong>Recorders</div><div><strong>{current}</strong>Recent views · 24h</div>
    <div><strong>{allKnown?enabled:"Unknown"}</strong>With enabled rules</div><div><strong>{rows.filter(c=>c.labels.includes("review")).length}</strong>Need a location</div>
   </div>
   {plan.runtime===false&&<Notice>Business analytics are off. <a href={link("/analytics/studio/",site)}>Check settings</a></Notice>}
   {!allKnown&&<Notice>Some camera rules could not be confirmed. Refresh the plan before relying on rule totals.</Notice>}
   <ChannelMap plan={plan} site={site} key={site}/>
   <Section title="What do you want to check?" note="One view can support several tasks.">
    <div className={s.tasks}>{["all",...Object.keys(uses)].map(k=><button key={k} type="button" aria-pressed={use===k} onClick={()=>{select(k);go(0)}}>
      <span>{k==="all"?"All cameras":uses[k][0]}</span><strong>{k==="all"?rows.length:rows.filter(c=>c.labels.includes(k)).length}</strong>
    </button>)}</div>
    {use==="all"?<div className={s.tip}>
      <strong>Where to check attendance</strong>
      <p>{suggested.length?suggested.map(c=>"R"+c.number+" · "+c.channel+" "+c.name+(c.clock?" (clock-in point to confirm)":" (supporting view)")).join(" / "):"No clock-in view identified."}</p>
      <p>{uses.attendance[1]}</p>
    </div>:<div className={s.tip}><strong>{uses[use][0]}</strong><p>{uses[use][1]}</p></div>}
   </Section>
   <section id="plan-list" tabIndex={-1} aria-label="Camera shortlist">
    <div className={s.tools}>
     <label>Find a camera<input type="search" placeholder="Name, area or channel" value={query} onChange={e=>{search(e.target.value);go(0)}}/></label>
     <label>Recorder<select aria-label="Recorder" value={device} onChange={e=>{choose(e.target.value);go(0)}}><option value="">All recorders</option>
      {plan.site.recorders.map((r,i)=><option key={r.id} value={r.id}>R{i+1} · {r.name} ({r.cameras.length})</option>)}</select></label>
     <label>Show<select aria-label="Show" value={filter} onChange={e=>{pick(e.target.value);go(0)}}>{Object.entries(statuses).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
     <button className="ow-btn quiet small" onClick={reset}>Reset filters</button>
    </div>
    <p className={s.count} role="status">{visible.length?("Showing "+(page*10+1)+"–"+(page*10+slice.length)+" of "+visible.length+" cameras"):"No matching cameras. Reset filters to see all views."}</p>
    {slice.map(c=><Camera key={c.id} c={c} site={site}/>)}
    {visible.length>10&&<nav className={s.pager} aria-label="Camera pages">
      <button className="ow-btn quiet" disabled={page===0} onClick={()=>move(page-1)}>Previous</button>
      <span>Page {page+1} of {Math.ceil(visible.length/10)}</span>
      <button className="ow-btn quiet" disabled={(page+1)*10>=visible.length} onClick={()=>move(page+1)}>Next</button>
    </nav>}
   </section>
  </>}
 </div>
}

function Camera({c,site,expanded=false}){
 const label="R"+c.number+" · Channel "+c.channel;
 const selected=c.monitored?"Selected":"Not selected";
 return <details className={s.camera} open={expanded||undefined}>
  <summary>
   <span><small>{label}</small><strong>{c.name}</strong></span>
   <span>{c.labels.map(k=>uses[k][0]).join(" · ")}</span>
   <span>{selected}<small>{imageText[c.imageState]}</small></span>
  </summary>
  <div className={s.details}>
   <p>{c.device} · {c.connected==null?"Connection unconfirmed":c.connected?"Recorder connected":"Check connection"}{c.staleSync?" · Inventory freshness unconfirmed":""}</p>
   {c.restricted?<p>This view is restricted. No measurement is suggested.</p>:<>
    {c.labels.includes("attendance")&&<p><b>{c.clock?"Possible clock-in point":"Supporting view"}</b> · Confirm the terminal and queue are visible. Match its time to the register before reviewing discrepancies.</p>}
    <p>Saved area · {c.purpose&&c.purpose!=="custom"?String(c.purpose).replaceAll("_"," "):"Not specified"}</p>
    {c.mismatch&&<Notice tone="warn">This camera is marked as reception. Confirm the clock-in location before relying on this view.</Notice>}
    {c.labels.map(k=><p key={k}>{uses[k][1]}</p>)}
    <p><b>Saved rules</b> · {!c.rules?"Unavailable":!c.rules.length?"None configured":c.rules.map(r=>ruleName(r)+(r.enabled?" (enabled)":" (paused)")).join(", ")}</p>
    {!c.activity&&<p>Measurements unconfirmed.</p>}
    <nav className="ow-next" aria-label={"Actions for "+label}>
      {c.canEdit&&<a href={link("/analytics/studio/",site,{camera:c.id})}>Review rules for {label}</a>}
      <a href={link("/setup/",site,{step:"cameras",camera:c.id})}>Review camera and area</a>
      {c.labels.includes("attendance")&&<a href={link("/people/",site)+"#staff-source"}>Check attendance source</a>}
      {c.labels.includes("visitors")&&<a href={link("/people/",site)+"#recorded-visits"}>Check registered visits</a>}
    </nav>
   </>}
  </div>
 </details>
}

const imageText={recent:"Seen in 24h",older:"Over 24h old",unknown:"Coverage unknown",restricted:"Review restricted"};
function ChannelMap({plan,site}){
 const [active,pick]=useState(null);
 return <details className={s.map} onToggle={e=>{if(!e.currentTarget.open)pick(null)}}>
  <summary>Camera map · {plan.rows.length} channels</summary>
  <div className={s.legend}>{Object.entries(imageText).map(([key,label])=>
    <span key={key} data-image={key}>{label}</span>)}</div>
  {recorderMap(plan).map(g=>{
    const chosen=g.channels.find(c=>c.id===active);
    return <section key={g.id} aria-label={"Recorder "+g.number+" channels"}>
     <div className={s.caption}>
      <strong>R{g.number} · {g.name||"Recorder"}</strong>
      <span>{g.connection===null?"Connection unknown":g.connection?"Connected":"Disconnected"}{g.stale?" · Check connection":""}</span>
     </div>
     {g.channels.length?<small>{g.selected} of {g.channels.length} selected · {g.eligible?g.recent+" of "+g.eligible+" eligible views recent":"No eligible views"}</small>:<small>No channels mapped</small>}
     <div className={s.tiles}>{g.channels.map(c=>
      <button type="button" key={c.id} data-image={c.imageState} aria-pressed={active===c.id}
       aria-label={"R"+g.number+" channel "+c.channel+" · "+c.name+" · "+imageText[c.imageState]+" · "+(c.monitored?"Selected":"Not selected")}
       title={c.name} onClick={()=>pick(chosen===c?null:c.id)}>{c.channel}</button>)}</div>
     {chosen&&<Camera key={chosen.id} site={site} c={chosen} expanded/>}
    </section>
  })}
 </details>
}
