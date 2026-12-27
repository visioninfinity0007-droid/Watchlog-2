"use client";
import {useState} from "react";
import {visitGroups,visitPage,visitKinds} from "./visit-groups.mjs";
import s from "./daily-brief.module.css";

export function VisitBars({records,kind,choose,register}){
 const groups=visitGroups(records);
 if(!groups.length)return null;
 return <figure className={s.gate} aria-label="Visits by category">
   <figcaption>Registered visits · <span>Amber marks missing departures</span></figcaption>
   {groups.map(g=>{
     const label=g.label+", "+g.count+" recorded, "+g.pending+" missing departures";
     const content=<><span>{g.label}</span><strong>{g.count}</strong>
       <span className={s.gateBar} aria-hidden="true">
        <i style={{width:100*(g.count-g.pending)/records.length+"%"}}/>
        <i style={{width:100*g.pending/records.length+"%"}}/>
       </span>
       {g.pending>0&&<small>{g.pending} missing</small>}</>;
     return register?<a key={g.key} aria-label={label} href={register+"&category="+g.key+"#recorded-visits"}>{content}</a>:
      <button type="button" key={g.key} aria-label={label} aria-pressed={kind===g.key} onClick={()=>choose(kind===g.key?"":g.key)}>{content}</button>;
   })}
 </figure>
}

export function VisitList({scope,busy,depart,format}){
 const [filters,update]=useState(()=>{
   const q=new URLSearchParams(location.search),k=q.get("category");
   return {kind:q.getAll("category").length===1&&Object.hasOwn(visitKinds,k)&&q.get("site")===scope.site_id&&q.get("date")===scope.date?k:"",
     pending:false,query:"",page:0};
 });
 const {kind,pending,query}=filters;
 const {items,matched,index,pages}=visitPage(scope.records,filters);
 function change(patch){
   if(Object.hasOwn(patch,"kind")){
     const url=new URL(location.href);
     if(patch.kind){url.searchParams.set("site",scope.site_id);url.searchParams.set("date",scope.date);url.searchParams.set("category",patch.kind)}
     else url.searchParams.delete("category");
     history.replaceState(null,"",url.pathname+url.search+url.hash);
   }
   update(prev=>({...prev,page:0,...patch}));
 }
 return <div className={s.gateList}>
  <label className="wl-category">Filter visits
    <select disabled={busy} value={kind} onChange={e=>change({kind:e.target.value})}>
      <option value="">All categories</option>
      {Object.entries(visitKinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}
    </select>
  </label>
  {!scope.records.length?<div role="status"><strong>{kind?visitKinds[kind]+" · ":""}No visit records for this date.</strong>
    <p>{scope.date} · Arrivals are unconfirmed.</p>
    {kind&&<button type="button" className="ow-btn quiet" onClick={()=>change({kind:""})}>Clear filters</button>}
  </div>:<>
  <VisitBars records={scope.records} kind={kind} choose={kind=>change({kind})}/>
  <div className="ow-next">
   <label className="ow-field">Visit reference<input type="search" autoComplete="off" value={query} onChange={e=>change({query:e.target.value})}/></label>
   <button type="button" className="ow-btn quiet" aria-pressed={pending} onClick={()=>change({pending:!pending})}>{pending?"Show all departures":"Show missing departures"}</button>
   {(query||kind||pending)&&<button type="button" className="ow-btn quiet" onClick={()=>change({kind:"",query:"",pending:false})}>Clear filters</button>}
  </div>
  <p role="status">{kind?visitKinds[kind]+" · ":""}{matched?"Showing "+(index*10+1)+"–"+(index*10+items.length)+" of "+matched:pending&&!scope.open_visits?"Every listed visit has a departure.":"No matching visits."}</p>
  </>}
  {items.length>0&&<ul>{items.map(r=><li key={r.id}>
   <div><strong>{visitKinds[r.category]}</strong><small>{r.id}</small></div>
   <div>Arrived <time dateTime={r.arrived_at}>{format(r.arrived_at,scope.timezone)}</time></div>
   <div>{r.departed_at?<>Departed <time dateTime={r.departed_at}>{format(r.departed_at,scope.timezone)}</time></>:<>Departure missing
    {scope.status!=="closed"&&<button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>depart(r.id)}>Record departure</button>}</>}</div>
  </li>)}</ul>}
  {pages>1&&<nav className="ow-next" aria-label="Visit pages">
   <button type="button" className="ow-btn quiet" disabled={!index} onClick={()=>change({page:index-1})}>Previous</button>
   <span>Page {index+1} of {pages}</span>
   <button type="button" className="ow-btn quiet" disabled={index+1>=pages} onClick={()=>change({page:index+1})}>Next</button>
  </nav>}
 </div>
}
