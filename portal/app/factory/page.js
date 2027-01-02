"use client";
import {useState,useEffect} from "react";
import {requireTenant} from "../shell";
import {supabase} from "../../lib/supabase";
import {OwnerPage,Notice,Loading} from "../owner/ui";
import {buildPlan} from "../analytics/cameras/plan.mjs";
import {sections,factorySite,factoryLink} from "../factory-route.mjs";

import {invalidCalendarLink} from "../site-context";

import s from "../home/factory.module.css";

import Locked from "../locked";
import {Planner} from "./planner";
const tasks={
 production:["floor","Production log","Compare periods of low activity with planned breaks and line stoppages.",["production_units","units_produced"]],
 warehouse:["stock","Stock register","Check receiving and packing activity against stock movements.",["units_packed","goods_received"]],
 dispatch:["loading","Dispatch slips","Match loading activity with departure times and signed dispatch slips.",["dispatches","loads_dispatched"]],
 vehicles:["vehicles","Vehicle log","Check gate entries against exits before confirming parking availability.",["vehicle_entries","vehicle_exits","parking_occupancy"]]
};

export default function FactoryArea(){
 const [state,set]=useState(null);
 useEffect(()=>{
  let live=true;
  async function load(){
   const sb=supabase(),q=new URLSearchParams(location.search);
   const id=q.get("site"),area=q.get("area"),shift=q.get("shift")||"";
   if(!id||q.getAll("site").length!==1||!Object.hasOwn(tasks,area)||q.getAll("area").length!==1||invalidCalendarLink(q)||q.getAll("shift").length>1)throw Error("scope");
   const read=async(name,args)=>{const r=await sb.rpc(name,args);return r.error?null:r.data};
   const session=(await requireTenant())?.session;
   if(!session){location.replace("/login/");return}
   const [role,sites]=await Promise.all([read("wl_my_role"),read("wl_sites")]);
   if(!["owner","admin"].includes(role)||!Array.isArray(sites)||sites.filter(x=>x.id===id).length!==1)throw Error("scope");
   const site=sites.find(x=>x.id===id);
   if(area==="production"||area==="warehouse"){if(live)set({locked:area});return}
   const studio=await read("wl_analytics_studio");
   if(studio?.can_manage!==true||!factorySite(studio,id))throw Error("scope");
   const today=new Intl.DateTimeFormat("sv-SE",{timeZone:site.timezone}).format(new Date());
   const date=q.get("date")||today;
   if(date>today)throw Error("scope");
   const b=await read("wl_recorder_board",{p_site:id});
   let plan=null;
   try{plan=buildPlan(b,studio,id)}catch{}
   if(live)set({id,area,date,today,shift,site,sites,plan,email:session.user.email});
  }
  load().catch(e=>{if(live)set({error:e.message==="scope"?"Choose an available factory and date.":"This area could not be loaded."})});
  return()=>{live=false};
 },[]);
 if(!state)return <Loading label="Opening department"/>;
 if(state.error)return <OwnerPage active="Home" title="Department unavailable"><Notice>{state.error} <a href="/home/">Choose site</a> · <button onClick={()=>location.reload()}>Retry</button></Notice></OwnerPage>;
 if(state.locked)return <Locked title={sections[state.locked][0]} benefit={tasks[state.locked][2]}/>;
 return <Department {...state}/>;
}

function Department({id,area,date,today,shift,site,sites,plan,email}){
 const label=sections[area][0];
 const href=dest=>factoryLink(dest,id,"/factory/",new URLSearchParams({site:id,date,shift}).toString());
 const change=(k,v)=>{const q=new URLSearchParams(location.search);if(v)q.set(k,v);else q.delete(k);location.assign("/factory/?"+q)};
 return <OwnerPage active="Factory" discovery={{sites}} siteId={id} email={email} title={label} kicker={[site.name,"Operations"]}
 actions={<a className="ow-btn quiet" href={href("/reports/?view=yesterday")}>Daily report</a>}>
 <div className={s.controls}>
 <input aria-label="Business date" type="date" max={today} value={date} onChange={e=>e.target.value&&change("date",e.target.value)}/>
 {shift&&<button className="ow-btn quiet" onClick={()=>change("shift","")}>Clear shift · {shift}</button>}
 </div>
 <Planner tz={site.timezone} site={id} area={area} plan={plan} href={href} date={date} shift={shift}/>
 </OwnerPage>
}
