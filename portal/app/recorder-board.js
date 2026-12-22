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
  if(d.sites.some(s=>s.recorders?.flatMap(r=>r?.cameras||[]).reduce((n,c)=>n+(c?.open||0),0)>s.open))return false;
  return d.sites.every(s=>s.tenant_id&&s.customer&&s.site&&count(s.open)&&count(s.unassigned)&&unique(s.recorders)&&s.recorders.every(r=>{
    const inputs=r.cameras?.map?.(c=>String(c?.physical||c?.channel||"").trim());
    if(!inputs||inputs.some(x=>!x)||new Set(inputs).size!==inputs.length||
       (r.site_id!=null&&r.site_id!==s.site_id)||(r.tenant_id!=null&&r.tenant_id!==s.tenant_id)||seen.has(r.id)||!unique(r.cameras)||!r.name||new Set(r.cameras.map(c=>String(c.channel))).size!==r.cameras.length)return false;
    seen.add(r.id);
    return r.cameras.every(c=>{
      if((c.recorder_id!=null&&c.recorder_id!==r.id)||(c.site_id!=null&&c.site_id!==s.site_id)||(c.tenant_id!=null&&c.tenant_id!==s.tenant_id)||!count(c.open)||!c.channel||seen.has(c.id)||typeof c.monitored!=="boolean")return false;
      seen.add(c.id);return true;
    });
  }));
}
const stamp=v=>Number.isFinite(Date.parse(v))?new Date(v).toLocaleString():"Unknown";
export default function RecorderBoard({site=null,preview=false}){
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
  const retained=c=>!c.excluded&&Number.isFinite(age(c.capture))&&age(c.capture)>=0;
  const recent=c=>retained(c)&&age(c.capture)<=86400000;
  const gap=c=>c.monitored&&c.expected!==false&&!c.excluded&&(!retained(c)||age(c.capture)>86400000);
  const status=r=>r.checked&&age(r.checked)>900000?"stale":!r.checked||!Number.isFinite(age(r.checked))||age(r.checked)<0||typeof r.connected!=="boolean"?"unknown":r.connected?"connected":"offline";
  const unmatched=s=>s.open-s.recorders.flatMap(r=>r.cameras).reduce((n,c)=>n+c.open,0);
  const siteMatch=s=>[s.customer,s.site].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const visible=(s,r,c)=>[s.customer,s.site,r?.name,c?.name,c?.channel,c?.physical].join(" ").toLowerCase().includes(query.trim().toLowerCase())&&
    (filter==="all"||filter==="recent-unmonitored"&&c&&!c.monitored&&recent(c)||filter==="connection"&&r&&status(r)!=="connected"||filter==="alerts"&&c&&c.open>0||filter==="capture"&&c&&gap(c)||filter==="unmonitored"&&c&&!c.monitored);
  const rows=sites.map(s=>({...s,shown:s.recorders.map(r=>({...r,shown:r.cameras.filter(c=>visible(s,r,c))})).filter(r=>r.shown.length||!r.cameras.length&&visible(s,r))})).filter(s=>s.shown.length||siteMatch(s)&&(filter==="alerts"&&unmatched(s)>0||!s.recorders.length&&filter==="all"||filter==="unassigned"&&s.unassigned>0));
  const matches=rows.flatMap(s=>s.shown).flatMap(r=>r.shown);
  return <section className="ow-card" aria-label="Recorder inventory" style={{padding:16,overflowWrap:"anywhere"}}>
    <h2>{site?"Recorders and saved channels":"Customer equipment"}</h2>
    {site?<><p>{cams.filter(c=>c.monitored).length} of {cams.length} cameras selected · {all.filter(r=>status(r)==="connected").length} of {all.length} recorders connected</p>
     <p>{cams.filter(recent).length} cameras with a view available in the past 24 hours · {cams.filter(c=>!c.monitored&&recent(c)).length} of those are not monitored.</p>
     <p>{cams.filter(gap).length} coverage gaps · {cams.filter(c=>c.excluded).length} restricted cameras</p>
     <p className="ow-muted">Checked {stamp(as_of)} in your local time. Confirm recording separately.</p>
     <a href={withSite("/site-health/",site)}>Check connection and recording</a></>:<>
    <p>{new Set(sites.map(s=>s.tenant_id)).size} customers · {sites.length} sites · {all.length} recorders · {cams.length} mapped cameras · {cams.filter(c=>c.monitored).length} monitored · {sites.reduce((n,s)=>n+s.open,0)} unresolved alerts</p>
    <p>{all.filter(r=>status(r)==="connected").length} connected · {all.filter(r=>status(r)==="offline").length} connection issues · {all.filter(r=>status(r)==="stale").length} stale · {all.filter(r=>status(r)==="unknown").length} unknown</p>
    <p>{cams.filter(retained).length} with saved images · {cams.filter(gap).length} capture gaps · {cams.filter(c=>c.excluded).length} excluded from image review · {sites.reduce((n,s)=>n+s.unassigned,0)} cameras without an active recorder link</p>
    <p>{cams.filter(recent).length} with a saved image in the past 24 hours · {cams.filter(c=>!c.monitored&&recent(c)).length} of those are not monitored. Check recorder playback separately.</p>
    <p className="ow-muted">All sites in scope · checked {stamp(as_of)} in your local time. Discovery counts reflect the last successful sync. A saved channel can be unmonitored. Check capture flags monitored channels with no saved image in 24 hours. Confirm hardware totals with the installer.</p>
    </>}
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}>
      <input type="search" style={{minWidth:0,maxWidth:"100%"}} aria-label="Find equipment" placeholder="Customer, site, recorder or camera" value={query} onChange={e=>search(e.target.value)}/>
      <select style={{maxWidth:"100%"}} aria-label="Equipment filter" value={filter} onChange={e=>pick(e.target.value)}>
        <option value="all">All channels</option><option value="recent-unmonitored">{site?"Recent view without monitoring":"Recent image without monitoring"}</option><option value="unassigned">Missing recorder link</option><option value="connection">Offline or unknown</option><option value="capture">{site?"Coverage gaps":"Check capture"}</option><option value="unmonitored">Not monitored</option><option value="alerts">Unresolved alerts</option>
      </select>{retry}
    </div>
    <p role="status">Showing {rows.length} {rows.length===1?"site":"sites"} · {rows.reduce((n,s)=>n+s.shown.length,0)} recorders · {matches.length} mapped channels · {matches.reduce((n,c)=>n+c.open,0)} alerts on shown channels</p>
    {(filter!=="all"||query)&&<button type="button" className="ow-btn quiet small" onClick={()=>{pick("all");search("")}}>Clear equipment filters</button>}
    {!rows.length&&<p>{sites.length?"No equipment matches these filters.":"No sites available."}</p>}
    {rows.map(s=><section key={s.site_id} style={{borderTop:"1px solid currentColor",paddingBlock:10}}>
      <h3>{s.customer} / {s.site}</h3>
      <p>{s.shown.length} of {s.recorders.length} recorders shown · {s.open} unresolved alerts · {s.unassigned} cameras without an active recorder link</p>
      {s.open>0&&(site?<a className="ow-btn quiet small" href={withSite("/incidents/?queue=unresolved",site)}>View unresolved incidents · 90 days</a>:<details>
        <summary>Trace unresolved alerts</summary>
        <p>All open and acknowledged incidents for this site, including older incidents. Customer notifications show open incidents only. Incident evidence stays in the authorized customer workspace.</p>
        <ul>{s.recorders.filter(r=>r.cameras.some(c=>c.open)).map(r=><li key={r.id}>{r.name} · {r.cameras.reduce((n,c)=>n+c.open,0)} unresolved
          <ul>{r.cameras.filter(c=>c.open).map(c=><li key={c.id}>Input {c.physical||c.channel} · {c.name||"Unnamed camera"} · {c.open}</li>)}</ul>
        </li>)}{unmatched(s)>0&&<li>Outside mapped channels · {unmatched(s)}</li>}</ul>
      </details>)}
      {unmatched(s)>0&&<p>{unmatched(s)} unresolved alerts outside the mapped channels. Check site alerts before relying on camera totals.</p>}
      {!preview&&<a className="ow-btn quiet small" href={site?withSite("/setup/?step=cameras",site):"/admin/tenants/?"+new URLSearchParams({tenant:s.tenant_id,site:s.site_id,tab:"sites"})}>{site?"Review camera choices":"Open site equipment"}</a>}
      {!s.recorders.length&&<p>No configured recorder. Check installation before assuming there are no cameras.</p>}
      {s.shown.map(r=><details key={r.id} style={{paddingBlock:12,borderBottom:"1px solid #8885"}}>
        <summary style={{cursor:"pointer"}}><strong>{r.name}</strong> · {r.primary?"Primary":"Secondary"} · {({connected:"Connected",offline:"Connection issue",stale:"Stale connection check",unknown:"Connection unknown"})[status(r)]} · {r.shown.length} of {r.cameras.length} saved channels · {r.cameras.filter(c=>c.monitored).length} monitored · {site?r.cameras.filter(gap).length+" coverage gaps":r.cameras.filter(recent).length+" channels with recent images"}</summary>
        {r.sync&&Number.isFinite(age(r.sync))&&age(r.sync)>86400000&&<p>{site?"Camera list is over a day old. Confirm the current list before making changes.":"Inventory is over a day old. A recent connection check does not confirm a new channel scan."}</p>}
        {site?<p>Last checked {stamp(r.checked)} · Camera list updated {stamp(r.sync)} · {count(r.discovered)?r.discovered+" found":"Camera total unconfirmed"}</p>:<p>Recorder {r.id} · Last check {stamp(r.checked)} · Last sync {stamp(r.sync)} · {count(r.discovered)?r.discovered+" discovered":"Discovery count unknown"} · {r.cameras.filter(c=>c.monitored).length} monitored · {r.cameras.filter(c=>c.expected===true).length} marked signal expected · {r.cameras.filter(c=>c.expected==null).length} signal expectations unknown · {r.cameras.filter(retained).length} with saved images · {r.cameras.filter(c=>c.excluded).length} excluded from image review · {r.cameras.filter(gap).length} capture gaps</p>}
        {count(r.discovered)&&r.discovered!==r.cameras.length&&<p>{site?"The camera list differs from the recorder. Confirm the connections before changing monitoring.":"Discovery differs from saved channels. Check profiles and recorder mapping before changing monitoring."}</p>}
        {r.shown.map(c=><div key={c.id} style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",gap:6,paddingBlock:10}}>
          <strong>Channel {c.physical||c.channel} · {c.name||"Unnamed camera"}</strong>
          <span>{c.monitored?"Monitored":"Not monitored"} · {c.expected==null?"Signal expectation unknown":c.expected?"Signal expected":"Signal not expected"} · {c.open} unresolved alerts</span>
          {site&&c.open>0&&<a href={withSite("/incidents/?queue=unresolved&camera="+encodeURIComponent(c.id),site)}>Review channel {c.physical||c.channel} incidents · 90 days</a>}
          {site?<span>{c.excluded?"Restricted view":gap(c)?"Coverage gap · check connection":retained(c)?"Last available view "+stamp(c.capture):"Coverage unconfirmed"}</span>:<span>{c.excluded?"Image review excluded":retained(c)?"Latest saved image "+stamp(c.capture):"No retained image confirmed"}{gap(c)?" · Check capture":""}</span>}
        </div>)}
      </details>)}
    </section>)}
  </section>
}
