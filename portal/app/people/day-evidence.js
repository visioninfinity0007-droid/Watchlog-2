"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {dayEvidence} from "./day-evidence.mjs";
import s from "./daily-brief.module.css";

const labels={
 missing:"No report saved for this day",
 error:"Report check failed",
 unknown:"Saved report · results unconfirmed",
 empty:"Saved report · no operating observations",
 partial:"Saved report · incomplete day",
 reviewed:"Saved report · business results available",
 ineligible:"Saved report · business results unavailable"
};
export default function DayEvidence({site,date}){
 const [attempt,refresh]=useState(0),[result,set]=useState(null);
 useEffect(()=>{
   let active=true;
   (async()=>{
     let value={state:"error"};
     try{
       const {data,error}=await supabase().rpc("wl_my_report_snapshot",{p_site_id:site,p_date:date});
       if(!error)value=dayEvidence(data,site,date);
     }catch{}
     if(active)set({site,date,attempt,...value});
   })();
   return()=>{active=false};
 },[site,date,attempt]);
 const ready=result?.site===site&&result.date===date&&result.attempt===attempt;
 const report="/reports/?"+new URLSearchParams({site,date,view:"yesterday"});
 return <section className={s.proof} aria-label="Daily report evidence">
   <div className={s.bar}><h2>Daily report</h2>
    <button type="button" className="ow-btn quiet small" disabled={!ready} onClick={()=>refresh(n=>n+1)}>
     {ready&&result.state==="error"?"Retry report":"Check again"}</button>
   </div>
   <p role="status">{ready?labels[result.state]:"Checking saved report…"}</p>
   {ready&&<>
     {result.hours&&[["Qualified hours",result.hours],["Complete 15-minute periods",result.quarters]].map(([label,[n,total]])=>
       <div key={label} className={s.proofRow}>
        <span>{label}</span><strong>{n} / {total}</strong>
        <progress aria-label={label} value={n} max={total}/>
       </div>)}
     {result.calendar&&<p>Hours unconfirmed for this report. <a href={"/settings/?site="+encodeURIComponent(site)}>Check calendar</a></p>}
     {["empty","partial","missing","unknown"].includes(result.state)&&<p>Missing observations leave activity unknown.</p>}
   </>}
   <nav className={s.links} aria-label="Daily report sources">
    <a href={report}>Report for {date}</a>
    <a href={"/people/?"+new URLSearchParams({site,date})+"#recorded-visits"}>Visit register</a>
   </nav>
 </section>
}
