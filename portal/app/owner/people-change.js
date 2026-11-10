"use client";

// Home "What changed" for business sites (0219 wl_my_people_period): real people figures instead of
// detection counts. Last N days against the N before, per day:
//   staff present (enrolled staff named that day), most people at once (busiest room-hour),
//   evenings with people after closing (and how late), and an estimated men/women mix.
// Unobserved days are gaps, never zeros. Men/women are estimates from appearance (owner decision,
// 10 Nov 2026) and are only ever shown as counts or shares, never for one person.
import {useMemo,useState} from "react";

const DAY=new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",weekday:"short"});
const DATE=new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",weekday:"short",day:"numeric",month:"short"});
export function dayShort(d){try{return DAY.format(new Date(d+"T00:00:00Z"))}catch{return d}}
export function dayLong(d){try{return DATE.format(new Date(d+"T00:00:00Z"))}catch{return d}}
export function hour12(h){const n=Number(h);if(!Number.isFinite(n))return "";return (n%12||12)+" "+(n<12?"am":"pm")}
export function time12(hhmm){
  const m=/^(\d{1,2}):(\d{2})/.exec(String(hhmm||""));if(!m)return "";
  const h=Number(m[1]);return (h%12||12)+":"+m[2]+" "+(h<12?"am":"pm");
}
/** "past 11:30 pm" near midnight (the day ends there), "around 11 pm" when only the hour is known. */
export function lateLabel(hhmm,hourOnly){
  const m=/^(\d{1,2}):(\d{2})/.exec(String(hhmm||""));if(!m)return "";
  const h=Number(m[1]),mm=Number(m[2]);
  if(h===23&&mm>=30)return "past 11:30 pm";
  return hourOnly?"around "+hour12(h):time12(hhmm);
}
function mins(hhmm){const m=/^(\d{1,2}):(\d{2})/.exec(String(hhmm||""));return m?Number(m[1])*60+Number(m[2]):null}

/** Everything the section shows, derived from the period payload. */
export function peopleChange(period){
  const daily=(period&&period.daily)||[],n=Number((period&&period.days)||7);
  const prev=daily.slice(0,daily.length-n),cur=daily.slice(-n);
  const observed=d=>Number(d.reviewed_hours||0)>0;
  const peakOf=list=>list.filter(d=>d.peak&&typeof d.peak.people==="number").reduce((b,d)=>!b||d.peak.people>b.peak.people?d:b,null);
  const staffDays=list=>list.filter(d=>typeof d.staff_present==="number");
  const avg=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
  const evenings=list=>{const k=list.filter(d=>d.after_hours);return{days:k.length,seen:k.filter(d=>d.after_hours.seen).length,
    usual:(()=>{const t=k.filter(d=>d.after_hours.latest).map(d=>({m:mins(d.after_hours.latest),h:!!d.after_hours.from_hour_review})).sort((a,b)=>a.m-b.m);if(!t.length)return null;const x=t[Math.floor(t.length/2)];return{at:String(Math.floor(x.m/60)).padStart(2,"0")+":"+String(x.m%60).padStart(2,"0"),hourOnly:x.h}})()}};
  const gender=list=>{let men=0,women=0,people=0;for(const d of list)if(d.gender){men+=Number(d.gender.men||0);women+=Number(d.gender.women||0);people+=Number(d.gender.people||0)}return men+women>0?{men,women,people}:null};
  const staffEnrolled=period&&typeof period.staff_enrolled==="number"?period.staff_enrolled:null;
  // staff tracking starts on the first day anyone enrolled was named; earlier days are not zeros
  const first=daily.findIndex(d=>typeof d.staff_present==="number"&&d.staff_present>0);
  const tracked=d=>first>=0&&daily.indexOf(d)>=first&&typeof d.staff_present==="number";
  const curStaff=cur.filter(tracked),prevStaff=prev.filter(tracked);
  const out={
    n,cur,prev,
    observed:cur.filter(observed).length,prevObserved:prev.filter(observed).length,
    peak:peakOf(cur),prevPeak:peakOf(prev),
    staffEnrolled,
    staffAvg:staffEnrolled&&curStaff.length?avg(curStaff.map(d=>d.staff_present)):null,
    staffDays:curStaff.length,
    prevStaffAvg:staffEnrolled&&prevStaff.length?avg(prevStaff.map(d=>d.staff_present)):null,
    evenings:evenings(cur),prevEvenings:evenings(prev),
    gender:gender(cur),
    close:period&&period.close_time?String(period.close_time).slice(0,5):null,
  };
  out.headline=headline(out);
  return out;
}

function headline(c){
  const parts=[];
  if(c.peak)parts.push("Busiest moment: up to "+c.peak.peak.people+" "+(c.peak.peak.people===1?"person":"people")+" at "+c.peak.peak.room+", "+dayLong(c.peak.date)+" around "+hour12(c.peak.peak.hour)+".");
  if(c.evenings.days){
    const e=c.evenings;
    parts.push(e.seen?"People were on site while closed on "+e.seen+" of "+e.days+" days"+(e.usual?", usually until "+lateLabel(e.usual.at,e.usual.hourOnly):"")+".":"Nobody was seen while closed on the "+e.days+" days that were checked.");
  }
  return parts.join(" ")||"Not enough was observed this week to describe it.";
}

function Was({now,before,fmt=(v)=>String(v),unit=""}){
  if(before===null||before===undefined)return <small className="ow-pc-was">no earlier figure yet</small>;
  const d=now-before;const dir=Math.abs(d)<1e-9?"same":d>0?"up":"down";
  return <small className={"ow-pc-was "+dir}>{dir==="same"?"same as before":"was "+fmt(before)+unit}</small>;
}

const VIEWS=[["people","Most people at once"],["staff","Staff present"],["after","While closed"]];

export default function PeopleChange({period,siteHref}){
  const c=useMemo(()=>peopleChange(period),[period]);
  const[view,setView]=useState("people");
  const[hover,setHover]=useState(null);
  const views=VIEWS.filter(([k])=>k!=="staff"||c.staffEnrolled);
  const bars=c.cur.map(d=>{
    const seen=Number(d.reviewed_hours||0)>0;
    if(view==="people")return{d,gap:!seen||!d.peak,value:d.peak?d.peak.people:0,label:d.peak?String(d.peak.people):"",
      tip:!seen?"Not observed":d.peak?"Up to "+d.peak.people+" at "+d.peak.room+" around "+hour12(d.peak.hour)+(typeof d.peak.men==="number"?" ("+d.peak.men+" men, "+d.peak.women+" women, estimate)":""):"No room counts"};
    if(view==="staff")return{d,gap:typeof d.staff_present!=="number",value:d.staff_present||0,label:String(d.staff_present??""),
      tip:(d.staff_present??0)+" of "+c.staffEnrolled+" staff seen"};
    const late=d.after_hours&&d.after_hours.latest&&c.close?Math.max(0,(mins(d.after_hours.latest)-mins(c.close))/60):0;
    return{d,gap:!d.after_hours,value:d.after_hours&&d.after_hours.seen?Math.max(late,0.25):0,label:d.after_hours&&d.after_hours.seen?(d.after_hours.from_hour_review?hour12(Number(String(d.after_hours.latest).slice(0,2))):time12(d.after_hours.latest)):"",
      tip:!d.after_hours?"Not observed":d.after_hours.seen?"Seen while closed until "+lateLabel(d.after_hours.latest,d.after_hours.from_hour_review):"Nobody seen while closed"};
  });
  const max=Math.max(1,...bars.map(b=>b.value));
  const g=c.gender,gTotal=g?g.men+g.women:0;

  return <div className="ow-pc">
    <p className="ow-pc-head">{c.headline}</p>

    <div className="ow-pc-figs">
      <div className="ow-pc-fig">
        <span>Most people at once</span>
        <b>{c.peak?c.peak.peak.people:"—"}</b>
        <em>{c.peak?c.peak.peak.room+" · "+dayShort(c.peak.date)+" "+hour12(c.peak.peak.hour):"no room counts yet"}</em>
        {c.peak&&<Was now={c.peak.peak.people} before={c.prevPeak?c.prevPeak.peak.people:null}/>}
      </div>
      {c.staffEnrolled?<div className="ow-pc-fig">
        <span>Staff present</span>
        <b>{c.staffAvg===null?"—":(Math.round(c.staffAvg*10)/10)}<small> of {c.staffEnrolled}</small></b>
        <em>{c.staffDays?"average over "+c.staffDays+" tracked "+(c.staffDays===1?"day":"days"):"tracking starts when staff are seen"}</em>
        <Was now={c.staffAvg??0} before={c.prevStaffAvg} fmt={v=>String(Math.round(v*10)/10)}/>
      </div>:null}
      <div className="ow-pc-fig">
        <span>Days with people while closed</span>
        <b>{c.evenings.days?c.evenings.seen:"—"}<small>{c.evenings.days?" of "+c.evenings.days:""}</small></b>
        <em>{c.evenings.usual?"usually until "+lateLabel(c.evenings.usual.at,c.evenings.usual.hourOnly):c.close?"after "+time12(c.close):"closing time not set"}</em>
        {c.evenings.days>0&&<Was now={c.evenings.seen} before={c.prevEvenings.days?c.prevEvenings.seen:null}/>}
      </div>
      <div className="ow-pc-fig">
        <span>Men and women seen</span>
        {g?<>
          <b>{Math.round(g.men/gTotal*100)}%<small> men</small></b>
          <div className="ow-pc-mix" role="img" aria-label={"About "+g.men+" men and "+g.women+" women at the busiest moments (estimate)"}>
            <i style={{width:(g.men/gTotal*100)+"%"}}/><i className="w" style={{width:(g.women/gTotal*100)+"%"}}/>
          </div>
          <em>{g.men} men · {g.women} women at busy moments · estimate</em>
        </>:<>
          <b className="muted">—</b>
          <em>estimates start with the next hourly checks</em>
        </>}
      </div>
    </div>

    <div className="ow-pc-chart">
      <div className="ow-pc-tabs" role="group" aria-label="Chart">
        {views.map(([k,l])=><button key={k} type="button" className={"ow-pc-tab"+(view===k?" on":"")} aria-pressed={view===k} onClick={()=>setView(k)}>{l}</button>)}
      </div>
      <div className="ow-pc-bars" onMouseLeave={()=>setHover(null)}>
        {bars.map((b,i)=><button type="button" key={b.d.date} className={"ow-pc-bar"+(b.gap?" gap":"")+(hover===i?" on":"")}
          onMouseEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onBlur={()=>setHover(null)}
          aria-label={dayLong(b.d.date)+": "+b.tip}>
          <span className="ow-pc-val">{b.gap?"":b.label}</span>
          <span className="ow-pc-col"><i style={{height:b.gap?"100%":(Math.max(4,b.value/max*100))+"%"}}/></span>
          <span className="ow-pc-day">{dayShort(b.d.date)}</span>
        </button>)}
        {hover!==null&&bars[hover]&&<div className={"ow-pc-tip"+(hover>=bars.length-2?" end":hover<=1?" start":"")} style={{left:((hover+0.5)/bars.length*100)+"%"}}>
          <b>{dayLong(bars[hover].d.date)}</b><span>{bars[hover].tip}</span>
        </div>}
      </div>
    </div>

    <p className="ow-pc-note">
      {c.observed} of {c.n} days observed, {c.prevObserved} of {c.n} before. Missing days are gaps, not zero.
      Men and women are estimated from what the cameras showed and never recorded for any one person.
      {siteHref?<> <a href={siteHref}>Insights</a></>:null}
    </p>
  </div>;
}
