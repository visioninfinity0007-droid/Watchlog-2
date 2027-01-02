"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {factoryConfig,setupSteps} from "./factory-setup.mjs";
import {validCalendar} from "./calendar-model.mjs";
import styles from "./settings.module.css";

export default function FactorySetup({site,calendar}){
 const [attempt,recheck]=useState(0);
 const [state,set]=useState(null);
 const current=calendar?.site===site?calendar:null;
 const date=current&&!current.error&&validCalendar(current.data,site)?current.data.local_date:null;
 useEffect(()=>{
   let live=true;
   if(!current)return;
   (async()=>{
     const read=async(name,args)=>{try{const r=await supabase().rpc(name,args);return r.error?null:r.data}catch{return null}};
     const studio=await read("wl_analytics_studio",{});
     const config=factoryConfig(studio,site);
     if(!live)return;
     if(!config){if(!studio)set({site,current,attempt,error:true});return;}
     const staff=null;
     if(live)set({site,current,config,staff,attempt});
   })();
   return()=>{live=false};
 },[site,current,date,attempt]);
 useEffect(()=>{
   if(state?.site===site&&state.current===current&&location.hash==="#operating-calendar")
     document.getElementById("operating-calendar")?.scrollIntoView();
 },[current,state,site]);
 if(!current||state?.site!==site||state.current!==current||state.attempt!==attempt)return null;
 if(state.error)return <button type="button" className="ow-btn quiet small" onClick={()=>recheck(n=>n+1)}>Retry site settings</button>;
 const rows=setupSteps(site,state.config,current.error?null:current.data,state.staff).filter(r=>r.label==="Hours & shifts");
 rows.push({label:"Camera inventory",status:"Review connections",href:"/control-room/?site="+encodeURIComponent(site)},...["dispatch","vehicles"].map(area=>({label:area==="dispatch"?"Loading & dispatch":"Vehicles & parking",status:"Plan coverage",href:"/factory/?"+new URLSearchParams({site,area})})));
 const href=path=>path+"?"+new URLSearchParams({site});
 return <section className={styles.setup} aria-label="Factory setup">
   <header><h2>Factory setup</h2><button type="button" className="ow-btn quiet small" onClick={()=>recheck(n=>n+1)}>Refresh setup</button></header>
   <div>{rows.map(r=><a key={r.label} href={r.href} data-state={r.tone}>
    <span>{r.label}</span><strong>{r.status}</strong><span aria-hidden="true">›</span>
   </a>)}</div>
   <nav aria-label="Factory settings links">
    <a href={href("/business-profile/")}>Business profile</a>
    <a href={href("/reports/delivery/")}>Report delivery</a>
    <a href={href("/site-health/")}>Site health</a>
    <a href={href("/home/")}>Factory overview</a>
   </nav>
 </section>
}
