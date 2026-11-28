"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {withSite} from "../site-context";
import {Section,Empty,Loading,Metrics} from "./ui";
import {restaurantCalendarDayFigures,restaurantCalendarPeriodFigures} from "./restaurant-figures.mjs";
export default function RestaurantSessions({siteId,date,days=1}){
 const key=siteId+":"+String(date||"")+":"+days;
 const [state,setState]=useState({key:null,data:null,failed:false});
 useEffect(()=>{
  if(!siteId)return;
  let live=true;
  setState({key:null,data:null,failed:false});
  const daily=days===1;
  const args=daily?{p_site_id:siteId,p_date:date||null}:{p_site_id:siteId,p_days:days,p_end_date:date||null};
  supabase().rpc(daily?"wl_restaurant_business_day_v2":"wl_restaurant_business_period_v2",args).then(r=>{
   if(!live)return;
   const data=daily?restaurantCalendarDayFigures(r.data,siteId,date||null):restaurantCalendarPeriodFigures(r.data,siteId,days);
   setState({key,data:daily&&date&&data?.date!==date?null:data,failed:!!r.error});
  }).catch(()=>{if(live)setState({key,data:null,failed:true})});
  return()=>{live=false};
 },[key,siteId,date,days]);
 const heading=days===1?"Dining sessions and service":"Reconciled service-day comparison";
 const link=withSite("/reports/?view="+(days===1?"yesterday":days===7?"week":"monthly")+(date&&days===1?"&date="+encodeURIComponent(date):""),siteId);
 if(state.key!==key)return <Section title={heading}><Loading label="Checking qualified dining measurements"/></Section>;
 if(!state.data)return <Section title={heading} action={<a href={link}>Reports</a>}><Empty title={state.failed?"Dining measurements could not be loaded":"Qualified dining figures are not available yet"}>Physical-table mapping and qualifying sessions are required. People seen by camera are not combined into customer totals.</Empty></Section>;
 const f=state.data,daily=days===1;
 const show=(label,v,n)=>({label,value:v,note:n==null?undefined:n+" qualifying sessions"});
 const minutes=(v)=>v===null?null:v+" min";
 return <Section title={heading} note={daily?(f.scope==="full_service_day"?"Supported full service day":"Represented service period")+" · "+f.date:f.represented+" of "+f.days+" requested completed service days with qualifying sessions"} action={<a href={link}>Full restaurant report</a>}>
  <Metrics items={[
    {...show(daily?"Estimated dining covers":"Average estimated covers per qualifying day",daily?f.covers:f.averageCovers,daily?f.coverSamples:null),...(!daily?{note:f.coverDays+" days with qualifying cover counts"}:{})},
    {...show(daily?"Estimated table sessions":"Average table sessions per qualifying day",daily?f.sessions:f.averageSessions,daily?f.sessionSamples:null),...(!daily?{note:f.represented+" days with qualifying sessions"}:{})},
    show("Average visible party size",f.averageParty,f.partySamples),
    show("Median time to first visible service",minutes(f.firstService),f.firstSamples),
    show("Median time to visible served items",minutes(f.food),f.foodSamples)
  ]}/>
  <p className="ow-muted" style={{fontSize:12}}>Estimates and observed timings, not unique customers, POS sales or order ticket times. Missing or unreconciled periods remain unknown.</p>
 </Section>;
}
