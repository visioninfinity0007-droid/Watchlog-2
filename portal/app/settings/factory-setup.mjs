import {siteChoices,sameSite} from "../owner/site-response.mjs";
import {validCalendar} from "./calendar-model.mjs";
import {validAttendanceDay} from "../reports/attendance-report-model.mjs";

export function factoryConfig(studio,id){
 if(!id||studio?.can_manage!==true||!siteChoices(studio.sites))return null;
 const site=studio.sites.find(c=>c.id===id);
 if(!sameSite(site,id)||site.site_type!=="manufacturing")return null;
 const seen=new Set();
 let enabled=0;
 const known=siteChoices(site.cameras)&&site.cameras.every(c=>
  sameSite(c,id)&&Array.isArray(c.rules)&&c.rules.every(r=>{
   if(!sameSite(r,id)||!r.id||seen.has(r.id)||typeof r.enabled!=="boolean"||
      (Object.hasOwn(r,"camera_id")&&r.camera_id!==c.id))return false;
   seen.add(r.id);
   if(r.enabled)enabled++;
   return true;
  }));
 return {site:id,runtime:typeof site.operations_runtime_enabled==="boolean"?site.operations_runtime_enabled:null,
   enabled:known?enabled:null};
}

export function setupSteps(id,config,calendar,staff){
 if(!config||config.site!==id)return [];
 const current=validCalendar(calendar,id)?calendar:null;
 const date=current?.local_date;
 const source=date&&validAttendanceDay(staff,id,date)?staff:null;
 const path=(p,args={})=>p+"?"+new URLSearchParams({site:id,...args});
 const rows=[];
 function add(label,href,status,tone="check"){rows.push({label,href,status,tone})}
 if(!current)add("Hours & shifts","#operating-calendar","Unavailable","unknown");
 else if(!current.revision)add("Hours & shifts","#operating-calendar","Confirm hours");
 else if(current.effective_from>date)add("Hours & shifts","#operating-calendar","From "+current.effective_from,"scheduled");
 else if(!Object.values(current.weekly).some(x=>x.length))add("Hours & shifts","#operating-calendar","No weekly shifts");
 else add("Hours & shifts","#operating-calendar","Approved","ok");
 const attendance=path("/people/",date?{date}:{})+"#staff-source";
 if(!source)add("Attendance",attendance,"Unavailable","unknown");
 else if(!source.source_enabled)add("Attendance",attendance,"Owner approval");
 else if(!/^\d{4}-\d\d-\d\d$/.test(source.valid_from)||!Number.isFinite(Date.parse(source.valid_from))||
   new Date(source.valid_from).toISOString().slice(0,10)!==source.valid_from)add("Attendance",attendance,"Check source","unknown");
 else if(source.valid_from>date)add("Attendance",attendance,"From "+source.valid_from,"scheduled");
 else add("Attendance",attendance,"Source approved","ok");
 const cameras=path("/analytics/cameras/");
 if(config.enabled===null)add("Camera rules",cameras,"Unavailable","unknown");
 else if(!config.enabled)add("Camera rules",cameras,"None enabled");
 else add("Camera rules",cameras,config.enabled+" enabled","ok");
 const studio=path("/analytics/studio/");
 if(config.runtime===null)add("Business analytics",studio,"Unavailable","unknown");
 else add("Business analytics",studio,config.runtime?"On":"Off",config.runtime?"ok":"check");
 return rows;
}
