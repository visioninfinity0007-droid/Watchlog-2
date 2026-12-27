"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {withSite} from "../site-context";
import {Section,Row,Empty,Notice} from "../owner/ui";
import {validSavedPeriod,periodEvidence} from "./saved-period-model.mjs";
import {savedPeriodPrint,periodStatus as labels,scheduleStatus} from "./saved-period-print.mjs";
export default function SavedPeriod({siteId,days,siteName,automatic=false,executive=false}){
 const [data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(false),[selected,setSelected]=useState("");
 const [print,setPrint]=useState(null);
 useEffect(()=>{
  if(!data){setPrint(null);return;}
  const html=savedPeriodPrint(data,siteId,days,siteName);
  if(!html){setPrint(null);return;}
  const url=URL.createObjectURL(new Blob([html],{type:"text/html;charset=utf-8"}));
  setPrint({data,url});
  return ()=>URL.revokeObjectURL(url);
 },[data,siteId,days,siteName]);
 async function load(){
  if(busy||!siteId)return;setBusy(true);setError(false);setData(null);
  try{
   const r=await supabase().rpc("wl_my_saved_report_period",{p_site:siteId,p_days:days,p_end:null});
   if(r.error||!validSavedPeriod(r.data,siteId,days))throw Error();
   setData(r.data);setSelected(r.data.days.find(d=>d.date===selected)?.date||r.data.days.find(d=>d.measurements.length)?.date||r.data.end_date);
  }catch{setError(true);}finally{setBusy(false);}
 }
 useEffect(()=>{if(automatic)load()},[automatic,siteId,days]);
 const day=data?.days.find(d=>d.date===selected);
 return <Section title={executive?"Executive summary · last 7 completed days":"Saved daily report comparison"} note={`Last ${days} days through yesterday · saved reports only.`}>
  <button type="button" className="ow-btn quiet" disabled={busy} onClick={load}>{busy?"Loading saved reports":error?"Retry comparison":data?"Refresh saved reports":"Compare saved reports"}</button>
  {error&&<Notice tone="warn">Saved report comparison is unavailable. No substitute figures are used.</Notice>}
  {data&&<><div className="wl-period" aria-label="Report availability">
  {[[data.saved_days,"Saved days"],[data.qualified_days,"With measurements"],[days-data.saved_days,"Missing days"]].map(([count,label])=><div key={label}><strong>{count} / {days}</strong>{label}<progress aria-label={label} value={count} max={days}/></div>)}
  </div>
  <div className="wl-days" aria-label="Select a day">{data.days.map(d=><button key={d.date} type="button" title={labels[d.status]} aria-label={d.date+" · "+labels[d.status]} aria-pressed={selected===d.date} onClick={()=>setSelected(d.date)} data-state={d.status}>{d.date.slice(5)}</button>)}</div>
  <p role="status">{periodEvidence(data)}</p>{print?.data===data&&<p><a className="ow-btn quiet" style={{maxWidth:"100%",whiteSpace:"normal",textAlign:"center"}} href={print.url} target="_blank" rel="noopener noreferrer">Open printable report (Save as PDF)</a></p>}<p>{data.saved_days} of {days} dates have saved reports. {data.qualified_days} dates contain recorded measurements. {data.completed_scheduled_days} dates have confirmed completed operating schedules. These are report counts, not monitoring coverage.</p>
   <label className="ow-field" style={{minWidth:0,maxWidth:"100%"}}>Select report date<select style={{minWidth:0,maxWidth:"100%"}} value={selected} onChange={e=>setSelected(e.target.value)}>{data.days.map(d=><option key={d.date} value={d.date}>{d.date} - {labels[d.status]}</option>)}</select></label>
   {day&&<><p>{labels[day.status]} · {scheduleStatus(day.calendar_state)}{day.report_id?" · Saved revision "+day.revision:""}</p>
    {day.measurements.length?<div className="ow-rows">{day.measurements.map((r,i)=><Row key={r.key+"-"+i} title={r.label} body={r.value+" "+r.unit} meta={[r.denominator+" "+r.denominator_unit]}/>)}</div>:<Empty title={day.status==="missing"?"No saved report for this date.":"No qualified measurements for this date."}>Activity is unknown.</Empty>}
    {day.report_id&&<a href={withSite("/reports/?view=yesterday&date="+encodeURIComponent(day.date),siteId)}>Open saved daily report</a>}
   </>}
  </>}
 </Section>;
}
