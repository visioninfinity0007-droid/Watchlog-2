"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Row,Empty,Loading} from "./ui";
import {warehouseProfile,warehouseHealth,sourceContactLabel} from "./warehouse-source-model.mjs";
export default function WarehouseSourceHealth({siteId,profile,timezone}){
 const enabled=Boolean(siteId)&&warehouseProfile(profile);
 const key=enabled?String(siteId)+":"+profile:null;
 const [result,setResult]=useState(null),[revision,setRevision]=useState(0);
 useEffect(()=>{
  if(!key)return;
  let live=true;
  setResult(null);
  Promise.resolve().then(()=>supabase().rpc("wl_my_warehouse_health",{p_site:siteId})).then(r=>{
   if(live)setResult({key,revision,rows:r.error?null:warehouseHealth(r.data)});
  }).catch(()=>{if(live)setResult({key,revision,rows:null});});
  return()=>{live=false};
 },[key,siteId,revision]);
 if(!enabled)return null;
 const current=result?.key===key&&result?.revision===revision?result:null;
 return <Section title="Warehouse business records" note="Current source status, independent of camera observations and the selected reporting period." action={<button type="button" className="ow-btn quiet small" disabled={!current} onClick={()=>setRevision(v=>v+1)}>Refresh source status</button>}>
  {!current?<Loading label="Checking business record sources"/>:current.rows===null?<Empty title="Business record source status unavailable">Record coverage is not verified.</Empty>:!current.rows.length?<Empty title="No business record source configured">Ask support about connecting your warehouse or order system.</Empty>:<div className="ow-rows">{current.rows.map((r,i)=><Row key={r.id} compact tone={r.tone} title={"Business record source "+(i+1)} body={r.label} meta={[sourceContactLabel(r.lastSuccess,timezone)]}/>)}</div>}
  <p className="ow-muted">Completeness of stock, order and dispatch records is not verified. Camera observations alone do not establish these business figures.</p>
 </Section>;
}
