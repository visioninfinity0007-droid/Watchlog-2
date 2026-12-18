"use client";
import {useEffect,useState} from "react";
import {supabase} from "../lib/supabase";
import {withSite} from "./site-context";

const count=x=>Number.isSafeInteger(x)&&x>=0;
const unique=rows=>Array.isArray(rows)&&rows.every(x=>x?.id)&&new Set(rows.map(x=>x.id)).size===rows.length;
function validate(d,site){
  if(!Number.isFinite(Date.parse(d?.as_of))||!Array.isArray(d?.sites)||!unique(d.sites.map(x=>({id:x.site_id})))||
    (site&&(d.sites.length!==1||d.sites[0].site_id!==site)))return false;
  const seen=new Set();
  return d.sites.every(s=>s.tenant_id&&s.customer&&s.site&&count(s.open)&&count(s.unassigned)&&unique(s.recorders)&&s.recorders.every(r=>{
    if(seen.has(r.id)||!unique(r.cameras)||!r.name)return false;
    seen.add(r.id);
    return r.cameras.every(c=>{
      if(!count(c.open)||!c.channel||seen.has(c.id)||typeof c.monitored!=="boolean")return false;
      seen.add(c.id);return true;
    });
  }));
}
const stamp=v=>Number.isFinite(Date.parse(v))?new Date(v).toLocaleString():"Unknown";
export default function RecorderBoard({site=null}){
  const [rev,refresh]=useState(0),[state,set]=useState(null),[query,search]=useState(""),[filter,pick]=useState("all");
  useEffect(()=>{
    let live=true;set(null);
    (async()=>{try{
      const {data,error}=await supabase().rpc("wl_recorder_board",{p_site:site});
      if(error||!validate(data,site))throw Error();
      if(live)set({data,site});
    }catch{if(live)set({failed:true,site})}})();
    return()=>{live=false};
  },[site,rev]);
  const retry=<button type="button" className="ow-btn quiet small" onClick={()=>refresh(n=>n+1)}>{state?.failed?"Retry recorder inventory":"Refresh inventory"}</button>;
  if(!state||state.site!==site)return <p role="status">Checking recorder inventory…</p>;
  if(state.failed)return <p role="alert">Recorder inventory could not be verified. {retry}</p>;
  const {sites,as_of}=state.data;
  const all=sites.flatMap(s=>s.recorders),cams=all.flatMap(r=>r.cameras);
  const age=v=>Date.parse(as_of)-Date.parse(v);
  const gap=c=>c.monitored&&c.expected!==false&&!c.excluded&&(!c.capture||age(c.capture)>86400000);
  const visible=(s,r,c)=>[s.customer,s.site,r?.name,c?.name,c?.channel].join(" ").toLowerCase().includes(query.trim().toLowerCase())&&
    (filter==="all"||filter==="connection"&&r?.connected!==true||filter==="alerts"&&(c?c.open:s.open)>0||filter==="capture"&&c&&gap(c)||filter==="unmonitored"&&c&&!c.monitored);
  const rows=sites.map(s=>({...s,shown:s.recorders.map(r=>({...r,shown:r.cameras.filter(c=>visible(s,r,c))})).filter(r=>r.shown.length||!r.cameras.length&&visible(s,r))})).filter(s=>s.shown.length||!s.recorders.length&&visible(s));
  return <section className="ow-card" aria-label="Recorder inventory" style={{padding:16,overflowWrap:"anywhere"}}>
    <h2>{site?"Recorders and saved channels":"Customer equipment"}</h2>
    <p>{new Set(sites.map(s=>s.tenant_id)).size} customers · {sites.length} sites · {all.length} recorders · {cams.length} mapped cameras · {cams.filter(c=>c.monitored).length} monitored · {sites.reduce((n,s)=>n+s.open,0)} unresolved alerts</p>
    <p className="ow-muted">All sites in scope · checked {stamp(as_of)} in your local time. Discovery counts reflect the last successful sync. A saved channel can be unmonitored. Check capture flags monitored channels with no saved image in 24 hours. Confirm hardware totals with the installer.</p>
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}>
      <input type="search" style={{minWidth:0,maxWidth:"100%"}} aria-label="Find equipment" placeholder="Customer, site, recorder or camera" value={query} onChange={e=>search(e.target.value)}/>
      <select aria-label="Equipment filter" value={filter} onChange={e=>pick(e.target.value)}>
        <option value="all">All channels</option><option value="connection">Offline or unknown</option><option value="capture">Check capture</option><option value="unmonitored">Not monitored</option><option value="alerts">Unresolved alerts</option>
      </select>{retry}
    </div>
    {!rows.length&&<p>{sites.length?"No equipment matches these filters.":"No sites available."}</p>}
    {rows.map(s=><section key={s.site_id} style={{borderTop:"1px solid currentColor",paddingBlock:10}}>
      <h3>{s.customer} / {s.site}</h3>
      <p>{s.shown.length} of {s.recorders.length} recorders shown · {s.open} unresolved alerts · {s.unassigned} cameras without an active recorder link</p>
      <a className="ow-btn quiet small" href={site?withSite("/setup/?step=cameras",site):"/admin/tenants/?"+new URLSearchParams({tenant:s.tenant_id,site:s.site_id,tab:"sites"})}>{site?"Review camera choices":"Open site equipment"}</a>
      {!s.recorders.length&&<p>No configured recorder. Check installation before assuming there are no cameras.</p>}
      {s.shown.map(r=><details key={r.id} style={{paddingBlock:12,borderBottom:"1px solid #8885"}}>
        <summary style={{cursor:"pointer"}}><strong>{r.name}</strong> · {r.primary?"Primary":"Secondary"} · {r.connected===true?"Connected":r.connected===false?"Connection issue":r.checked&&age(r.checked)>900000?"Stale connection check":"Connection unknown"} · {r.shown.length} of {r.cameras.length} saved channels</summary>
        <p>Recorder {r.id} · Last check {stamp(r.checked)} · Last sync {stamp(r.sync)} · {count(r.discovered)?r.discovered+" discovered":"Discovery count unknown"} · {r.cameras.filter(c=>c.monitored).length} monitored · {r.cameras.filter(c=>c.expected===true).length} marked signal expected · {r.cameras.filter(c=>c.expected==null).length} signal expectations unknown · {r.cameras.filter(c=>!!c.capture).length} with saved images · {r.cameras.filter(c=>c.excluded).length} excluded from image review · {r.cameras.filter(gap).length} capture gaps</p>
        {count(r.discovered)&&r.discovered!==r.cameras.length&&<p>Discovery differs from saved channels. Check profiles and recorder mapping before changing monitoring.</p>}
        {r.shown.map(c=><div key={c.id} style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",gap:6,paddingBlock:10}}>
          <strong>Channel {c.channel} · {c.name||"Unnamed camera"}</strong>
          <span>{c.monitored?"Monitored":"Not monitored"} · {c.expected==null?"Signal expectation unknown":c.expected?"Signal expected":"Signal not expected"} · {c.open} unresolved alerts</span>
          <span>{c.excluded?"Image review excluded":c.capture?"Latest saved image "+stamp(c.capture):"No retained image confirmed"}{gap(c)?" · Check capture":""}</span>
        </div>)}
      </details>)}
    </section>)}
  </section>
}
