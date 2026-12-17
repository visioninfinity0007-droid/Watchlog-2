"use client";
import {useState,useEffect} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "../owner/ui";
import {uuid,currency,validSource,validSupplement,receiptLines} from "./pos-source-model.mjs";
export default function PosSource({siteId,role}){
 const [open,setOpen]=useState(false),[date,setDate]=useState(""),[data,setData]=useState(null),[supp,setSupp]=useState(null),[refresh,setRefresh]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(""),[note,setNote]=useState("");
 const [source,setSource]=useState(""),[code,setCode]=useState(""),[reason,setReason]=useState(""),[attest,setAttest]=useState(false);
 useEffect(()=>{if(!open||!date)return;let live=true;setData(null);setSupp(null);setError("");setAttest(false);setReason("");
  Promise.all([supabase().rpc("wl_my_pos_source",{p_site:siteId,p_date:date}),supabase().rpc("wl_my_pos_report_supplement",{p_site:siteId,p_date:date})]).then(([a,b])=>{
   if(!live)return;
   if(a.error||!validSource(a.data,siteId,date)){setError("POS source could not be verified.");return;}
   setData(a.data);setSource(a.data.source_id||"");setCode(a.data.currency||"");
   if(b.error||!validSupplement(b.data,siteId,date)){setError("Saved financial supplement could not be verified.");return;}setSupp(b.data);
  }).catch(()=>{if(live)setError("POS records unavailable.");});return()=>{live=false};
 },[open,date,siteId,refresh]);
 const d=validSource(data,siteId,date)?data:null,s=validSupplement(supp,siteId,date)?supp:null;
 async function approve(e,enabled){
  e.preventDefault();if(busy||!d?.can_approve||role!=="owner"||!uuid(source)||!currency(code)||reason.trim().length<4||reason.trim().length>200||!attest)return;
  if(!confirm(enabled?"Approve this specific POS source for aggregate processing? No vendor connection or transmission is activated by this approval.":"Revoke approval for new POS receipts? Previously saved private reports remain unchanged."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_approve_pos_source",{p_site:siteId,p_source:source,p_currency:code,p_enabled:enabled,p_expected:d.source_revision,p_reason:reason.trim()});
   if(r.error||r.data?.schema!=="pos-source-v1"||r.data?.site_id!==siteId||r.data?.source_id!==source||r.data?.currency!==code||r.data?.source_revision!==d.source_revision+1||r.data?.enabled!==enabled)throw Error();
   setNote(enabled?"POS source approval recorded.":"POS source approval revoked.");setRefresh(n=>n+1);
  }catch{setData(null);setSupp(null);setError("Approval could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 return <Section title="POS business records" note="Private transaction-source receipts for owners and administrators, separate from camera observations.">
 <button className="ow-btn quiet" type="button" disabled={busy} onClick={()=>setOpen(v=>!v)}>{open?"Hide POS source":"Manage POS source"}</button>
 {open&&<><p>Choose a business date to inspect current source approval and its recorded results. Approval does not connect a vendor.</p>
 <label className="ow-field">Business date<input type="date" value={date} disabled={busy} onChange={e=>{setDate(e.target.value);setData(null);setSupp(null);setNote("");setError("");}}/></label>
 <button className="ow-btn quiet small" type="button" disabled={!date||busy} onClick={()=>setRefresh(n=>n+1)}>Refresh POS records</button>
 {!date?<p>Choose a business date to compare source receipts with the saved report.</p>:!error&&!d?<p role="status">Checking the point-of-sale source and saved report…</p>:null}
 {error&&<Notice tone="bad">{error}</Notice>}{note&&<Notice>{note}</Notice>}
 {d&&<><p>{d.enabled?"Approved POS source (revision "+d.source_revision+")":"No POS source enabled for new receipts."}</p>
 {(!d.can_approve||role!=="owner")&&<p>Only an authorized account owner can approve or revoke a source. Check its reference and currency with the owner.</p>}
 {d.can_approve&&role==="owner"&&<form className="ow-form" onSubmit={e=>approve(e,true)}>
 <h3>Approve or revoke POS source</h3>
 <label className="ow-field">Authorized source reference (UUID)<input required value={source} disabled={busy||d.source_revision>0} onChange={e=>setSource(e.target.value.trim())} autoComplete="off"/></label>
 <label className="ow-field">Currency code<input required maxLength={3} value={code} disabled={busy||d.source_revision>0} onChange={e=>setCode(e.target.value.toUpperCase())}/></label>
 <label className="ow-field">Approval reason (no credentials or customer details)<textarea required maxLength={200} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
 <label><input type="checkbox" checked={attest} disabled={busy} onChange={e=>setAttest(e.target.checked)}/> I confirm this source is authorized for aggregate financial processing and its retention arrangements are approved.</label>
 <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button className="ow-btn" type="submit" disabled={busy||!uuid(source)||!currency(code)||!attest||reason.trim().length<4}>Approve POS source</button>{d.enabled&&<button type="button" className="ow-btn quiet" disabled={busy||!attest||reason.trim().length<4} onClick={e=>approve(e,false)}>Revoke POS source</button>}</div>
 </form>}
 <h3>Latest source receipt for {date}</h3><div className="ow-rows">{receiptLines(d.receipt).map((line,i)=><p key={i}>{line}</p>)}</div>
 </>}
 {s&&<><h3>Private saved-report supplement</h3><p>{s.report_revision===null?"No saved financial supplement for this date.":"Frozen with saved report revision "+s.report_revision+"; later source corrections do not replace completed supplements."}</p>{s.report_revision!==null&&<div className="ow-rows">{receiptLines(s.receipt).map((line,i)=><p key={i}>{line}</p>)}</div>}<p>Excluded from general reports and automated deliveries.</p></>}
 </>}
 </Section>;
}
