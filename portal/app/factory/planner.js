"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "../owner/ui";
import {offers,states,validPlan,quote} from "./modules.mjs";
import s from "./planner.module.css";

export function Planner({site,area,plan,href,date,shift,tz}){
 const [page,go]=useState(0);
 const offer=offers[area],rows=plan?.rows||[];
 const [saved,set]=useState(null),[choices,change]=useState([]),[busy,wait]=useState(true),[msg,say]=useState(""),[filter,find]=useState("");
 async function read(write,alive=()=>true){
  wait(true);say("");
  try{
   const args={p_site:site,p_module:area};
   if(write)Object.assign(args,{p_expected:saved.revision,p_choices:choices});
   const {data,error}=await supabase().rpc("wl_module_plan",args);
   if(!alive())return;
   if(error||!validPlan(data,site,area,rows))throw Error();
   set(data);change(data.choices);say(write?"Camera plan saved. Monitoring and billing are unchanged.":"");
  }catch{if(alive()&&!write){set(null);change([])}if(alive())say(write?"Changes could not be confirmed. Reload the saved plan before trying again.":"Saved plan unavailable. Check your connection and retry.")}
  finally{if(alive())wait(false)}
 }
 useEffect(()=>{let alive=true;if(plan)read(false,()=>alive);else wait(false);return()=>{alive=false}},[plan,site,area]);
 const list=rows.filter(c=>!c.restricted);
 const hints=list.filter(c=>c.labels.includes(offer.hint));
 const matches=list.filter(c=>[c.name,c.device,"Channel "+c.channel].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
 const price=quote(saved,choices.length);
 const dirty=JSON.stringify(saved?.choices)!==JSON.stringify(choices);
 return <>
 <Section title={saved?states[saved.state]:busy?"Checking service":"Service status unavailable"}>
 <p>{offer.purpose}</p><p>{offer.check}</p>
 {saved?.state==="coming"&&<p>Prepare a camera plan now. Results need approved coverage and service access.</p>}
 <div className={s.summary}><div><strong>{plan?hints.length:"Unknown"}</strong>Possible views</div><div><strong>{saved?choices.length:"Unknown"}</strong>Selected</div><div><strong>{saved?saved.subscribed?"Active":"Check plan":"Unknown"}</strong>Base subscription</div></div>
 </Section>
 <Section title="Choose cameras and areas" action={<a href={href("/control-room/")}>Check cameras</a>}>
 {!plan?<Notice>Camera list unavailable. <button onClick={()=>location.reload()}>Retry</button></Notice>:<>
 <p>Possible matches use area names. Confirm the view before saving.</p>
 <div className={s.views}>{hints.map(c=><button type="button" key={c.id} onClick={()=>{find(c.name);go(0)}}>{c.name} · {c.device}</button>)}</div>
 <label className={s.search}>Find a camera<input type="search" value={filter} onChange={e=>{go(0);find(e.target.value)}} placeholder="Name, recorder or channel"/></label>
 {filter&&<button className="ow-btn quiet" onClick={()=>{go(0);find("")}}>Show all</button>}
 {!matches.length?<p>No matching cameras.</p>:<details open={!!filter||undefined}><summary>Choose from {matches.length} views</summary>
 {matches.slice(page*10,page*10+10).map(c=><label className={s.row} key={c.id}><span>{c.name}<small>{c.device} · Channel {c.channel} · {!c.monitored?"Outside monitoring":c.connected!==true?"Check recorder":!c.recent?"Check coverage":"Recently seen"}</small></span>
 <select value={choices.find(x=>x.camera===c.id)?.area||""} disabled={busy||!saved} onChange={e=>{const v=e.target.value;say("");change([...choices.filter(x=>x.camera!==c.id),...(v?[{camera:c.id,area:v}]:[])])}}>
 <option value="">Not selected</option>{offer.areas.map(a=><option key={a} value={a}>{a[0].toUpperCase()+a.slice(1)}</option>)}</select></label>)}
 {matches.length>10&&<div className={s.views}><button type="button" disabled={!page} onClick={()=>go(page-1)}>Previous</button><span role="status">Page {page+1} of {Math.ceil(matches.length/10)}</span><button type="button" disabled={(page+1)*10>=matches.length} onClick={()=>go(page+1)}>Next</button></div>}</details>}
 {choices.map(x=>{const c=list.find(c=>c.id===x.camera);return <div className={s.row} key={x.camera}><span>{c?.name} · {c?.device} · {x.area}<small>{!c?.monitored?"Outside monitoring · review camera selection":c.connected!==true?"Check recorder connection":!c.recent?"Check recent coverage":"Confirm field of view on site"}</small></span><button className="ow-btn quiet" disabled={busy} onClick={()=>{say("");change(choices.filter(y=>y!==x))}}>Remove</button></div>})}
 <div className={s.views}><button className="ow-btn" disabled={!saved||busy||!dirty} onClick={()=>read(true)}>Save plan</button>
 <button className="ow-btn quiet" disabled={busy} onClick={()=>read(false)}>Reload saved plan</button></div>
 <p role="status">{busy?"Checking plan…":msg||"Planning only. No charge or activation."}</p></>}
 </Section>
 <Section title="Subscription review">
 <p>{price?"Test estimate · "+price.currency+" "+price.base+" base + "+choices.length+" × "+price.rate+" = "+price.total:"Pricing has not been confirmed."}</p>
 <p>Only selected cameras are included. Purchase and activation are unavailable.</p>
 </Section>
 {plan&&<Activity {...{site,area,date,tz,shift,rows,href}} revision={saved?.revision}/>}
 </>
}

import {periods} from "./modules.mjs";
function Activity({site,area,date,tz,shift,rows,href,revision}){
 const [result,set]=useState(null),[version,retry]=useState(0),[camera,choose]=useState("");
 useEffect(()=>{
  let live=true;set(null);choose("");
  async function load(){
   try{
    const {data,error}=await supabase().rpc("wl_module_activity",{p_site:site,p_module:area,p_date:date});
    const all=!error&&periods(data,site,area,date,tz,rows);
    if(!all)throw Error();
    if(live)set({all,configured:data.configured});
   }catch{if(live)set({error:true})}
  }
  load();return()=>{live=false};
 },[site,area,date,tz,revision,version]);
 const shown=result?.all?.filter(r=>!camera||r.id===camera)||[];
 const time=n=>new Date(n).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit",timeZone:tz});
 return <Section title="Daily results">
 <p>{date} · Full day · {tz}{shift?" · Shift breakdown unavailable":""}</p>
 {!result?<p role="status">Checking activity…</p>:result.error?<Notice>Activity could not be confirmed. <button className="ow-btn quiet" onClick={()=>retry(n=>n+1)}>Retry results</button></Notice>:
 !result.configured?<p>No approved measurement for this area. Review camera selection and subscription status.</p>:!result.all.length?<p>Insufficient evidence to confirm activity for this day.</p>:<>
 <select className="ow-btn quiet" aria-label="Result camera" value={camera} onChange={e=>choose(e.target.value)}><option value="">All cameras</option>
 {[...new Map(result.all.map(p=>[p.id,p])).values()].map(p=><option key={p.id} value={p.id}>{p.name} · {p.device}</option>)}</select>
 <h3>Hours with vehicle activity · {new Set(shown.map(x=>x.h)).size}</h3>
 <div className={s.timeline} aria-label="Hours with recorded activity">{[...new Set(shown.map(x=>x.h))].sort((a,b)=>a-b).map(h=><span key={h}>{time(h)}</span>)}</div>
 <p>First and last sightings within each hour. These times do not indicate duration, vehicle totals or completed deliveries.</p>
 {shown.map(x=><div className={s.row} key={x.id+x.h}><span>{x.name} · {x.area}<small>{x.device} · {time(x.a)}{x.a!==x.b?" and "+time(x.b):""}</small></span>
 {x.incident?<a href={href("/incidents/?incident="+x.incident)}>Review incident</a>:<small>No linked incident</small>}</div>)}</>}
 <p>{area==="dispatch"?"Match loading times against signed dispatch slips.":"Check the gate register for arrivals and departures."}</p>
 <details><summary>What can this view confirm?</summary><p>{area==="dispatch"?"Activity near a bay may indicate a collection or delivery. Verify loading, quantities and departure against dispatch records.":"Visible traffic does not establish entry or exit counts, parking occupancy, plates or length of stay."}</p><p>Only cars and motorcycles are supported here. An hour without a finding may have gaps in coverage.</p></details>
 <a href={href("/reports/?view=yesterday")}>Open site report</a></Section>
}
