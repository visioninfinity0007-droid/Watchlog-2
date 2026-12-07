"use client";
import {useState,useEffect} from "react";
import {supabase} from "../../../lib/supabase";
import {Section,Notice} from "../../owner/ui";
export default function PeriodPreferences({delivery:d}){
 const [data,setData]=useState(null),[error,setError]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
 useEffect(()=>{let live=true;setData(null);setError("");if(!d.siteId)return;
 supabase().rpc("wl_my_period_delivery",{p_site:d.siteId}).then(r=>{if(!live)return;if(r.error||r.data?.schema!=="period-delivery-v1"||r.data?.site_id!==d.siteId||!Array.isArray(r.data.preferences)||!Array.isArray(r.data.history)){setError("Period preferences could not be verified.");return;}setData(r.data);}).catch(()=>{if(live)setError("Period preferences unavailable.");});return()=>{live=false};
 },[d.siteId,refresh]);
 const scope=data?.site_id===d.siteId?data:null;
 async function change(r,c,p){
  if(busy||!scope?.can_edit||d.role!=="owner"||!r.enabled)return;
  const enabled=!p?.enabled;
  if(!confirm(enabled?"Approve "+c+" saved-report delivery for this specific recipient and site? No previous periods will be sent. Delivery still requires an enabled, configured runner.":"Disable this recipient's "+c+" period delivery? Unsent queued work will no longer be authorized."))return;
  setBusy(true);setError("");setNote("");
  try{const response=await supabase().rpc("wl_set_period_delivery",{p_site:d.siteId,p_recipient:r.id,p_cadence:c,p_enabled:enabled,p_expected:p?.revision||0});
   const result=response.data;
   if(response.error||result?.schema!=="period-delivery-v1"||result?.site_id!==d.siteId||!result.preferences?.some(x=>x.recipient_id===r.id&&x.cadence===c&&x.enabled===enabled&&x.revision===(p?.revision||0)+1))throw Error();
   setData(result);setNote("Period delivery preference recorded. This is not a delivery receipt.");
  }catch{setData(null);setError("Preference change could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 return <Section title="Weekly and monthly saved-report delivery" note="Separate, owner-approved opt-in for each recipient and site. Previous calendar week or month only; no retrospective sends.">
 <button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>setRefresh(v=>v+1)}>Refresh period settings</button>
 {error&&<Notice tone="bad">{error}</Notice>}{note&&<Notice>{note}</Notice>}
 <p>Scheduling and provider configuration are separate from these preferences. Provider acceptance is not proof of receipt.</p>
 {scope&&<><div className="ow-rows">{d.recipients.map(r=><div key={r.id}><b>{r.name||"Recipient"} - {r.channel}</b>{["weekly","monthly"].map(c=>{const p=scope.preferences.find(x=>x.recipient_id===r.id&&x.cadence===c);return <div key={c} style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}><span>{c==="weekly"?"Weekly":"Monthly"}: {p?.enabled&&r.enabled?"Approved":"Not enabled"}</span>{scope.can_edit&&d.role==="owner"&&r.enabled&&<button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>change(r,c,p)}>{p?.enabled?"Disable":"Approve"} {c} delivery</button>}</div>})}</div>)}</div>
 {!d.recipients.length&&<p>Configure an authorized report recipient first.</p>}
 <h3>Period delivery outcomes</h3>
 {scope.history.length?<div className="ow-rows">{scope.history.map(h=><p key={h.cadence+":"+h.end_date}>{h.cadence==="weekly"?"Week":"Month"} ending {h.end_date}: {h.provider_accepted} provider-accepted, {h.unconfirmed} unconfirmed, {h.cancelled} cancelled, {h.endpoints} queued endpoints.</p>)}</div>:<p>No period delivery outcomes recorded.</p>}</>}
 </Section>;
}
