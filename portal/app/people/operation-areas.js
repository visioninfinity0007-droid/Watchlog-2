"use client";
import {useState} from "react";
import {operationAreas} from "./operation-areas.mjs";
import s from "./daily-brief.module.css";

const images={recent:"Within 24h",older:"Over 24h old",unknown:"Coverage unknown"};
export default function OperationAreas({board,site,timezone,retry}){
 const [issuesOnly,filter]=useState(false);
 const areas=operationAreas(board);
 const link=(path,extra={})=>path+"?"+new URLSearchParams({site,...extra});
 let stamp;
 try{
   if(timezone&&Number.isFinite(board?.asOf))stamp=new Intl.DateTimeFormat("en-GB",{timeZone:timezone,day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(board.asOf);
 }catch{}
 const shown=areas?.filter(a=>!issuesOnly||a.status!=="Recent coverage");
 return <section id="operations" aria-label="Operations coverage">
  <div className={s.bar}><h2>Operations</h2><a href={link("/analytics/cameras/")}>Camera plan</a></div>
  {!areas?<p role="status">Camera status unavailable. <button type="button" className="ow-btn quiet small" onClick={retry}>Retry cameras</button></p>:<>
   <p>{board.runtime===false?"Business analytics are off":board.runtime===true?"Analytics enabled · totals unverified":"Analytics status unknown"}</p>
   <div className={s.bar}>
     <span>{stamp?"Camera check · "+stamp+" site time":"Check time unavailable"}</span>
     <button type="button" className="ow-btn quiet small" aria-pressed={issuesOnly} onClick={()=>filter(x=>!x)}>{issuesOnly?"Show all areas":"Needs checks"}</button>
   </div>
   {!shown.length&&<p role="status">Recent coverage across all listed areas. Activity remains unconfirmed.</p>}
   {shown.map(a=><details key={a.key} className={s.area}>
    <summary>
     <strong>{a.label}</strong>
     <span>{a.status}</span>
     {a.total>0&&<span className={s.areaLine}>
      <span className={s.areaMeter} aria-hidden="true">
       {[a.recent,a.old,a.unknown].map((n,i)=><i key={i} style={{width:(100*n/a.total)+"%"}}/>)}
      </span>
      <small>{a.selected} / {a.total} selected{a.selected>0?" · "+a.recent+" recent":""}</small>
     </span>}
    </summary>
    <div className={s.areaMore}>
     {a.views.map(c=><div key={c.id}>
       <b>{c.name}</b><span>{c.device} · Ch {c.channel}</span>
       <span>{images[c.imageState]||images.unknown}{c.connected===false?" · Disconnected":c.connected==null?" · Connection unknown":c.stale?" · Check connection":""}</span>
     </div>)}
     {a.selected>0&&<p>{a.rules===null?"Rule status unavailable":a.rules+" with enabled rules"} · Recent means within 24h.</p>}
     <p>Verify activity against the {a.source.toLowerCase()}.</p>
     <nav className={s.links} aria-label={a.label+" checks"}>
       <a href={link("/analytics/cameras/",{use:a.key})}>Review {a.label.toLowerCase()} cameras</a>
       {(a.offline||a.verify||a.unknown>0||a.old>0)&&<a href={link("/site-health/")}>Check connection</a>}
     </nav>
    </div>
   </details>)}
  </>}
 </section>
}
