"use client";
import {useState} from "react";
import {inventory,filterList} from "./inventory.mjs";
import s from "./cameras.module.css";

export default function Inventory({ctx,site,recorders}){
 const [device,choose]=useState(""),[status,show]=useState(""),[query,search]=useState(""),[page,go]=useState(0);
 const data=inventory(ctx,site,recorders);
 if(!data)return <p role="status">Camera list unavailable. <button className="ow-btn quiet" onClick={()=>location.reload()}>Retry</button></p>;
 const {list,devices}=data;
 const visible=filterList(list,device,status,query),start=page*12;
 const statuses=["Online","Offline","Unconfirmed","No signal","Not monitored","Needs attention"];
 const update=fn=>e=>{go(0);fn(e.target.value)};
 const move=n=>{go(n);document.getElementById("camera-list-title")?.focus()};
 return <section className={s.inventory} aria-label="Camera inventory">
 <h2 id="camera-list-title" tabIndex={-1}>All cameras · {list.length}</h2>
 <p>{devices.length} recorders · {list.filter(c=>c.signal!=="Not monitored").length} monitored. Adding a camera does not start analytics.</p>
 <div className={s.tools}>
 <label>Recorder<select value={device} onChange={update(choose)}><option value="">All recorders</option>{devices.map(r=><option key={r.id} value={r.id}>{r.name} ({r.count})</option>)}</select></label>
 <label>Camera status<select value={status} onChange={update(show)}><option value="">All statuses</option>{statuses.map(k=><option value={k} key={k}>{k} ({filterList(list,device,k,"").length})</option>)}</select></label>
 <label>Find camera<input type="search" placeholder="Name or channel" value={query} onChange={update(search)}/></label>
 <button className="ow-btn quiet" onClick={()=>{choose("");search("");show("");go(0)}}>Reset</button>
 </div>
 <p role="status">{visible.length?(start+1)+"–"+Math.min(start+12,visible.length)+" of "+visible.length:"No cameras match"}</p>
 <ul>{visible.slice(start,start+12).map(c=><li key={c.id}><strong>{c.name}</strong><span>{c.device} · Channel {c.channel}</span><span data-state={c.signal}>{c.signal}</span></li>)}</ul>
 {visible.length>12&&<div className={s.tools}><button className="ow-btn quiet" disabled={!page} onClick={()=>move(page-1)}>Previous</button><button className="ow-btn quiet" disabled={start+12>=visible.length} onClick={()=>move(page+1)}>Next</button></div>}
 </section>
}
