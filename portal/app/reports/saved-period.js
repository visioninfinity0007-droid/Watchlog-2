"use client";
import {useState} from "react";
import {supabase} from "../../lib/supabase";
import {withSite} from "../site-context";
import {Section,Row,Empty,Notice} from "../owner/ui";
import {validSavedPeriod} from "./saved-period-model.mjs";
const labels={missing:"No saved report",provisional:"Provisional",unqualified:"No qualified measurements",reviewed:"Reviewed observations"};
export default function SavedPeriod({siteId,days}){
 const [data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(false),[selected,setSelected]=useState("");
 async function load(){
  if(busy||!siteId)return;setBusy(true);setError(false);setData(null);setSelected("");
  try{
   const r=await supabase().rpc("wl_my_saved_report_period",{p_site:siteId,p_days:days,p_end:null});
   if(r.error||!validSavedPeriod(r.data,siteId,days))throw Error();
   setData(r.data);setSelected(r.data.days.find(d=>d.measurements.length)?.date||r.data.end_date);
  }catch{setError(true);}finally{setBusy(false);}
 }
 const day=data?.days.find(d=>d.date===selected);
 return <Section title="Saved daily report comparison" note={`Compare the last ${days} calendar dates, excluding today. This uses saved reports only, not live activity totals. Peaks and averages are not added across days.`}>
  <button type="button" className="ow-btn quiet" disabled={busy} onClick={load}>{busy?"Loading saved reports":data?"Refresh saved reports":"Compare saved reports"}</button>
  {error&&<Notice tone="warn">Saved report comparison is unavailable. No substitute figures are used.</Notice>}
  {data&&<><p>{data.saved_days} of {days} dates have saved reports. {data.qualified_days} dates contain qualified measurements; {data.completed_scheduled_days} dates have confirmed completed operating schedules. These are report counts, not monitoring coverage.</p>
   <label className="ow-field">Select report date<select value={selected} onChange={e=>setSelected(e.target.value)}>{data.days.map(d=><option key={d.date} value={d.date}>{d.date} - {labels[d.status]}</option>)}</select></label>
   {day&&<><p>{labels[day.status]} · {day.calendar_state==="scheduled"?"Scheduled operating date":day.calendar_state==="closed"?"Scheduled closed":"Operating schedule not confirmed"}</p>
    {day.measurements.length?<div className="ow-rows">{day.measurements.map((r,i)=><Row key={r.key+"-"+i} title={r.label} body={r.value+" "+r.unit} meta={[r.denominator+" "+r.denominator_unit]}/>)}</div>:<Empty title="No qualified measurements for this date."/>}
    {day.report_id&&<a href={withSite("/reports/?view=yesterday&date="+encodeURIComponent(day.date),siteId)}>Open saved daily report</a>}
   </>}
  </>}
 </Section>;
}
