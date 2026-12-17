"use client";
import {useState,useEffect} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "../owner/ui";
import {kinds,validWarehouseDay} from "./warehouse-record-model.mjs";
export default function WarehouseRecordDay({siteId}){
 const [open,setOpen]=useState(false),[date,setDate]=useState(""),[result,setResult]=useState(null),[error,setError]=useState(""),[refresh,setRefresh]=useState(0);
 useEffect(()=>{if(!open||!date)return;let live=true;setResult(null);setError("");
 supabase().rpc("wl_my_warehouse_record_day",{p_site:siteId,p_date:date}).then(r=>{if(!live)return;if(r.error||!validWarehouseDay(r.data,siteId,date)){setError("Stored record reconciliation could not be verified.");return;}setResult(r.data);}).catch(()=>{if(live)setError("Stored records unavailable.");});return()=>{live=false};
 },[open,date,siteId,refresh]);
 const d=validWarehouseDay(result,siteId,date)?result:null;
 return <Section title="Warehouse record reconciliation" note="Private management view of stored source records, not inventory balances or proof of complete business activity.">
 <button className="ow-btn quiet" type="button" onClick={()=>setOpen(v=>!v)}>{open?"Hide warehouse reconciliation":"Inspect warehouse records"}</button>
 {open&&<><label className="ow-field">Warehouse business date<input type="date" value={date} onChange={e=>{setDate(e.target.value);setResult(null);setError("");}}/></label>
 <button className="ow-btn quiet small" type="button" disabled={!date} onClick={()=>setRefresh(n=>n+1)}>Refresh warehouse records</button>
 {!date?<p>Select a completed operating date for the chosen site.</p>:!error&&!d?<p role="status">Checking stored warehouse records…</p>:null}
 {error&&<Notice tone="bad">{error}</Notice>}
 {d&&d.status!=="stored_records_only"&&<Notice>{({not_applicable:"Requires a warehouse or dark-store profile.",calendar_unconfirmed:"Completed scheduled operating date not confirmed.",limit_exceeded:"Record limit exceeded; no partial count shown."})[d.status]}</Notice>}
 {d?.status==="stored_records_only"&&<><p>Operating window (UTC): {new Date(d.window_start).toISOString()} to {new Date(d.window_end).toISOString()}.</p>
 {!d.sources.length&&<p>No source configured. Ask your administrator to verify the site and record provider before interpreting activity.</p>}
 {d.sources.map((r,i)=><div key={r.id} className="ow-rows" style={{marginBottom:16}}><h3>Business record source {i+1} — {r.enabled?"Enabled":"Not enabled"}</h3>
 {r.state==="no_records"?<p>No stored records for this window. Check the source connection and date before interpreting activity.</p>:<><p>Latest stored record revisions in this window: {r.record_count}.</p>{Object.entries(kinds).map(([k,label])=><p key={k}>{label}: {r.kinds[k]}</p>)}</>}
 </div>)}</>}
 <p>Counts are of stored source records only, not units of goods, completed orders, revenue, or monitoring coverage. Completeness remains unknown. Providers are kept separate to avoid double counting.</p>
 </>}
 </Section>;
}
