"use client";
import {useState,useEffect} from "react";
import {requireTenant} from "../shell";
import {supabase} from "../../lib/supabase";
import {OwnerPage,Section,Row,Notice,Loading} from "../owner/ui";
import {buildPlan} from "../analytics/cameras/plan.mjs";
import {sections,factorySite,factoryLink} from "../factory-route.mjs";
import {projection,plot} from "../home/factory-model.mjs";
import {invalidCalendarLink} from "../site-context";
import {frozenBusinessMeasurements} from "../reports/frozen-business-measurements.mjs";
import s from "../home/factory.module.css";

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
   const studio=await read("wl_analytics_studio");
   if(studio?.can_manage!==true||!factorySite(studio,id))throw Error("scope");
   const today=new Intl.DateTimeFormat("sv-SE",{timeZone:site.timezone}).format(new Date());
   const date=q.get("date")||today;
   if(date>today)throw Error("scope");
   const args={p_site_id:id,p_date:date};
   const [x,b,r]=await Promise.all([read("wl_my_room_occupancy_v2",args),read("wl_recorder_board",{p_site:id}),read("wl_my_report_snapshot",args)]);
   let plan=null;
   try{plan=buildPlan(b,studio,id)}catch{}
   const room=projection(x,id,date,site.timezone);
   const metrics=r?.site_id===id&&r.report_date===date?frozenBusinessMeasurements(r,id):null;
   if(live)set({id,area,date,today,shift,site,sites,room,plan,metrics:metrics?.date===date?metrics.rows:[],email:session.user.email});
  }
  load().catch(e=>{if(live)set({error:e.message==="scope"?"Choose an available factory and date.":"This area could not be loaded."})});
  return()=>{live=false};
 },[]);
 if(!state)return <Loading label="Opening department"/>;
 if(state.error)return <OwnerPage active="Home" title="Department unavailable"><Notice>{state.error} <a href="/home/">Choose site</a> · <button onClick={()=>location.reload()}>Retry</button></Notice></OwnerPage>;
 return <Department {...state}/>;
}

function Department({id,area,date,today,shift,site,sites,room,plan,metrics,email}){
 const [focus,pick]=useState("");
 const [label,...roles]=sections[area], [key,register,advice,keys]=tasks[area];
 const href=dest=>factoryLink(dest,id,"/factory/",new URLSearchParams({site:id,date,shift}).toString());
 const views=plan?.rows.filter(c=>!c.restricted&&c.labels.includes(key))||[];
 const rooms=room?.rooms.filter(r=>roles.includes(r.purpose))||[];
 const slots=plot(room&&{...room,rooms},"All areas",shift,focus,Date.now());
 const confirmed=slots.filter(x=>x.peak!=null),max=Math.max(1,...confirmed.map(x=>x.peak));
 const peak=confirmed.reduce((a,b)=>!a||a.peak<b.peak?b:a,null);
 const selectedViews=views.filter(v=>v.monitored);
 const recentViews=selectedViews.filter(v=>v.connected===true&&v.recent);
 const results=metrics.filter(m=>keys.includes(m.key));
 const gaps=slots.filter(h=>h.phase==="Completed"&&h.peak==null).length;
 const shifts=[...new Set(room?.hour_slots.map(h=>h.shift).filter(Boolean))];
 const change=(k,v)=>{const q=new URLSearchParams(location.search);if(v)q.set(k,v);else q.delete(k);location.assign("/factory/?"+q)};
 return <OwnerPage active="Factory" discovery={{sites}} siteId={id} email={email} title={label} kicker={[site.name,"Operations"]}
 actions={<a className="ow-btn quiet" href={href("/reports/?view=yesterday")}>Daily report</a>}>
 <div className={s.controls}>
 <input aria-label="Business date" type="date" max={today} value={date} onChange={e=>e.target.value&&change("date",e.target.value)}/>
 <select aria-label="Activity shift" value={shift} onChange={e=>change("shift",e.target.value)}>
 <option value="">Full day</option>{shift&&!shifts.includes(shift)&&<option value={shift}>{shift} · unavailable</option>}
 {shifts.map(t=><option key={t}>{t}</option>)}</select>
 <button className="ow-btn quiet" onClick={()=>location.reload()}>Refresh</button></div>
 <Section first title={peak?peak.label+" · Peak of "+peak.peak+" people in one view":"Activity unconfirmed"}>
 {peak?<><div className={s.graph}>{slots.map(h=><button key={h.key} aria-label={h.label+" · "+(h.peak??h.phase)} title={h.label} onClick={()=>{const el=document.getElementById("hour-"+h.key);if(el){el.parentElement.open=true;el.scrollIntoView({block:"center"})}}}>
 <small>{h.peak??""}</small><i data-phase={h.phase} style={h.peak==null?{}:{height:Math.max(2,98*h.peak/max),background:"#6646b7"}}/><small>{slots.length<14?h.label:h.label.slice(0,2)}</small></button>)}</div>
 <p>{gaps?gaps+" past hours have no confirmed count.":"Counts show observed activity only."}</p>
 <details><summary>Hourly detail</summary>{slots.map(h=><p id={"hour-"+h.key} key={h.key}>{h.label} · {h.peak==null?h.phase==="Future"?"Upcoming":"Unconfirmed":h.peak+" visible"}</p>)}</details></>:
 <Notice>{!room?"Area information unavailable.":shift&&!shifts.includes(shift)?"Select another shift.":!rooms.length?"No confirmed department views for this date.":"No counts confirmed in this period."} <a href={href("/site-health/")}>Check coverage</a></Notice>}
 {rooms.length>1&&<select aria-label="Department view" value={focus} onChange={e=>pick(e.target.value)}><option value="">All areas</option>{rooms.map(r=><option key={r.camera_id} value={r.camera_id}>{r.room}</option>)}</select>}
 </Section>
 <Section title="Daily results">
 {results.length?results.map(m=><Row key={m.key} title={m.label} body={m.value+" "+m.unit}/>):<p>No confirmed totals for {date}. Check the {register.toLowerCase()}.</p>}
 <small>{advice}</small>
 </Section>
 <Section title="Current coverage" action={<a href={href("/analytics/cameras/?use="+key)}>Camera plan</a>}>
 {!plan?<Notice>Coverage unavailable. Refresh to try again.</Notice>:!views.length?<p>No matching locations confirmed. Check the area assignments.</p>:<>
 <div className="wl-period">
 <div><strong>{views.length}</strong>Suggested locations</div>
 <div><strong>{selectedViews.length}</strong>Selected<progress aria-label="Selected locations" value={selectedViews.length} max={views.length}/></div>
 <div><strong>{recentViews.length}</strong>Confirmed recent{selectedViews.length>0&&<progress aria-label="Recent locations" value={recentViews.length} max={selectedViews.length}/>}</div>
 </div>
 <details className="wl-fold"><summary>Check individual locations ({views.length})</summary>
 {views.map(v=><Row key={v.id} title={v.name} body={!v.monitored?"Outside monitoring":v.connected===false?"Connection lost":v.connected==null?"Connection unconfirmed":v.recent?"Recent coverage":"Coverage gap"}
 action={<a className="wl-target" aria-label={"Check status of "+v.name} href={href("/analytics/cameras/?use="+key+"&viewCamera="+encodeURIComponent(v.id))}>Check status</a>}/>)}</details></>}
 </Section>
 </OwnerPage>
}
