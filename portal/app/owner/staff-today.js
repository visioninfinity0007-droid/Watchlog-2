"use client";

// Home: who of the site's staff was seen today (People module, 0211–0218). Shown only to owners
// and admins of a site with the People module on; everyone else never sees this section.
// Truth rules: a person not seen is "not seen", never "absent" — when today's monitoring was not
// fully verified, the section says someone may have been missed.
import {Section,Row,Status,Empty} from "./ui";
import {withSite} from "../site-context";
import { clock12 } from "../time";

export function minutesLabel(m){
  const n=Number(m)||0;
  if(n<=0)return null;
  const h=Math.floor(n/60),r=n%60;
  return h?(r?h+"h "+r+"m":h+"h"):r+"m";
}

export function staffNote(p){
  return "Recognised";
}

/** The facts Home needs from wl_my_attendance + wl_my_headcount, staff only, seen first. */
export function staffToday(attendance,headcount){
  const staff=((attendance&&attendance.people)||[]).filter(p=>p.role==="staff");
  const seen=staff.filter(p=>p.present).sort((a,b)=>String(a.arrived||"").localeCompare(String(b.arrived||"")));
  const unseen=staff.filter(p=>!p.present).map(p=>p.name).filter(Boolean);
  return{
    total:staff.length,seen,unseen,
    onSiteNow:typeof headcount?.staff_on_site_now==='number'&&Number.isFinite(headcount.staff_on_site_now)?headcount.staff_on_site_now:null,
    visitors:typeof headcount?.visitors_today==='number'&&Number.isFinite(headcount.visitors_today)?headcount.visitors_today:null,
    open:attendance&&attendance.open,
    workingDay:attendance?attendance.working_day!==false:true,
  };
}

export function staffLead(s){
  if(!s.total)return null;
  const parts=[s.seen.length+" of "+s.total+" staff recognised today"];
  if(s.onSiteNow)parts.push(s.onSiteNow+" recognised in the last hour");

  return parts.join(" · ");
}

export default function StaffToday({attendance,headcount,coverage,siteId}){
  if(!attendance)return null;
  const s=staffToday(attendance,headcount);
  const peopleHref=withSite("/people/?tab=people",siteId);
  if(!s.total){
    return <Section title="Staff today" action={<a href={peopleHref}>People</a>}>
      <Empty title="No staff have been added yet." action={<a className="ow-btn quiet small" href={peopleHref}>Add staff</a>}>
        Add authorised staff to review when they were recognised.
      </Empty>
    </Section>;
  }
  const partly=coverage!==null&&coverage!==undefined&&coverage<100;
  return <Section title="Staff today" count={s.seen.length||null} action={<a href={peopleHref}>People</a>}
    note={staffLead(s)+(s.workingDay?"":" · not a working day")}>
    {s.seen.length>0?<div className="ow-rows">{s.seen.map(p=>{
      const on=minutesLabel(p.minutes_on_site);
      return <Row key={p.person_id} compact tone="unknown" title={p.name}
        body={"First recognised "+(clock12(p.arrived)||"—")+(p.left&&p.left!==p.arrived?" · last recognised "+clock12(p.left):"")+(on?" · first-to-last sighting span "+on:"")}
        action={<Status tone="ok">Recognised</Status>}/>;
    })}</div>:<Empty title="No staff have been recognised today yet.">A person is named when a camera sees their face clearly enough to recognise them.</Empty>}
    {s.unseen.length>0&&<p className="ow-muted" style={{fontSize:13,marginTop:10}}>
      Not recognised today: {s.unseen.join(", ")}. Someone can be on site without a camera seeing their face clearly enough to recognise them.
    </p>}
    {partly&&<p className="ow-muted" style={{fontSize:12,marginTop:6}}>
      Monitoring covered {coverage}% of today, so someone may have been missed.
    </p>}
  </Section>;
}
