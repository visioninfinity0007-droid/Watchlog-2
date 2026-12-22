"use client";
import {supabase} from "../../lib/supabase";
import {useEffect,useState} from "react";
import {hourlySeries,dailyBars} from "./factory-series.mjs";
import s from "./daily-brief.module.css";

const hourLabel=h=>String(h).padStart(2,"0")+":00";
export function Activity({values,date,retry}){
 const [hour,pick]=useState(null);
 const [half,show]=useState(null);
 const peak=Math.max(0,...(values||[]));
 const focus=hour??(peak?values.indexOf(peak):Math.max(0,values?.findIndex(n=>n!==null)??0));
 const offset=half??(focus>=12?12:0);
 const value=values?.[focus];
 return <section className={s.chart} aria-label="Hourly camera activity">
  <div className={s.bar}><h2>Activity by hour</h2>
   {values?.some(n=>n!==null)&&<div className={s.switcher}>{[0,12].map(h=>
    <button key={h} type="button" aria-pressed={offset===h} onClick={()=>{
      const slice=values.slice(h,h+12),max=Math.max(0,...slice);
      show(h);pick(h+Math.max(0,slice.indexOf(max)));
    }}>{h?"PM":"AM"}</button>)}</div>}
  </div>
  {!values?<p>Activity unavailable. <button type="button" className="ow-btn quiet small" onClick={retry}>Retry</button></p>:
   !values.some(n=>n!==null)?<p>No observations for this date.</p>:<>
   <div className={s.readout} aria-live="polite">
    <strong>{hourLabel(focus)} · {value===null?"No record":value.toLocaleString("en")+" grouped sightings"}</strong>
    <span>{values.filter(n=>n!==null).length} / 24 hours recorded</span>
   </div>
   <div className={s.plot}>{values.slice(offset,offset+12).map((n,i)=>{
     const h=offset+i;
     return <button type="button" key={h} aria-pressed={h===focus} aria-label={hourLabel(h)+(n===null?" no record":" "+n+" grouped sightings")} onClick={()=>pick(h)}>
      <span>{n===null?"—":n<1000?n:""}</span>
      <span className={s.track}>{n===null?<i className={s.missing}/>:<i style={{height:n?Math.max(2,n/peak*100)+"%":"0%"}}/>}</span>
      <span>{String(h).padStart(2,"0")}</span>
     </button>
   })}</div>
   <p>{date} · Site time · Sightings can repeat across hours. Attendance comes from the register.</p>
  </>}
 </section>
}
export function RegisterBars({days}){
 const points=dailyBars(days);
 return <section className={s.weekChart} aria-label="Verified records by date">
  {[["attendance","Staff present","%"],["visits","Reviewed visits",""]].map(([key,label,suffix])=>{
    const max=key==="attendance"?100:Math.max(1,...points.map(p=>p[key]));
    if(!points.some(p=>p[key]!==null))return <p key={key}>{label} · No verified days</p>;
    return <figure key={key}><figcaption>{label}</figcaption>
     <div className={s.weekBars}>{points.map(p=><div key={p.date}>
      <span>{p[key]===null?"—":p[key]+suffix}</span>
      <span className={s.track}>{p[key]===null?<i className={s.missing}/>:<i style={{height:p[key]/max*100+"%"}}/>}</span>
      <span>{p.date.slice(5).replace("-","/")}</span>
     </div>)}</div>
    </figure>
  })}
 </section>
}

export function HomeActivity({site,timezone}){
 const [attempt,reload]=useState(0);
 const [data,set]=useState(null);
 let day;
 try{
   if(timezone)day=new Intl.DateTimeFormat("sv-SE",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 }catch{}
 useEffect(()=>{
   if(!day||!site)return;
   let live=true;
   (async()=>{
     let values=null;
     try{
       const response=await supabase().rpc("wl_my_headcount",{p_site_id:site,p_date:day});
       if(!response.error)values=hourlySeries(response.data,site,day);
     }catch{}
     if(live)set({site,day,attempt,values});
   })();
   return()=>{live=false};
 },[site,day,attempt]);
 if(!day)return <p role="status">Check the site time zone to view activity.</p>;
 if(data?.day!==day||data.site!==site||data.attempt!==attempt)return <p role="status">Loading activity…</p>;
 return <div className={s.overview}><Activity key={day} date={day} values={data.values} retry={()=>reload(n=>n+1)}/></div>;
}
