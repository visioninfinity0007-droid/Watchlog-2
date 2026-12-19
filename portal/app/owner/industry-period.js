"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {withSite} from "../site-context";
import {Section,Empty,Loading} from "./ui";
import {VisualPanel,VisualBars} from "./dashboard-visuals";
import {industryMetrics} from "./industry-measurements.mjs";

function dateKey(value){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const time=Date.parse(value+"T00:00:00Z");
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
function safeRows(data,siteId,days,end){
 if(data?.schema!=="room-occupancy-period-v2"||data.site_id!==siteId||
   typeof data.schedule_configured!=="boolean"||!Array.isArray(data.days)||data.days.length>days)return false;
 const scoped=r=>r&&typeof r==="object"&&!Array.isArray(r)&&(!("site_id" in r)||r.site_id===siteId);
 return (!data.end_date||data.end_date===data.days.at(-1)?.date)&&data.days.every((row,i)=>
   scoped(row)&&dateKey(row.date)&&row.date<=end&&(!i||row.date>data.days[i-1].date)&&Array.isArray(row.views)&&
   row.views.every(v=>scoped(v)&&(v.peak===null||Number.isFinite(v.peak)&&v.peak>=0)&&
    (v.confirmed_hours===undefined||Number.isSafeInteger(v.confirmed_hours)&&v.confirmed_hours>=0&&
      (v.confirmed_hours>0)===(v.peak!==null)))&&
   new Set(row.views.map(v=>v.camera_id).filter(Boolean)).size===row.views.filter(v=>v.camera_id).length);
}
export default function IndustryPeriod({siteId,profile,days=7,endDate,calendar=false}){
 const [attempt,retry]=useState(0);
 const key=[siteId,days,endDate,calendar,attempt].join(":");
 const [state,setState]=useState({key:null,data:null,failed:false});
 useEffect(()=>{
  if(!siteId||!dateKey(endDate))return;
  let live=true;
  setState({key:null,data:null,failed:false});
  supabase().rpc("wl_my_room_occupancy_period_v2",{p_site_id:siteId,p_days:days,p_end_date:endDate})
   .then(r=>{if(live)setState({key,data:r.data,failed:!!r.error||!safeRows(r.data,siteId,days,endDate)})})
   .catch(()=>{if(live)setState({key,data:null,failed:true})});
  return()=>{live=false};
 },[siteId,days,key,endDate]);
 const heading=calendar?"Business activity within "+days+" calendar days":days+" completed business days";
 if(!dateKey(endDate))return <Section title={heading}><Empty title="No confirmed end date">Check the operating calendar before comparing days.</Empty></Section>;
 if(state.key!==key)return <Section title={heading}><Loading label="Loading measured business days"/></Section>;
 if(state.failed)return <Section title={heading}><Empty title="Business-day history could not be loaded" action={<button type="button" className="ow-btn quiet" onClick={()=>retry(v=>v+1)}>Retry daily counts</button>}>The figures are unavailable, not zero.</Empty></Section>;
 if(!state.data?.schedule_configured)return <Section title={heading}><Empty title="Set your business hours first" action={<a href={withSite("/business-profile/",siteId)}>Business profile</a>}>A completed-day comparison needs a configured schedule.</Empty></Section>;
 const start=calendar?new Date(Date.parse(endDate+"T00:00:00Z")-(days-1)*86400000).toISOString().slice(0,10):"";
 const rows=state.data.days.filter(row=>!calendar||row.date>=start);
 const cards=industryMetrics(profile,{hour_slots:[],rooms:[]});
 return <Section title={heading} note="Using configured working days. Missing observations stay blank. Peak counts describe individual views, not site-wide totals.">
  <p role="status">{calendar?start+" to "+endDate:"Through "+endDate} · {rows.length} scheduled days returned. Dates without a confirmed count are unknown.</p>
  {!rows.length?<Empty title="No completed business-day windows available"/>:cards.map((card,i)=>{
   const series=rows.map(row=>{
    const measurements=industryMetrics(profile,{hour_slots:[{key:"day"}],rooms:(row.views||[]).map(v=>({...v,hours:{day:{max:v.peak}}}))});
    const m=measurements[i];
    return {label:row.date.slice(5),value:m.value,gap:m.value===null,title:row.date+": "+(m.value===null?"Not verified":m.value+"; "+m.note)};
   });
   if(series.every(point=>point.gap))return <div key={card.label} style={{marginBottom:16}}><div className="ow-chart-q">{card.label}</div><p className="ow-muted">No confirmed count for this area during these business days.</p></div>;
   return <VisualPanel key={card.label} title={card.label} subtitle="Daily peak in one view; missing days are not zero."><VisualBars unit="people" label={card.label} points={series.map((p,j)=>({...p,key:String(j),note:p.title}))}/></VisualPanel>;
  })}
  <p className="ow-muted" style={{fontSize:12}}>Dates follow the approved operating calendar where configured. Earlier dates use the legacy weekly schedule; historical accuracy is not guaranteed. These are observations, not attendance or complete site occupancy.</p>
 </Section>;
}
