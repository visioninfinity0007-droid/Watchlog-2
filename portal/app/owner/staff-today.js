"use client";

// Home: who of the site's staff was seen today (People module, 0211–0218). Shown only to owners
// and admins of a site with the People module on; everyone else never sees this section.
// Truth rules: a person not seen is "not seen", never "absent" — when today's monitoring was not
// fully verified, the section says someone may have been missed.
import {Section,Row,Status,Empty} from "./ui";
import {withSite} from "../site-context";

export function minutesLabel(m){
  const n=Number(m)||0;
  if(n<=0)return null;
  const h=Math.floor(n/60),r=n%60;
  return h?(r?h+"h "+r+"m":h+"h"):r+"m";
}

export function staffNote(p){
  return [p.late?"Late":null,p.left_early?"Left early":null].filter(Boolean).join(" · ")||"On time";
}

/** The facts Home needs from wl_my_attendance + wl_my_headcount, staff only, seen first. */
export function staffToday(attendance,headcount){
  const staff=((attendance&&attendance.people)||[]).filter(p=>p.role==="staff");
  const seen=staff.filter(p=>p.present).sort((a,b)=>String(a.arrived||"").localeCompare(String(b.arrived||"")));
  const unseen=staff.filter(p=>!p.present).map(p=>p.name).filter(Boolean);
  return{
    total:staff.length,seen,unseen,
    onSiteNow:Number(headcount&&headcount.staff_on_site_now)||0,
    visitors:Number(headcount&&headcount.visitors_today)||0,
    open:attendance&&attendance.open,
    workingDay:attendance?attendance.working_day!==false:true,
  };
}

export function staffLead(s){
  if(!s.total)return null;
  const parts=[s.seen.length+" of "+s.total+" staff seen today"];
  if(s.onSiteNow)parts.push(s.onSiteNow+" on site now");
  if(s.visitors)parts.push(s.visitors+" "+(s.visitors===1?"visitor":"visitors"));
  return parts.join(" · ");
}

export default function StaffToday({attendance,headcount,coverage,siteId}){
  if(!attendance)return null;
  const s=staffToday(attendance,headcount);
  const peopleHref=withSite("/people/",siteId);
  if(!s.total){
    return <Section title="Staff today" action={<a href={peopleHref}>People</a>}>
      <Empty title="No staff have been added yet." action={<a className="ow-btn quiet small" href={peopleHref}>Add staff</a>}>
        Add your staff to see who arrived and when.
      </Empty>
    </Section>;
  }
  const partly=coverage!==null&&coverage!==undefined&&coverage<100;
  return <Section title="Staff today" count={s.seen.length||null} action={<a href={peopleHref}>People</a>}
    note={staffLead(s)+(s.workingDay?"":" · not a working day")}>
    {s.seen.length>0?<div className="ow-rows">{s.seen.map(p=>{
      const on=minutesLabel(p.minutes_on_site);
      return <Row key={p.person_id} compact tone="unknown" title={p.name}
        body={"Arrived "+(p.arrived||"—")+(p.left?" · last seen "+p.left:"")+(on?" · "+on+" on site":"")}
        action={<Status tone={p.late||p.left_early?"warn":"ok"}>{staffNote(p)}</Status>}/>;
    })}</div>:<Empty title="No staff have been seen today yet."/>}
    {s.unseen.length>0&&<p className="ow-muted" style={{fontSize:13,marginTop:10}}>
      Not seen today: {s.unseen.join(", ")}.
    </p>}
    {partly&&<p className="ow-muted" style={{fontSize:12,marginTop:6}}>
      Monitoring covered {coverage}% of today, so someone may have been missed.
    </p>}
  </Section>;
}
