"use client";
import {useEffect,useRef,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import styles from "../admin.module.css";
import {deliveryPreferences,deliveryArgs,deliveryReceipt,deliveryReadback} from "./delivery-preferences-model.mjs";
const defaults={enabled:false,minimum_severity:"attention",quiet_start:"",quiet_end:"",timezone:"UTC",urgent_override:false};
const label={queued:"Queued",leased:"Awaiting provider response",retry:"Retry pending",provider_accepted:"Provider accepted (device delivery unverified)",failed:"Failed",invalid_device:"Invalid device",suppressed:"Suppressed",unconfirmed:"Outcome unconfirmed"};
export default function DeliveryPreferences(){
 const [data,setData]=useState(null),[form,setForm]=useState(defaults),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const live=useRef(true),lock=useRef(false),seq=useRef(0);
 const [loading,setLoading]=useState(false);
 async function load(){
  const n=++seq.current;setLoading(true);setData(null);setError("");
  try{
   const r=await supabase().rpc("wl_my_ticket_delivery_status");
   if(!live.current||n!==seq.current)return null;
   const p=deliveryPreferences(r.data?.preferences);
   if(r.error||!p||!Array.isArray(r.data?.devices)||!Array.isArray(r.data?.history)){setError(r.error?say(r.error):"Delivery status unavailable.");return null;}
   setData(r.data);setForm(p);return r.data;
  }catch{if(live.current&&n===seq.current)setError("Delivery status unavailable.");return null;}
  finally{if(live.current&&n===seq.current)setLoading(false);}
 }
 useEffect(()=>{live.current=true;load();return()=>{live.current=false;seq.current++;};},[]);
 function change(k,v){setForm(f=>({...f,[k]:v}));}
 async function save(name,args){
  if(lock.current)return;lock.current=true;setBusy(true);setError("");setNotice("");
  try{
   const r=await supabase().rpc(name,args);if(!live.current)return;
   if(r.error||!deliveryReceipt(name,args,r.data)){setData(null);setError("Change not confirmed. Load delivery settings before retrying."+(r.error?" "+say(r.error):""));return;}
   const refreshed=await load();if(!live.current)return;
   if(!refreshed){setNotice("Change confirmed; delivery settings refresh failed. Load settings before further changes.");return;}
   if(!deliveryReadback(name,args,refreshed)){setData(null);setError("Change confirmed, but the refreshed settings differ. Load settings before further changes.");return;}
   setNotice(name==="wl_my_ticket_delivery_revoke"?"Device revocation saved.":"Delivery settings saved.");
  }catch{if(live.current){setData(null);setError("Change not confirmed. Load delivery settings before retrying.");}}
  finally{lock.current=false;if(live.current)setBusy(false);}
 }
 return <section className={styles.card} aria-label="Ticket delivery preferences">
 <h2>Personal ticket delivery settings</h2><p>Internal alerts work independently. Device delivery requires separately authorized enrollment and a configured provider. Provider acceptance does not prove a notification appeared on a device.</p>
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {!data?<button type="button" disabled={busy||loading} onClick={()=>{setNotice("");load();}}>Load delivery settings</button>:<>
 <form className={styles.form} onSubmit={e=>{e.preventDefault();try{save("wl_my_ticket_delivery_preferences",deliveryArgs(form));}catch(e){setNotice("");setError(e.message);}}}>
 <label><input type="checkbox" checked={form.enabled} onChange={e=>change("enabled",e.target.checked)}/> Enable delivery to enrolled devices</label>
 <label className={styles.field}>Minimum severity<select value={form.minimum_severity} onChange={e=>change("minimum_severity",e.target.value)}><option value="info">All updates</option><option value="attention">Attention and critical</option><option value="critical">Critical only</option></select></label>
 <div className={styles.formGrid}><label className={styles.field}>Quiet hours start<input type="time" value={form.quiet_start} onChange={e=>change("quiet_start",e.target.value)}/></label><label className={styles.field}>Quiet hours end<input type="time" value={form.quiet_end} onChange={e=>change("quiet_end",e.target.value)}/></label></div>
 <label className={styles.field}>Delivery timezone<input required value={form.timezone} onChange={e=>change("timezone",e.target.value)} placeholder="Asia/Karachi"/></label>
 <label><input type="checkbox" checked={form.urgent_override} onChange={e=>change("urgent_override",e.target.checked)}/> Allow critical alerts during quiet hours</label>
 <button disabled={busy}>Save delivery settings</button></form>
 <h3>Enrolled devices</h3>{!data.devices.length&&<p>No devices enrolled. Internal ticket alerts remain available.</p>}{data.devices.map(d=><div className={styles.row} key={d.id}><div><strong>{d.provider}</strong><small>{d.invalidated_at?"Invalid device":d.enabled?"Enabled":"Revoked"} · {new Date(d.registered_at).toLocaleString()}</small></div>{d.enabled&&<button disabled={busy} onClick={()=>save("wl_my_ticket_delivery_revoke",{p_device:d.id})}>Revoke device</button>}</div>)}
 <h3>Recent delivery outcomes</h3>{!data.history.length&&<p>No recorded delivery attempts.</p>}{data.history.map(h=><div className={styles.row} key={h.id}><div><strong>Ticket #{h.ticket_id} · {label[h.state]||h.state}</strong><small>{h.attempts} attempts · {new Date(h.updated_at).toLocaleString()}</small></div></div>)}
 </>}
 </section>;
}
