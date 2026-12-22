"use client";
import {useEffect,useState,useRef} from "react";
import {supabase} from "../../lib/supabase";
import {validAttendanceDay} from "../reports/attendance-report-model.mjs";
import {Notice,Loading} from "../owner/ui";
import {RegisterBars} from "./factory-charts";
import s from "./daily-brief.module.css";

const shift=(day,n)=>new Date(Date.parse(day+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
const num=x=>Number.isFinite(x)&&x>=0;
const scoped=(x,id)=>x&&(!Object.hasOwn(x,"site_id")||x.site_id===id);
// Locate the first instant of a calendar day in the site's zone, including clock changes.
function boundary(day,tz){
 if(!tz||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error();
 const formatter=new Intl.DateTimeFormat("sv-SE",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"});
 let t=Date.parse(day+"T00:00:00Z"),lo=t-86400000,hi=t+86400000;
 while(hi-lo>1){const m=Math.floor((lo+hi)/2);if(formatter.format(m)<day)lo=m;else hi=m}
 if(formatter.format(hi)!==day)throw Error();
 return hi;
}
async function coverage(day,board){
 const site=day.site_id;
 const from=boundary(day.date,day.timezone),to=boundary(shift(day.date,1),day.timezone);
 if(to>Date.now())return {pending:true};
 const {data:x,error}=await supabase().rpc("wl_my_site_recorder_coverage",{p_site_id:site,p_from:new Date(from).toISOString(),p_to:new Date(to).toISOString()});
 if(error||!scoped(x,site)||x.schema!=="multi-recorder-coverage-v1"||x.enabled!==true||x.complete_window!==true||
    Date.parse(x.requested_from)!==from||Date.parse(x.requested_to)!==to||!Number.isSafeInteger(x.camera_count)||x.camera_count<1||
    !Array.isArray(x.recorders)||!x.recorders.length||x.recorders.length!==x.recorder_count||!Array.isArray(x.impact_windows)||
    !num(x.any_unverified_seconds)||x.any_unverified_seconds>(to-from)/1000||!board) return null;
 const ids=new Set(board.site.recorders.map(r=>r.id));
 if(ids.size!==x.recorders.length||x.recorders.some(r=>!scoped(r,site)||!ids.delete(r.recorder_id)||!Number.isSafeInteger(r.camera_count)||r.camera_count<0)||
   x.recorders.reduce((n,r)=>n+r.camera_count,0)!==x.camera_count)return null;
 let duration=0,end=from;
 for(const w of x.impact_windows){
   if(!scoped(w,site)||w.total_camera_count!==x.camera_count||!Number.isSafeInteger(w.affected_camera_count)||w.affected_camera_count<1||w.affected_camera_count>x.camera_count)return null;
   const a=Date.parse(w.start),b=Date.parse(w.end);
   if(!(a>=end&&b>a&&b<=to))return null;
   end=b;duration+=b-a;
 }
 if(Math.abs(duration/1000-x.any_unverified_seconds)>0.2||(!duration&&x.any_unverified_seconds))return null;
 return {from,to,windows:x.impact_windows,seconds:duration/1000,cameras:x.camera_count};
}
function summary(date,v,a){
 const t=a?.attendance;
 return {date,entries:v?.recorded_visits,present:t?.confirmed_present,scheduled:t?.scheduled,visits:!v?"Unavailable":v.status==="closed"&&v.completeness==="reviewed"?v.recorded_visits+" reviewed":
  v.recorded_visits?v.recorded_visits+" recorded, incomplete":"No entries confirmed",
  open:v?.open_visits||null,attendance:!a?"Unavailable":t.status==="not_confirmed"?"Unconfirmed":t.confirmed_present+" of "+t.scheduled+" present · "+t.confirmed_absent+" absent · "+t.unresolved+" unresolved",
  reviewed:v?.status==="closed"&&v.completeness==="reviewed",reconciled:t?.status==="reconciled",failed:!v||!a};
}
export default function FactoryWeek({day,staff,board,validate,siteName}){
 const printFrame=useRef(null);

 const [attempt,start]=useState(0),[snapshot,set]=useState(null);
 const result=attempt?snapshot:null;
 const site=day.site_id,date=day.date;
 useEffect(()=>()=>{printFrame.current?.remove();printFrame.current=null},[day,attempt,staff,board]);
 useEffect(()=>{
  if(!attempt)return;
  let live=true;set(null);
  (async()=>{
   const gaps=await coverage(day,board).catch(()=>null);
   const days=[];
   for(let i=0;i<=6&&live;i++){
     const d=shift(date,-i),args={p_site:site,p_date:d};
     const read=async(name,check)=>{try{const r=await supabase().rpc(name,args);return !r.error&&check(r.data,site,d)?r.data:null}catch{return null}};
     const [v,a]=await Promise.all([read("wl_my_visit_day",validate),read("wl_my_staff_attendance_day",validAttendanceDay)]);
     days.push(summary(d,v?.timezone===day.timezone?v:null,a));
   }
   if(live)set({days,gaps});
  })().catch(()=>{if(live)set({failed:true})});
  return()=>{live=false};
 },[attempt,site,date,day,staff,board,validate]);
 const gaps=result?.gaps;
 function printReview(e){
   const panel=e.currentTarget.closest("section").cloneNode(true);
   panel.querySelectorAll("button,figure").forEach(b=>b.remove());
   panel.querySelectorAll("a").forEach(a=>a.replaceWith(a.textContent));
   const frame=document.createElement("iframe");
   printFrame.current?.remove();
   printFrame.current=frame;
   frame.tabIndex=-1;
   frame.title="Print review";
   frame.style.cssText="position:fixed;width:794px;height:1123px;top:0;left:-10000px;border:0";
   document.body.appendChild(frame);
   const doc=frame.contentDocument;
   doc.title="Register review "+date;
   const style=doc.createElement("style");
   style.textContent="body{color:#111;font:11pt/1.4 sans-serif}section>div{display:grid;grid-template-columns:100px 1fr 1.4fr;gap:10px;border-bottom:1px solid #ccc;padding:8px 0;break-inside:avoid}h2,h3{break-after:avoid}";
   doc.head.append(style);doc.body.append(panel);
   const cleanup=()=>frame.remove();
   frame.contentWindow.addEventListener("afterprint",()=>setTimeout(cleanup,0),{once:true});
   setTimeout(cleanup,120000);
   frame.contentWindow.print();
 }
 const time=t=>new Intl.DateTimeFormat("en-GB",{timeZone:day.timezone,timeStyle:"medium",hourCycle:"h23"}).format(Date.parse(t));
 return <section className={s.history} aria-label="Factory review by date">
  <h2>Seven-day register review</h2>
  <p>{siteName} · Week ending {date} · {day.timezone}</p>
  <p>Missing records do not establish absence.</p>
  <div className="ow-next"><button type="button" className="ow-btn quiet" aria-expanded={!!attempt} onClick={()=>{set(null);start(attempt?0:1)}}>{attempt?"Close seven-day review":"Review seven days"}</button>
   {result&&<button type="button" className="ow-btn quiet" onClick={()=>{set(null);start(x=>x+1)}}>Refresh seven days</button>}
   {result?.days&&<button type="button" className="ow-btn quiet" onClick={printReview}>Print or save review</button>}</div>
  {!!attempt&&!result&&<Loading label="Checking daily registers"/>}
  {result?.failed&&<Notice>Week unavailable. Refresh seven days.</Notice>}
  {result?.days&&<>
   <strong>{result.days.filter(d=>d.reviewed).length} reviewed visit days · {result.days.filter(d=>d.reconciled).length} reconciled attendance days</strong>
   {result.days.some(d=>d.failed)&&<Notice>Some records could not be verified. Refresh the week or open the affected day.</Notice>}
   <RegisterBars days={result.days}/>
   {result.days.map(d=><div className={s.day} key={d.date}>
    <a href={"/people/?"+new URLSearchParams({site,date:d.date,overview:"factory"})}>{d.date}</a>
    <span>Visits · {d.visits}{d.open?" · "+d.open+" departures missing":""}</span>
    <span>Staff · {d.attendance}</span>
   </div>)}
   <h3>Monitoring gaps · {date}</h3>
   <p>Calendar day · coverage only.</p>
   {!gaps?<Notice>Full-day coverage could not be verified. Check the site and recorder history.</Notice>:gaps.pending?<p>The calendar day has not ended.</p>:<>
     <strong>{gaps.seconds?Math.ceil(gaps.seconds)+" seconds with gaps across the monitored site":"No reported gaps for the monitored views"}</strong>
     {gaps.windows.length>0&&<figure aria-label="Where camera gaps occurred" style={{margin:0}}>
       <div className={s.gapPlot} aria-hidden="true">
        {gaps.windows.map(w=><i key={w.start} style={{left:"min(calc(100% - 2px), "+100*(Date.parse(w.start)-gaps.from)/(gaps.to-gaps.from)+"%)",width:100*(Date.parse(w.end)-Date.parse(w.start))/(gaps.to-gaps.from)+"%"}}/>)}
       </div>
       <figcaption className={s.gapLabels}><span>Day start</span><span>Gaps in amber</span><span>Day end</span></figcaption>
     </figure>}
     {gaps.windows.map(w=><p key={w.start}>{time(w.start)} – {time(w.end)} · {w.affected_camera_count} of {gaps.cameras} cameras unverified</p>)}
   </>}
  </>}
 </section>
}
