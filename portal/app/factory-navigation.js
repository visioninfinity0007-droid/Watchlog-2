"use client";
import {PortalIcon} from "./icons";
import {factoryLink,sections} from "./factory-route.mjs";
import s from "./home/factory.module.css";

export function FactoryNavigation({site,company,manager,compact=false,search="",path=""}){
 const area=new URLSearchParams(search).get("area");
 const link=(label,url,icon,selected=path===url.split("?")[0])=>
  <a key={label} href={factoryLink(url,site.id,path,search)}
    aria-current={selected?"page":undefined} className={selected?"active":undefined}>
    {icon&&<PortalIcon name={icon} size={compact?19:21}/>}<span>{label}</span></a>;
 const home=link("Overview","/home/","Home");
 const workforce=manager?link("Workforce","/people/","Team"):link("Activity","/people/?tab=today","Insights");
 const security=link("Security","/incidents/","Attention",path.startsWith("/incidents/")||path==="/notifications/");
 const reports=link("Reports","/reports/?view=yesterday","Reports",path.startsWith("/reports/"));
 if(compact)return <>{home}{workforce}{security}{reports}</>;
 return <nav className={s.menu} aria-label={manager?"Factory navigation":"Site navigation"}>
  <div><PortalIcon name="Insights" size={22}/><strong>{company||site.name}<small>{company&&company!==site.name?site.name:"Factory overview"}</small></strong></div>
  {home}{workforce}
  {manager&&<details open><summary><PortalIcon name="Control Room" size={20}/>Operations</summary>
   {Object.entries(sections).map(([k,[label]])=>link(label,"/factory/?area="+k,null,path==="/factory/"&&area===k))}
  </details>}
  {link("Business insights","/analytics/","Insights")}
  {security}{reports}{link("Ask WatchLog","/ai/","Ask")}
  <details open={["/settings/","/team/","/analytics/studio/","/analytics/cameras/","/settings/account/","/business-profile/","/site-health/","/control-room/","/archive/","/site-control/","/analytics/schedules/"].includes(path)}>
   <summary><PortalIcon name="Settings" size={20}/>Settings</summary>
   {link("Site settings","/settings/")}
   {manager&&<>{link("Operating hours","/settings/#operating-calendar",null,false)}
   {link("Management goals","/home/#goals",null,false)}
   {link("Camera plan","/analytics/cameras/")}
   {link("Monitoring rules","/analytics/studio/")}{link("Schedules","/analytics/schedules/")}{link("Site controls","/site-control/")}
   {link("Business profile","/business-profile/")}{link("Team","/team/")}</>}
   {link("System health","/site-health/")}{link("Cameras","/control-room/")}{link("Saved video","/archive/")}
   {link("Account","/settings/account/")}
  </details>
  {link("Help & support","/setup/?help=1","Setup")}
 </nav>
}

import {createPortal} from "react-dom";
import {useEffect} from "react";

export function FactoryTasks({site,manager,path,search}){
 const id=site.id;
 useEffect(()=>{
   const scope=e=>{
     const a=e.target.closest?.("main a[href]");
     if(!a||a.hasAttribute("download"))return;
     const raw=a.getAttribute("href");
     if(!/^\/(home|factory|people|analytics|incidents|notifications|reports|settings|setup|team|control-room|site-control|ai|archive|site-health|business-profile)\//.test(raw))return;
     const current=new URLSearchParams(location.search);
     if(current.has("site")&&current.get("site")!==id)return;
     a.setAttribute("href",factoryLink(raw,id,"",location.search));
   };
   const events=["click","auxclick","contextmenu"];
   events.forEach(k=>document.addEventListener(k,scope,true));
   return ()=>events.forEach(k=>document.removeEventListener(k,scope,true));
 },[id]);
 const target=document.getElementById("factory-tasks");
 if(!target)return null;
 const ask=prompt=>"/ai/?prompt="+encodeURIComponent(prompt);
 const alerts=["Open incidents","/incidents/?queue=unresolved"],health=["Check coverage","/site-health/"],report=["Daily report","/reports/?view=yesterday"];
 const pages={
  "/people/":manager&&[["Gate register","/people/#recorded-visits"],["Staff attendance","/people/#staff-source"],["Employees","/people/?tab=people"],["Visitors","/people/?category=visitor#recorded-visits"],["Contractors","/people/?category=contractor#recorded-visits"],["Close day","/people/#register-closing"]],
  "/analytics/":[report,alerts,["Explain a change",ask("What changed at this site since the previous working day? Flag gaps in the comparison.")]],
  "/incidents/":[alerts,["All alerts","/notifications/"],["Saved video","/archive/"],health],
  "/notifications/":[alerts,health,report],
  "/archive/":[alerts,health],
  "/reports/":[report,["Past week","/reports/?view=week"],["Monthly","/reports/?view=monthly"],manager&&["Report delivery","/reports/delivery/"]],
  "/reports/delivery/":[report,["Site settings","/settings/"]],
  "/settings/":manager&&[["Operating hours","/settings/#operating-calendar"],["Goals","/home/#goals"],["Camera plan","/analytics/cameras/"],["Team access","/team/"]],
  "/analytics/cameras/":[health,["View cameras","/control-room/"],manager&&["Monitoring rules","/analytics/studio/"]],
  "/analytics/studio/":manager&&[["Camera plan","/analytics/cameras/"],["Operating hours","/settings/#operating-calendar"]],
  "/setup/":!new URLSearchParams(search).has("help")&&[health,["Missing results",ask("Which results are unavailable and what can I check first?")],["Get help",ask("Help me resolve an issue with this site. What do you need to know?")]]
 };
 const links=pages[path];
 if(!links)return null;
 return createPortal(<nav className="factory-actions" aria-label="Related tasks">
  {links.filter(Boolean).map(([label,url])=><a key={label} href={factoryLink(url,id,"",search)}>{label}</a>)}
 </nav>,target);
}
